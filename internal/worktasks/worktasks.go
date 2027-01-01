// Package worktasks is the ledger of work handed to workers: what is
// waiting, who holds it, and what became of it. Workers pull from it (they
// never listen on a port), so every hand-out is a compare-and-set on one
// row — which both SQLite and PostgreSQL do without row locks.
package worktasks

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"log/slog"
	"slices"
	"sync"
	"sync/atomic"
	"time"

	"github.com/uptrace/bun"

	"github.com/Asion001/mangarr/internal/db"
	"github.com/Asion001/mangarr/internal/model"
	"github.com/Asion001/mangarr/internal/textcut"
)

// Lease is how long a worker holds a task before it has to say it is still
// alive, and how long the reaper waits before taking it back.
const Lease = 2 * time.Minute

// MaxAttempts is how often a task is handed out before it is given up on.
// A worker that dies mid-chapter costs one attempt.
const MaxAttempts = 3

// Unclaimed is how long a task may wait for a worker that never comes. It
// only applies while no worker that could do it is online — a queue behind
// busy workers waits as long as it needs to.
const Unclaimed = time.Minute

// OnlineWithin is how long after its last word a worker still counts as
// being here.
const OnlineWithin = 2 * time.Minute

// ErrNotYours is returned when a worker acts on a task it doesn't hold —
// its lease expired and someone else has it now. The worker drops the task
// and asks for another.
var ErrNotYours = errors.New("this task is not leased to you")

// Ledger stores and hands out worker tasks.
type Ledger struct {
	db  *db.DB
	log *slog.Logger
	// claimMu makes capacity checks and the following compare-and-set one
	// scheduling decision, so simultaneous polls cannot overbook a limit.
	claimMu sync.Mutex
	// DataDir is where a task's payload is staged, for the work that trades
	// files rather than page uploads.
	DataDir string
	// Changed (optional) is called whenever a task's state changes, so the
	// download manager can look at the job again without waiting for a tick.
	Changed func(jobID int64)
	// Abandoned (optional) is called when a task is given up on, so the job
	// it belongs to isn't left waiting for a worker that never comes back.
	Abandoned func(task model.WorkerTask)

	waitMu  sync.Mutex
	waiting map[int64]chan error
}

func New(d *db.DB, log *slog.Logger) *Ledger {
	return &Ledger{db: d, log: log}
}

// DB is the database the ledger lives in, for callers that have the ledger
// and nothing else (a module implementation, say).
func (l *Ledger) DB() *db.DB { return l.db }

// theLedger is this process's ledger. Module implementations hand work to
// workers through it, and the core may not import them to pass it in.
var theLedger atomic.Pointer[Ledger]

// SetDefault publishes the ledger for those modules.
func SetDefault(l *Ledger) { theLedger.Store(l) }

// Default is the process's ledger (nil before the server has wired one).
func Default() *Ledger { return theLedger.Load() }

// Add stores a task to be picked up. Kind, JobID and Spec must be set.
func (l *Ledger) Add(ctx context.Context, t *model.WorkerTask) error {
	now := time.Now().UTC()
	t.State = model.TaskPending
	t.CreatedAt = now
	if t.NotBefore.IsZero() {
		t.NotBefore = now
	}
	if t.Spec == nil {
		t.Spec = map[string]any{}
	}
	if t.JobID != 0 {
		if err := l.db.NewSelect().Model((*model.DownloadJob)(nil)).Column("high_priority", "reading").Where("id = ?", t.JobID).
			Scan(ctx, &t.HighPriority, &t.Reading); err != nil && !errors.Is(err, sql.ErrNoRows) {
			return err
		}
	} else if t.Kind == model.TaskUpscale {
		t.HighPriority = true // upscaling for no job: someone waits for it on their screen
	}
	if _, err := l.db.NewInsert().Model(t).Exec(ctx); err != nil {
		return err
	}
	l.changed(t.JobID)
	return nil
}

// Claim hands one waiting task to a worker: the first it may do, high
// priority ones before the rest, oldest first. It returns nil when there is
// nothing for it. The limits are the tasks leased at once in all, and how
// many a worker without a limit of its own holds.
func (l *Ledger) Claim(ctx context.Context, workerID int64, kinds []string, limits ...int) (*model.WorkerTask, error) {
	return l.ClaimUpTo(ctx, workerID, 0, kinds, limits...)
}

