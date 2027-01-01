package downloads

import (
	"cmp"
	"context"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/uptrace/bun"

	"github.com/Asion001/mangarr/internal/model"
	"github.com/Asion001/mangarr/internal/modules"
	"github.com/Asion001/mangarr/internal/modules/source"
	"github.com/Asion001/mangarr/internal/quiet"
	"github.com/Asion001/mangarr/internal/sourcegov"
)

func (m *Manager) loop(ctx context.Context) {
	t := time.NewTicker(5 * time.Second)
	defer t.Stop()
	for {
		m.dispatch(ctx)
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		case <-m.queue.wake:
		}
	}
}

type queuedJob struct {
	model.DownloadJob
	ModuleID int64  `bun:"module_id"`
	SourceID string `bun:"source_id"`
}

// turn orders the chapters being read before the other high priority jobs,
// and those before the rest.
func (j *queuedJob) turn() int {
	switch {
	case j.Reading:
		return 0
	case j.HighPriority:
		return 1
	}
	return 2
}

// srcKey identifies the catalog of a job for per-source limits.
func srcKey(moduleID int64, sourceID string) string {
	if sourceID == "" {
		return ""
	}
	return strconv.FormatInt(moduleID, 10) + ":" + sourceID
}

func (m *Manager) dispatch(ctx context.Context) {
	dl, _ := m.settings.Downloads(ctx)
	if dl.MaxConcurrent <= 0 {
		dl.MaxConcurrent = 1
	}
	if dl.MaxPerSource <= 0 {
		dl.MaxPerSource = 1
	}
	if dl.MaxConcurrentProcessing <= 0 {
		dl.MaxConcurrentProcessing = 1
	}
	now := time.Now()
	m.followReading(ctx, now)
	if qs, _ := m.settings.QueueState(ctx); qs.Active(now) {
		return // the whole queue is paused
	}
	sched, _ := m.settings.Schedule(ctx)
	quietNow := quiet.Evaluate(sched, now)
	// catalogs that can't take another chapter right now are left out of
	// the window, or a long backlog from one of them would fill it and keep
	// every other catalog waiting behind it
	blocked := m.blockedSources(dl.MaxPerSource)
	// each kind gets its own look at the head of the queue: background
	// processing ranks behind every download, so one window over both would
	// never reach it while a long download backlog waits on its sources
	var jobs []queuedJob
	for _, reprocess := range []bool{false, true} {
		var part []queuedJob
		q := m.db.NewSelect().TableExpr("download_jobs AS j").ColumnExpr("j.*, COALESCE(ss.module_id, 0) AS module_id, COALESCE(ss.source_id, '') AS source_id").
			Join("LEFT JOIN chapter_releases AS r ON r.id = j.release_id").
			Join("LEFT JOIN series_sources AS ss ON ss.id = r.series_source_id").
			Where("j.status = ? AND j.not_before <= ?", model.JobQueued, time.Now().UTC())
		if reprocess {
			q = q.Where("j.kind <> ?", model.JobKindDownload)
		} else {
			q = q.Where("j.kind = ?", model.JobKindDownload)
			for _, k := range blocked {
				q = q.Where("NOT (COALESCE(ss.module_id, 0) = ? AND COALESCE(ss.source_id, '') = ?)", k.ModuleID, k.SourceID)
			}
		}
		if err := q.OrderExpr("CASE WHEN j.reading THEN 0 WHEN j.high_priority THEN 1 ELSE 2 END, j.rank, j.id").Limit(100).Scan(ctx, &part); err != nil {
			if ctx.Err() == nil {
				m.log.Error("download queue", "err", err)
			}
			return
		}
		jobs = append(jobs, part...)
	}
	slices.SortStableFunc(jobs, func(a, b queuedJob) int {
		return cmp.Or(cmp.Compare(a.turn(), b.turn()), cmp.Compare(a.Rank, b.Rank), cmp.Compare(a.ID, b.ID))
	})
	m.stopRemoved(ctx)
	procWait := m.processingWait(ctx)
	// jobs a worker downloads are not ours to run; one a worker processes
	// runs to wait for it (see run)
	onWorkers, err := m.openJobs(ctx, model.TaskDownload)
	if err != nil {
		m.log.Warn("could not read the worker tasks", "err", err)
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.held {
		return
	}
	// the queue may have been paused while the jobs were read: a job queued
	// since then must wait (and keep its place) like the rest
	if qs, _ := m.settings.QueueState(ctx); qs.Active(time.Now()) {
		return
	}
	busy := len(m.running) > 0
	for _, j := range jobs {
		if _, ok := m.running[j.ID]; ok {
			continue
		}
		if onWorkers[j.ID] {
			continue
		}
		if (j.Kind == model.JobKindDownload && quietNow.PauseDownloads) || (j.Kind == model.JobKindReprocess && quietNow.PauseProcessing) {
			continue // quiet hours
		}
		if j.Kind == model.JobKindReprocess && j.RecycledFileID == nil && procWait != nil {
			continue // no worker to process it: it would only fail
		}
		if j.ConfigOverride != nil && j.ConfigOverride.ProcessParams() != "" && quietNow.PauseProcessing {
			continue
		}
		// a high priority job only counts the others like it: the rest pauses
		running := func(kinds ...string) int { return m.runningOfKind(j.HighPriority, kinds...) }
		if j.Kind == model.JobKindDownload && running(model.JobKindDownload) >= dl.MaxConcurrent {
			continue
		}
		if j.Kind == model.JobKindDownload && running(stageProcessing) >= dl.MaxConcurrentProcessing {
			continue // enough downloaded chapters wait for processing already
		}
		if j.Kind == model.JobKindReprocess && running(model.JobKindReprocess) >= dl.MaxConcurrentProcessing {
			continue
		}
		if j.Kind == model.JobKindCompare && m.runningOfKind(false, model.JobKindCompare) > 0 {
			// two at once would spoil each other's times; they take no slot of
			// the processing, as one may wait for a machine that is away
			continue
		}
		src := srcKey(j.ModuleID, j.SourceID)
		if j.Kind != model.JobKindDownload {
			src = "" // reworks the file on disk: never talks to the source
		}
		if src != "" && m.runningSrc[src] >= dl.MaxPerSource {
			continue
		}
		if m.Gov != nil && src != "" {
			if until, _ := m.Gov.Cooldown(sourcegov.Key{ModuleID: j.ModuleID, SourceID: j.SourceID}); !until.IsZero() {
				continue // throttled catalog: wait for the cooldown
			}
		}
		jctx, cancel := context.WithCancel(ctx)
		slots := m.hold(j.ID, j.Kind, src, j.HighPriority, cancel)
		busy = true
		go func(job model.DownloadJob) {
			defer func() {
				cancel()
				m.drop(job.ID, slots)
				m.progressMu.Lock()
				delete(m.lastPersist, job.ID)
				m.progressMu.Unlock()
				m.queue.signal()
			}()
			// a worker with the right role takes downloads off this machine;
			// anything it can't have runs here
			handed, err := m.offload(jctx, job)
			// this server keeps to its own task limit; while it is full, a
			// worker that frees up can still take the chapter
			release, ok := func() {}, handed || job.Kind == model.JobKindCompare // only waits for an upscaler
			for !ok && !handed {
				if release, ok = m.takeLocal(jctx, job.Kind, job.HighPriority); ok {
					break
				}
				select {
				case <-jctx.Done():
					return
				case <-time.After(localWait):
				}
				handed, err = m.offload(jctx, job)
			}
			if err != nil {
				m.log.Warn("could not hand a chapter to the workers", "job", job.ID, "err", err)
			}
			if !handed {
				slots.local = release // freed when the job ends, or by pagesIn
				if err := m.runSafely(jctx, job); err != nil {
					m.fail(jctx, &job, nil, infraError{err})
				}
			}
		}(j.DownloadJob)
	}
	// Queue drained: run module housekeeping (e.g. clear engine page caches).
	if !busy && m.wasBusy && time.Since(m.lastMaint) > 10*time.Minute {
		m.lastMaint = time.Now()
		go m.maintain(context.WithoutCancel(ctx))
	}
	m.wasBusy = busy
}

// processingWait asks ProcessingWait whether processing jobs must wait.
// While they do, processing jobs that failed for that same reason (before
// it was noticed here) lose the error and their retry delay: the queue says
// it once for all of them, and they go as soon as a worker is back.
func (m *Manager) processingWait(ctx context.Context) error {
	if m.ProcessingWait == nil {
		return nil
	}
	err := m.ProcessingWait(ctx)
	if err != nil {
		res, uerr := m.db.NewUpdate().Model((*model.DownloadJob)(nil)).
			Set("error = ''").Set("not_before = ?", time.Now().UTC()).
			Where("kind = ? AND status = ? AND error = ?", model.JobKindReprocess, model.JobQueued, err.Error()).Exec(ctx)
		if uerr == nil {
			if n, _ := res.RowsAffected(); n > 0 {
				m.bus.Changed("queue", "updated", 0)
			}
		}
	}
	return err
}

// stopRemoved cancels running jobs whose queue entry is gone: deleting a
// series deletes its jobs (and their worker tasks) without telling the jobs
// running for it, which would otherwise hold their slots — a chapter waiting
// for a worker's processing waits for a task nobody will ever finish.
func (m *Manager) stopRemoved(ctx context.Context) {
	m.mu.Lock()
	ids := make([]int64, 0, len(m.running))
	for id := range m.running {
		ids = append(ids, id)
	}
	m.mu.Unlock()
	if len(ids) == 0 {
		return
	}
	var present []int64
	if err := m.db.NewSelect().Model((*model.DownloadJob)(nil)).Column("id").
		Where("id IN (?)", bun.List(ids)).Scan(ctx, &present); err != nil {
		return
	}
	still := make(map[int64]bool, len(present))
	for _, id := range present {
		still[id] = true
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	for _, id := range ids {
		if cancel, ok := m.running[id]; ok && !still[id] {
			m.log.Info("stopping a job whose queue entry was removed", "job", id)
			cancel()
		}
	}
}

// blockedSources lists the catalogs that can't start another chapter now:
// those at their per-source limit and those cooling down.
func (m *Manager) blockedSources(maxPerSource int) []sourcegov.Key {
	seen := map[sourcegov.Key]bool{}
	var out []sourcegov.Key
	add := func(k sourcegov.Key) {
		if k.SourceID != "" && !seen[k] {
			seen[k] = true
			out = append(out, k)
		}
	}
	m.mu.Lock()
	for src, n := range m.runningSrc {
		if n < maxPerSource {
			continue
		}
		mod, id, ok := strings.Cut(src, ":")
		if !ok {
			continue
		}
		if modID, err := strconv.ParseInt(mod, 10, 64); err == nil {
			add(sourcegov.Key{ModuleID: modID, SourceID: id})
		}
	}
	m.mu.Unlock()
	if m.Gov != nil {
		for _, k := range m.Gov.CoolingDown() {
			add(k)
		}
	}
	return out
}

func (m *Manager) maintain(ctx context.Context) {
	for _, mt := range modules.ActiveAs[source.Maintainer](m.mods, modules.KindSource) {
		if err := mt.Instance.Maintain(ctx); err != nil {
			m.log.Debug("source maintenance", "module", mt.Def.Name, "err", err)
		}
	}
}

// runningOfKind counts the running jobs of these kinds, or only those with
// high priority.
func (m *Manager) runningOfKind(high bool, kinds ...string) int {
	n := 0
	for id, k := range m.runningKind {
		if slices.Contains(kinds, k) && (!high || m.runningHigh[id]) {
			n++
		}
	}
	return n
}

// stageProcessing is the kind a running download counts as once its pages
// are in: it no longer holds a download slot, but counts against
// Downloads.MaxConcurrentProcessing.
const stageProcessing = "processing"

// jobSlots frees, once each, the download slots (global and per source) and
// this server's own task slot that a running job took.
type jobSlots struct {
	srcOnce, localOnce sync.Once
	src, local         func()
}

func (s *jobSlots) freeSource() { s.srcOnce.Do(func() { s.src() }) }

func (s *jobSlots) freeLocal() {
	s.localOnce.Do(func() {
		if s.local != nil {
			s.local()
		}
	})
}

// hold registers a job as running with the slots it takes (m.mu held).
func (m *Manager) hold(id int64, kind, src string, high bool, cancel context.CancelFunc) *jobSlots {
	m.running[id] = cancel
	if high {
		m.runningHigh[id] = true
	}
	m.runningKind[id] = kind
	m.runningSrc[src]++
	slots := &jobSlots{src: func() {
		m.mu.Lock()
		m.runningSrc[src]--
		if m.runningKind[id] == model.JobKindDownload {
			m.runningKind[id] = stageProcessing
		}
		m.mu.Unlock()
		m.queue.signal()
	}}
	m.slots[id] = slots
	return slots
}

// drop forgets a job that stopped running, freeing what it still holds.
func (m *Manager) drop(id int64, slots *jobSlots) {
	slots.freeSource()
	slots.freeLocal()
	m.mu.Lock()
	delete(m.running, id)
	delete(m.runningKind, id)
	delete(m.runningHigh, id)
	delete(m.slots, id)
	m.mu.Unlock()
}

// OnWorkers is a Processor that can say whether a chapter's processing
// runs on the workers right now.
type OnWorkers interface {
	OnWorkers(ctx context.Context) bool
}

// pagesIn is called once a job's pages are here (or with a worker that
// downloaded them). When the workers process them, nothing heavy is left
// for this server and talking to the source is over: the chapter gives its
// download slots and this server's own task slot to the next one instead of
// holding them for the hours a worker may take. Processed here, it keeps
// them, so the limits still bound this server's own load.
func (m *Manager) pagesIn(ctx context.Context, jobID int64) {
	ow, ok := m.Processor.(OnWorkers)
	if !ok || !ow.OnWorkers(ctx) {
		return
	}
	m.mu.Lock()
	slots := m.slots[jobID]
	m.mu.Unlock()
	if slots == nil {
		return
	}
	slots.freeSource()
	slots.freeLocal()
}

// localWait is how often a chapter waiting for one of this server's own
// slots looks again (and offers itself to the workers again).
const localWait = 2 * time.Second

// takeLocal takes one of this server's own task slots when one is free.
// With this server's own work switched off a download never gets one — it
// waits for a worker — but reprocessing a file still runs, since its image
// work is handed to the workers too and only the file handling stays here.
// A high priority job has slots of its own. The function gives it back.
func (m *Manager) takeLocal(ctx context.Context, kind string, high bool) (release func(), ok bool) {
	dl, _ := m.settings.Downloads(ctx)
	m.mu.Lock()
	defer m.mu.Unlock()
	if dl.LocalOff() && kind == model.JobKindDownload {
		return nil, false
	}
	count := &m.local
	if high {
		count = &m.localHigh
	}
	if dl.MaxLocalTasks > 0 && *count >= dl.MaxLocalTasks {
		return nil, false
	}
	*count++
	return func() {
		m.mu.Lock()
		*count--
		m.mu.Unlock()
		m.queue.signal()
	}, true
}