// ClaimUpTo is Claim for a worker that says itself how many tasks it takes
// at once (own; 0: what the server says).
func (l *Ledger) ClaimUpTo(ctx context.Context, workerID int64, own int, kinds []string, limits ...int) (*model.WorkerTask, error) {
	if len(kinds) == 0 {
		return nil, nil
	}
	l.claimMu.Lock()
	defer l.claimMu.Unlock()
	asked := kinds
	// a task kept for this worker (an upscale route's) is its own even when
	// a worker with a better priority would take that kind of work
	mine := kinds
	perWorker := 1
	var fl *floor
	room := true
	if len(limits) > 0 {
		if len(limits) > 1 {
			perWorker = max(limits[1], 1)
		}
		var err error
		if fl, err = l.floor(ctx, workerID, own, limits[0], perWorker); err != nil || fl == nil {
			return nil, err
		}
		if room = fl.room(); !room && !fl.roomHigh() {
			return nil, nil
		}
		var yielded []string
		kinds, yielded = fl.claimable(kinds)
		mine = append(append([]string(nil), kinds...), yielded...)
	}
	free := map[string]bool{}
	for _, k := range kinds {
		free[k] = true
	}
	var worker model.Worker
	if err := l.db.NewSelect().Model(&worker).Where("id = ?", workerID).Scan(ctx); err != nil {
		return nil, err
	}
	now := time.Now().UTC()
	seen := map[string]pinState{} // the workers tasks are kept for
	// high priority work goes ahead of everything that waits
	var high []model.WorkerTask
	if err := l.db.NewSelect().Model(&high).
		Where("state = ? AND not_before <= ?", model.TaskPending, now).
		Where("kind IN (?) AND high_priority = ?", bun.List(asked), true).
		OrderExpr("CASE WHEN reading THEN 0 ELSE 1 END, id").Limit(claimPageSize).Scan(ctx); err != nil {
		return nil, err
	}
	for _, t := range high {
		if fl != nil && fl.reading[workerID] > 0 && !t.Reading && heavy(t.Kind) {
			continue // not next to the chapter someone reads
		}
		can := free
		if !room {
			// full, but what it holds can pause for this one
			if !fl.pausesFor(&t, now) {
				continue
			}
			can = map[string]bool{t.Kind: true}
		}
		if got, err := l.tryClaim(ctx, &worker, t, now, perWorker, can, seen); err != nil || got != nil {
			return got, err
		}
	}
	if !room {
		return nil, nil
	}
	if fl != nil && fl.urgent[workerID] > 0 {
		// other processing would only wait there for the high priority task
		mine = slices.DeleteFunc(slices.Clone(mine), heavy)
	}
	if len(mine) == 0 {
		return nil, nil
	}
	// tasks it may not take (kept for others, or needing an upscaler it
	// lacks) can fill a page: look further, a page at a time
	var after int64
	for range claimPages {
		var waiting []model.WorkerTask
		err := l.db.NewSelect().Model(&waiting).
			Where("state = ? AND not_before <= ?", model.TaskPending, now).
			Where("kind IN (?)", bun.List(mine)).
			Where("id > ?", after).
			Order("id").Limit(claimPageSize).Scan(ctx)
		if err != nil {
			return nil, err
		}
		for _, t := range waiting {
			after = t.ID
			if t.HighPriority {
				continue // looked at above
			}
			got, err := l.tryClaim(ctx, &worker, t, now, perWorker, free, seen)
			if err != nil || got != nil {
				return got, err
			}
		}
		if len(waiting) < claimPageSize {
			break
		}
	}
	return nil, nil
}

// claimPageSize and claimPages bound how far one Claim looks.
const (
	claimPageSize = 100
	claimPages    = 20
)

// tryClaim leases t to the worker when it may do it; nil when it may not,
// or another worker was quicker.
func (l *Ledger) tryClaim(ctx context.Context, worker *model.Worker, t model.WorkerTask, now time.Time, perWorker int, free map[string]bool, seen map[string]pinState) (*model.WorkerTask, error) {
	workerID := worker.ID
	pin := PinOf(&t)
	switch {
	case len(pin.Workers) > 0 && !l.pinAllows(ctx, pin, workerID, t.Kind, perWorker, seen):
		return nil, nil // kept for other workers while they are around
	case !pin.Has(workerID) && !free[t.Kind]:
		return nil, nil
	}
	if !upscalesIfNeeded(worker, &t) {
		return nil, nil // pages that need upscaling, and it can't
	}
	until := now.Add(Lease)
	// the compare-and-set: only one worker can move a row out of pending
	res, err := l.db.NewUpdate().Model((*model.WorkerTask)(nil)).
		Set("state = ?", model.TaskLeased).Set("worker_id = ?", workerID).
		Set("lease_until = ?", until).Set("heartbeat_at = ?", now).Set("started_at = COALESCE(started_at, ?)", now).
		Set("attempt = attempt + 1").Set("cancel = ?", false).
		Where("id = ? AND state = ?", t.ID, model.TaskPending).Exec(ctx)
	if err != nil {
		return nil, err
	}
	if n, _ := res.RowsAffected(); n != 1 {
		return nil, nil // another worker was quicker
	}
	got := t
	got.State, got.WorkerID, got.LeaseUntil, got.Attempt = model.TaskLeased, workerID, &until, t.Attempt+1
	got.HeartbeatAt, got.Cancel = &now, false
	if got.StartedAt == nil {
		got.StartedAt = &now
	}
	l.changed(got.JobID)
	return &got, nil
}

// heavy reports whether a kind of task works the machine's GPU or CPU, and
// so pauses for a high priority one. Fetching a chapter's pages doesn't, and
// its links may not outlive a long pause.
func heavy(kind string) bool { return kind != model.TaskDownload }

// floor is who holds what when a worker asks for work.
type floor struct {
	workers []model.Worker
	current *model.Worker
	// own is what the asking worker says it takes at once (0: nothing).
	own, global, perWorker int
	// held counts the tasks of each worker, high the high priority ones
	// among them, urgent those that pause the rest and reading those of them
	// for a chapter being read.
	held, high, urgent, reading map[int64]int
	total, totalHigh            int
}

// floor reads it; nil when the worker isn't there (any more).
func (l *Ledger) floor(ctx context.Context, workerID int64, own, global, perWorker int) (*floor, error) {
	f := &floor{own: own, global: global, perWorker: perWorker, held: map[int64]int{}, high: map[int64]int{}, urgent: map[int64]int{}, reading: map[int64]int{}}
	if err := l.db.NewSelect().Model(&f.workers).Where("enabled = ?", true).Scan(ctx); err != nil {
		return nil, err
	}
	for i := range f.workers {
		if f.workers[i].ID == workerID {
			f.current = &f.workers[i]
		}
	}
	if f.current == nil {
		return nil, nil
	}
	var counts []struct {
		WorkerID int64  `bun:"worker_id"`
		Kind     string `bun:"kind"`
		High     bool   `bun:"high_priority"`
		Reading  bool   `bun:"reading"`
		Count    int    `bun:"count"`
	}
	if err := l.db.NewSelect().Model((*model.WorkerTask)(nil)).
		ColumnExpr("worker_id, kind, high_priority, reading, COUNT(*) AS count").Where("state = ?", model.TaskLeased).
		GroupExpr("worker_id, kind, high_priority, reading").Scan(ctx, &counts); err != nil {
		return nil, err
	}
	for _, c := range counts {
		f.held[c.WorkerID] += c.Count
		f.total += c.Count
		if c.High {
			f.high[c.WorkerID] += c.Count
			f.totalHigh += c.Count
			if heavy(c.Kind) {
				f.urgent[c.WorkerID] += c.Count
				if c.Reading {
					f.reading[c.WorkerID] += c.Count
				}
			}
		}
	}
	return f, nil
}

func (f *floor) limit(w *model.Worker) int {
	n := w.Concurrent
	if n <= 0 {
		n = f.perWorker
	}
	if w == f.current && f.own > 0 {
		n = min(n, f.own)
	}
	return max(n, 1)
}

func (f *floor) spare(w *model.Worker) bool { return f.held[w.ID] < f.limit(w) }

// pauses reports whether a worker has room for high priority work because
// the rest of what it holds can pause.
func (f *floor) pauses(w *model.Worker) bool {
	can, _ := w.Info[InfoPause].(bool)
	return can && f.high[w.ID] < f.limit(w)
}

// room: the installation and the asking worker may take another task.
func (f *floor) room() bool {
	return (f.global <= 0 || f.total < f.global) && f.spare(f.current)
}

// roomHigh: they may take another high priority one, the rest pausing.
func (f *floor) roomHigh() bool {
	return (f.global <= 0 || f.totalHigh < f.global) && f.pauses(f.current)
}

// idleFirst is how long a high priority task waits for a worker that has
// nothing to pause, before a full one takes it.
const idleFirst = 3 * time.Second

// pausesFor reports whether the asking worker, which is full, should pause
// its work for a task: it can do it, and no better one is about to take it.
func (f *floor) pausesFor(t *model.WorkerTask, now time.Time) bool {
	if !takes(f.current, t.Kind) {
		return false
	}
	if now.Sub(t.CreatedAt) >= idleFirst {
		return true
	}
	pin := PinOf(t)
	for i := range f.workers {
		w := &f.workers[i]
		if w == f.current || !online(w, now) || !takes(w, t.Kind) || !upscalesIfNeeded(w, t) || (len(pin.Workers) > 0 && !pin.Has(w.ID)) {
			continue
		}
		if f.spare(w) || (w.Priority < f.current.Priority && f.pauses(w)) {
			return false
		}
	}
	return true
}

// claimable narrows kinds to those no compatible worker above this one could
// take right now: a lower-priority worker gets a kind only when every online
// worker with a better priority that does that kind is full. Priority is
// ascending, like module priority.
func (f *floor) claimable(kinds []string) (free, yielded []string) {
	now := time.Now()
	for _, kind := range kinds {
		if kind == model.TaskEncode && !takes(f.current, kind) {
			continue // a worker too old to process pages still holds the role
		}
		yield := false
		for i := range f.workers {
			w := &f.workers[i]
			if w != f.current && w.Priority < f.current.Priority && online(w, now) && takes(w, kind) && f.spare(w) {
				yield = true
				break
			}
		}
		if yield {
			yielded = append(yielded, kind)
		} else {
			free = append(free, kind)
		}
	}
	return free, yielded
}

// takes reports whether a worker can actually do a kind of task. A worker
// without an upscaling model drops the upscale role when it says hello, even
// though its key still carries it, so it never asks for that work.
func takes(w *model.Worker, kind string) bool {
	if !w.Offers(kind) {
		return false
	}
	switch kind {
	case model.TaskUpscale:
		models, _ := w.Info["models"].([]any)
		return len(models) > 0
	case model.TaskEncode:
		// only a worker that says it can process pages: one from before
		// processing moved to workers holds the role but can't do the work
		ok, _ := w.Info[InfoProcess].(bool)
		return ok
	case model.TaskMoods:
		// only a worker that has ONNX Runtime says it can
		ok, _ := w.Info[InfoMoods].(bool)
		return ok
	}
	return true
}

// InfoPause is what a worker puts in its hello to say that its tasks pause
// while it does a high priority one.
const InfoPause = "pause"

// InfoMoods is what a worker puts in its hello to say it can score pages
// for moods.
const InfoMoods = "moods"

// SpecNeedsUpscale marks an encode task whose pages need upscaling: only a
// worker with an upscaling engine can do it.
const SpecNeedsUpscale = "needsUpscale"

// upscalesIfNeeded reports whether a worker can do a task's upscaling, when
// the task has any: it holds the upscale role and has a model to do it with.
func upscalesIfNeeded(w *model.Worker, t *model.WorkerTask) bool {
	if t.Kind != model.TaskEncode {
		return true
	}
	need, known := t.Spec[SpecNeedsUpscale].(bool)
	if !known {
		// written before the server said: any task whose profile upscales
		profile, _ := t.Spec["profile"].(map[string]any)
		upscale, _ := profile["upscale"].(map[string]any)
		need, _ = upscale["enabled"].(bool)
	}
	if !need {
		return true
	}
	// the upscale role is the admin's say: a worker that has an engine but
	// isn't allowed to upscale only gets pages that don't need it
	return takes(w, model.TaskUpscale)
}

// InfoProcess is what a worker puts in its hello to say it can do the
// processing stage (the encode role).
const InfoProcess = "process"

// CanDo reports whether a worker that can do this kind of task is online.
func (l *Ledger) CanDo(ctx context.Context, kind string) (bool, error) {
	return l.someoneCanDo(ctx, &model.WorkerTask{Kind: kind})
}

// CanTake reports whether a worker that can do this task, with what its
// spec asks for, is online.
func (l *Ledger) CanTake(ctx context.Context, t *model.WorkerTask) (bool, error) {
	return l.someoneCanDo(ctx, t)
}

// Progress is what a worker reports while it works.
type Progress struct {
	PagesDone  int
	PagesTotal int
	BytesIn    int64
	BytesOut   int64
	GPU        string
	// Waited is how long a finished task stood by for the machine to be free:
	// it wasn't worked on yet.
	Waited time.Duration
}

// Heartbeat renews a lease and records progress. It reports whether the
// task has been cancelled meanwhile, which is how a worker is told to stop,
// and whether it has high priority now.
func (l *Ledger) Heartbeat(ctx context.Context, taskID, workerID int64, p Progress) (cancelled, high bool, err error) {
	now := time.Now().UTC()
	res, err := l.db.NewUpdate().Model((*model.WorkerTask)(nil)).
		Set("heartbeat_at = ?", now).Set("lease_until = ?", now.Add(Lease)).
		Set("pages_done = ?", p.PagesDone).Set("pages_total = ?", p.PagesTotal).
		Set("bytes_in = ?", p.BytesIn).Set("bytes_out = ?", p.BytesOut).
		Where("id = ? AND worker_id = ? AND state = ?", taskID, workerID, model.TaskLeased).Exec(ctx)
	if err != nil {
		return false, false, err
	}
	if n, _ := res.RowsAffected(); n != 1 {
		return false, false, ErrNotYours
	}
	var t model.WorkerTask
	if err := l.db.NewSelect().Model(&t).Column("cancel", "job_id", "high_priority").Where("id = ?", taskID).Scan(ctx); err != nil {
		return false, false, err
	}
	l.changed(t.JobID)
	return t.Cancel, t.HighPriority, nil
}

// Held returns a task if this worker still holds it (and nothing else).
func (l *Ledger) Held(ctx context.Context, taskID, workerID int64) (*model.WorkerTask, error) {
	var t model.WorkerTask
	err := l.db.NewSelect().Model(&t).Where("id = ? AND worker_id = ? AND state = ?", taskID, workerID, model.TaskLeased).Scan(ctx)
	if err != nil {
		return nil, ErrNotYours
	}
	return &t, nil
}

// Finish closes a task the worker did, and counts it on the worker.
func (l *Ledger) Finish(ctx context.Context, taskID, workerID int64, p Progress) error {
	return l.close(ctx, taskID, workerID, model.TaskDone, "", p)
}

// Fail closes a task the worker could not do. The job it belongs to decides
// what that means (a retry, or a failed download).
func (l *Ledger) Fail(ctx context.Context, taskID, workerID int64, reason string, p Progress) error {
	return l.close(ctx, taskID, workerID, model.TaskFailed, reason, p)
}

func (l *Ledger) close(ctx context.Context, taskID, workerID int64, state, reason string, p Progress) error {
	now := time.Now().UTC()
	var t model.WorkerTask
	if err := l.db.NewSelect().Model(&t).Where("id = ?", taskID).Scan(ctx); err != nil {
		return err
	}
	if t.StartedAt != nil && p.Waited > 0 {
		began := t.StartedAt.Add(p.Waited)
		if began.After(now) {
			began = now
		}
		t.StartedAt = &began
	}
	err := l.db.RunInTx(ctx, nil, func(ctx context.Context, tx bun.Tx) error {
		if p.GPU != "" {
			spec := make(map[string]any, len(t.Spec)+1)
			for k, v := range t.Spec {
				spec[k] = v
			}
			spec["gpu"] = p.GPU
			if _, err := tx.NewUpdate().Model((*model.WorkerTask)(nil)).Set("spec = ?", spec).Where("id = ?", taskID).Exec(ctx); err != nil {
				return err
			}
		}
		res, err := tx.NewUpdate().Model((*model.WorkerTask)(nil)).
			Set("state = ?", state).Set("error = ?", textcut.Clean(reason)).Set("finished_at = ?", now).
			Set("pages_done = ?", p.PagesDone).Set("pages_total = ?", p.PagesTotal).
			Set("bytes_in = ?", p.BytesIn).Set("bytes_out = ?", p.BytesOut).
			Set("lease_until = NULL").Set("started_at = ?", t.StartedAt).
			Where("id = ? AND worker_id = ? AND state = ?", taskID, workerID, model.TaskLeased).Exec(ctx)
		if err != nil {
			return err
		}
		if n, _ := res.RowsAffected(); n != 1 {
			return ErrNotYours
		}
		if workerID == 0 {
			return nil
		}
		// the same transaction counts it on the worker, so the totals can't
		// drift from the tasks they come from
		q := tx.NewUpdate().Model((*model.Worker)(nil)).
			Set("pages_done = pages_done + ?", p.PagesDone).
			Set("bytes_in = bytes_in + ?", p.BytesIn).Set("bytes_out = bytes_out + ?", p.BytesOut).
			Where("id = ?", workerID)
		if state == model.TaskDone {
			q = q.Set("tasks_done = tasks_done + 1")
		} else {
			q = q.Set("tasks_failed = tasks_failed + 1")
		}
		if t.StartedAt != nil {
			q = q.Set("busy_seconds = busy_seconds + ?", now.Sub(*t.StartedAt).Seconds())
		}
		_, err = q.Exec(ctx)
		return err
	})
	if err != nil {
		return err
	}
	if state == model.TaskDone {
		l.settle(taskID, nil)
	} else {
		l.settle(taskID, fmt.Errorf("%w: %s", ErrGivenUp, reason))
	}
	l.changed(t.JobID)
	return nil
}

// Cancel asks whoever holds these tasks to stop, and drops the ones nobody
// has started. Used when a job is removed from the queue.
func (l *Ledger) Cancel(ctx context.Context, jobID int64) error {
	now := time.Now().UTC()
	if pending, err := l.OfJob(ctx, jobID); err == nil {
		for _, t := range pending {
			if t.State == model.TaskPending {
				l.settle(t.ID, ErrGivenUp)
			}
		}
	}
	if _, err := l.db.NewUpdate().Model((*model.WorkerTask)(nil)).
		Set("state = ?", model.TaskAbandoned).Set("finished_at = ?", now).Set("error = ?", "cancelled").
		Where("job_id = ? AND state = ?", jobID, model.TaskPending).Exec(ctx); err != nil {
		return err
	}
	_, err := l.db.NewUpdate().Model((*model.WorkerTask)(nil)).Set("cancel = ?", true).
		Where("job_id = ? AND state = ?", jobID, model.TaskLeased).Exec(ctx)
	return err
}

// SetPriority gives the open tasks of these jobs high priority, or takes it;
// reading is why they have it (see model.DownloadJob).
func (l *Ledger) SetPriority(ctx context.Context, jobIDs []int64, high, reading bool) error {
	_, err := l.db.NewUpdate().Model((*model.WorkerTask)(nil)).Set("high_priority = ?", high).Set("reading = ?", high && reading).
		Where("job_id IN (?) AND state IN (?)", bun.List(jobIDs), bun.List([]string{model.TaskPending, model.TaskLeased})).Exec(ctx)
	return err
}

// HeldBack reports whether a task may be standing still because of high
// priority ones, which is no reason to give up on it.
func (l *Ledger) HeldBack(ctx context.Context, taskID int64) bool {
	open := bun.List([]string{model.TaskPending, model.TaskLeased})
	ok, err := l.db.NewSelect().Model((*model.WorkerTask)(nil)).
		Where("id = ? AND state IN (?) AND high_priority = ?", taskID, open, false).
		Where("EXISTS (SELECT 1 FROM worker_tasks AS h WHERE h.high_priority = ? AND h.kind <> ? AND h.state IN (?))", true, model.TaskDownload, open).
		Exists(ctx)
	return err == nil && ok
}

// HandBack returns tasks a worker is giving up on (it is shutting down), so
// another worker can have them at once instead of after a lease.
func (l *Ledger) HandBack(ctx context.Context, workerID int64, taskIDs []int64) (int, error) {
	q := l.db.NewUpdate().Model((*model.WorkerTask)(nil)).
		Set("state = ?", model.TaskPending).Set("lease_until = NULL").Set("worker_id = NULL").
		Where("worker_id = ? AND state = ?", workerID, model.TaskLeased)
	if len(taskIDs) > 0 {
		q = q.Where("id IN (?)", bun.List(taskIDs))
	}
	res, err := q.Exec(ctx)
	if err != nil {
		return 0, err
	}
	n, _ := res.RowsAffected()
	return int(n), nil
}

// Reap takes back tasks whose worker went quiet, and gives up on the ones
// that have been tried too often.
func (l *Ledger) Reap(ctx context.Context) (requeued, abandoned int, err error) {
	now := time.Now().UTC()
	var expired []model.WorkerTask
	if err := l.db.NewSelect().Model(&expired).
		Where("state = ? AND lease_until IS NOT NULL AND lease_until < ?", model.TaskLeased, now).
		Limit(100).Scan(ctx); err != nil {
		return 0, 0, err
	}
	for _, t := range expired {
		state, reason := model.TaskPending, ""
		if t.Attempt >= MaxAttempts {
			state, reason = model.TaskAbandoned, fmt.Sprintf("no worker finished it in %d tries", t.Attempt)
		}
		q := l.db.NewUpdate().Model((*model.WorkerTask)(nil)).
			Set("state = ?", state).Set("lease_until = NULL").Set("worker_id = NULL").Set("error = ?", textcut.Clean(reason)).
			Where("id = ? AND state = ?", t.ID, model.TaskLeased)
		if state == model.TaskAbandoned {
			q = q.Set("finished_at = ?", now)
		}
		res, err := q.Exec(ctx)
		if err != nil {
			return requeued, abandoned, err
		}
		if n, _ := res.RowsAffected(); n != 1 {
			continue
		}
		if state == model.TaskAbandoned {
			abandoned++
			l.settle(t.ID, ErrGivenUp)
			t.State, t.Error = model.TaskAbandoned, reason
			l.givenUp(t)
		} else {
			requeued++
		}
		l.log.Info("a worker task came back", "task", t.ID, "job", t.JobID, "attempt", t.Attempt, "state", state)
		l.changed(t.JobID)
	}
	return requeued, abandoned, nil
}

// DropUnclaimed gives up on tasks nobody can do: they were written for a
// worker that was online at the time and has since gone away. It is part of
// the reaper, and separate so a test can run it on its own.
func (l *Ledger) DropUnclaimed(ctx context.Context) (int, error) {
	var waiting []model.WorkerTask
	err := l.db.NewSelect().Model(&waiting).
		Where("state = ? AND created_at < ?", model.TaskPending, time.Now().UTC().Add(-Unclaimed)).
		Limit(100).Scan(ctx)
	if err != nil || len(waiting) == 0 {
		return 0, err
	}
	dropped := 0
	for _, t := range waiting {
		ok, err := l.someoneCanDo(ctx, &t)
		if err != nil {
			return dropped, err
		}
		if ok {
			continue // a worker for this is here; it is just busy
		}
		reason := "no worker that can do this is online"
		res, err := l.db.NewUpdate().Model((*model.WorkerTask)(nil)).
			Set("state = ?", model.TaskAbandoned).Set("finished_at = ?", time.Now().UTC()).Set("error = ?", textcut.Clean(reason)).
			Where("id = ? AND state = ?", t.ID, model.TaskPending).Exec(ctx)
		if err != nil {
			return dropped, err
		}
		if n, _ := res.RowsAffected(); n != 1 {
			continue
		}
		dropped++
		l.log.Info("nobody can do this task; handing it back", "task", t.ID, "job", t.JobID, "kind", t.Kind)
		l.settle(t.ID, ErrGivenUp)
		t.State, t.Error = model.TaskAbandoned, reason
		l.givenUp(t)
	}
	return dropped, nil
}

// someoneCanDo reports whether a worker that may do this task has been here
// recently.
func (l *Ledger) someoneCanDo(ctx context.Context, t *model.WorkerTask) (bool, error) {
	var list []model.Worker
	if err := l.db.NewSelect().Model(&list).Where("enabled = ?", true).Scan(ctx); err != nil {
		return false, err
	}
	pin := PinOf(t)
	for _, w := range list {
		if pin.Strict && !pin.Has(w.ID) {
			continue // kept for some workers, which have to be the ones
		}
		if takes(&w, t.Kind) && upscalesIfNeeded(&w, t) && w.LastSeenAt != nil && time.Since(*w.LastSeenAt) < OnlineWithin {
			return true, nil
		}
	}
	return false, nil
}

// OfJob lists a job's tasks, oldest first.
func (l *Ledger) OfJob(ctx context.Context, jobID int64) ([]model.WorkerTask, error) {
	var out []model.WorkerTask
	err := l.db.NewSelect().Model(&out).Where("job_id = ?", jobID).Order("id").Scan(ctx)
	return out, err
}

// OpenJobs is the set of jobs with a task still to be done, of the given
// kinds (any kind when none are given), so the download manager leaves them
// alone.
func (l *Ledger) OpenJobs(ctx context.Context, kinds ...string) (map[int64]bool, error) {
	var ids []int64
	q := l.db.NewSelect().Model((*model.WorkerTask)(nil)).Column("job_id").
		Where("state IN (?)", bun.List([]string{model.TaskPending, model.TaskLeased}))
	if len(kinds) > 0 {
		q = q.Where("kind IN (?)", bun.List(kinds))
	}
	err := q.Scan(ctx, &ids)
	out := map[int64]bool{}
	for _, id := range ids {
		out[id] = true
	}
	return out, err
}

// Orphan is the processing task a job left with a worker when the server
// stopped while waiting for it: still open, or done after the job went back
// to the queue (since), with nobody here to collect it.
func (l *Ledger) Orphan(ctx context.Context, jobID int64, since time.Time) (*model.WorkerTask, error) {
	var t model.WorkerTask
	err := l.db.NewSelect().Model(&t).Where("job_id = ? AND kind = ?", jobID, model.TaskEncode).
		WhereGroup(" AND ", func(q *bun.SelectQuery) *bun.SelectQuery {
			return q.Where("state IN (?)", bun.List([]string{model.TaskPending, model.TaskLeased})).
				WhereOr("state = ? AND finished_at > ?", model.TaskDone, since)
		}).
		OrderExpr("id DESC").Limit(1).Scan(ctx)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &t, nil
}

// Prune deletes finished tasks older than keep, so the ledger stays the
// recent history and not the whole of it.
func (l *Ledger) Prune(ctx context.Context, keep time.Duration) (int, error) {
	cutoff := time.Now().UTC().Add(-keep)
	res, err := l.db.NewDelete().Model((*model.WorkerTask)(nil)).
		Where("state IN (?) AND finished_at < ?", bun.List([]string{model.TaskDone, model.TaskFailed, model.TaskAbandoned}), cutoff).
		Exec(ctx)
	if err != nil {
		return 0, err
	}
	n, _ := res.RowsAffected()
	return int(n), nil
}

// givenUp tells the job's owner that nobody is going to do this task.
func (l *Ledger) givenUp(t model.WorkerTask) {
	if l.Abandoned != nil {
		l.Abandoned(t)
	}
}

func (l *Ledger) changed(jobID int64) {
	if l.Changed != nil && jobID != 0 {
		l.Changed(jobID)
	}
}

// reapEvery is how often expired leases are looked for. It has to be well
// under Lease, or a worker that died holds its task for much longer than
// the lease says.
const reapEvery = 30 * time.Second

// keepFinished is how long finished tasks stay as history.
const keepFinished = 14 * 24 * time.Hour

// Start runs the reaper: tasks whose worker went quiet come back, and old
// finished ones are dropped once a day.
func (l *Ledger) Start(ctx context.Context) error {
	// upscaling that belongs to no job was for someone waiting in the
	// process before this one
	now := time.Now().UTC()
	if _, err := l.db.NewUpdate().Model((*model.WorkerTask)(nil)).
		Set("state = ?", model.TaskAbandoned).Set("finished_at = ?", now).Set("error = ?", "the server was restarted").
		Where("kind = ? AND job_id IS NULL AND state IN (?)", model.TaskUpscale, bun.List([]string{model.TaskPending, model.TaskLeased})).Exec(ctx); err != nil {
		return err
	}
	go func() {
		reap := time.NewTicker(reapEvery)
		defer reap.Stop()
		prune := time.NewTicker(24 * time.Hour)
		defer prune.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-reap.C:
				if _, _, err := l.Reap(ctx); err != nil && ctx.Err() == nil {
					l.log.Warn("could not take back expired worker tasks", "err", err)
				}
				if _, err := l.DropUnclaimed(ctx); err != nil && ctx.Err() == nil {
					l.log.Warn("could not hand back unclaimed worker tasks", "err", err)
				}
			case <-prune.C:
				if n, err := l.Prune(ctx, keepFinished); err != nil && ctx.Err() == nil {
					l.log.Warn("could not prune worker tasks", "err", err)
				} else if n > 0 {
					l.log.Info("pruned finished worker tasks", "count", n)
				}
			}
		}
	}()
	return nil
}

// ---- waiting for a task -----------------------------------------------------

// ErrGivenUp is delivered to whoever is waiting when a task was abandoned:
// no worker finished it, so the caller should do the work itself.
var ErrGivenUp = errors.New("no worker finished this task")

// Await says that someone is waiting for this task's outcome. The channel
// carries nil when a worker finished it and an error when it was given up
// on; nothing is sent while the task is simply passed to another worker.
// The caller must call Forget when it stops waiting.
func (l *Ledger) Await(taskID int64) <-chan error {
	ch := make(chan error, 1)
	l.waitMu.Lock()
	if l.waiting == nil {
		l.waiting = map[int64]chan error{}
	}
	l.waiting[taskID] = ch
	l.waitMu.Unlock()
	return ch
}

// Forget drops the interest registered by Await.
func (l *Ledger) Forget(taskID int64) {
	l.waitMu.Lock()
	delete(l.waiting, taskID)
	l.waitMu.Unlock()
}

// settle tells whoever waits for a task how it ended.
func (l *Ledger) settle(taskID int64, err error) {
	l.waitMu.Lock()
	ch, ok := l.waiting[taskID]
	delete(l.waiting, taskID)
	l.waitMu.Unlock()
	if ok {
		ch <- err
		close(ch)
	}
}

// CancelTask asks whoever holds one task to stop, or drops it if nobody has
// started it.
func (l *Ledger) CancelTask(ctx context.Context, taskID int64) error {
	now := time.Now().UTC()
	res, err := l.db.NewUpdate().Model((*model.WorkerTask)(nil)).
		Set("state = ?", model.TaskAbandoned).Set("finished_at = ?", now).Set("error = ?", "cancelled").
		Where("id = ? AND state = ?", taskID, model.TaskPending).Exec(ctx)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 1 {
		l.settle(taskID, ErrGivenUp)
		return nil
	}
	_, err = l.db.NewUpdate().Model((*model.WorkerTask)(nil)).Set("cancel = ?", true).
		Where("id = ? AND state = ?", taskID, model.TaskLeased).Exec(ctx)
	return err
}

// ---- which job a piece of work belongs to ------------------------------------

type adoptKey struct{}

// WithAdopted marks a context as picking up a processing task a worker
// already has, instead of handing out a new one.
func WithAdopted(ctx context.Context, t *model.WorkerTask) context.Context {
	return context.WithValue(ctx, adoptKey{}, t)
}

// Adopted is the task WithAdopted put in the context, if any.
func Adopted(ctx context.Context) *model.WorkerTask {
	t, _ := ctx.Value(adoptKey{}).(*model.WorkerTask)
	return t
}

type jobKey struct{}

// WithJob marks a context as belonging to a download job, so work started
// deeper in the pipeline (upscaling a batch, say) can be attached to it.
func WithJob(ctx context.Context, jobID int64) context.Context {
	return context.WithValue(ctx, jobKey{}, jobID)
}

// JobFrom is the job a context belongs to (0 when it belongs to none).
func JobFrom(ctx context.Context) int64 {
	id, _ := ctx.Value(jobKey{}).(int64)
	return id
}
