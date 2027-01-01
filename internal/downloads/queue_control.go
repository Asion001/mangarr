package downloads

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"time"

	"github.com/uptrace/bun"

	"github.com/Asion001/mangarr/internal/model"
	"github.com/Asion001/mangarr/internal/progress"
)

// Hold stops starting jobs (true) or starts again (false).
func (m *Manager) Hold(on bool) {
	m.mu.Lock()
	m.held = on
	m.mu.Unlock()
	m.queue.signal()
}

// CancelAll stops every running job; they're queued again on next start.
func (m *Manager) CancelAll() {
	m.mu.Lock()
	defer m.mu.Unlock()
	for _, c := range m.running {
		c()
	}
}

// Running is the number of jobs running now.
func (m *Manager) Running() int {
	m.mu.Lock()
	defer m.mu.Unlock()
	return len(m.running)
}

// Cancel stops a running job (used when the user removes it from the queue),
// here and on whichever worker is doing it.
func (m *Manager) Cancel(jobID int64) {
	m.mu.Lock()
	if c, ok := m.running[jobID]; ok {
		c()
	}
	m.mu.Unlock()
	if m.Tasks != nil {
		if err := m.Tasks.Cancel(context.Background(), jobID); err != nil {
			m.log.Warn("could not cancel a job's worker tasks", "job", jobID, "err", err)
		}
	}
}

func (m *Manager) setStatus(ctx context.Context, job *model.DownloadJob, status string, chapterState string) {
	now := time.Now().UTC()
	job.Status, job.UpdatedAt = status, now
	cols := []string{"status", "updated_at"}
	if status == model.JobDownloading {
		// a new attempt: the last one's error no longer describes the job
		job.Error = ""
		cols = append(cols, "error")
		if job.StartedAt == nil {
			job.StartedAt = &now
			cols = append(cols, "started_at")
		}
	}
	// compare-and-set: a job paused meanwhile keeps its paused status, and
	// one handed back to the queue (Release on shutdown) stays queued
	res, err := m.db.NewUpdate().Model(job).Column(cols...).WherePK().
		Where("status NOT IN (?)", bun.List([]string{model.JobPaused, model.JobQueued})).Exec(ctx)
	if err != nil {
		return
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return
	}
	if chapterState != "" && !job.IsUpgrade && job.Kind == model.JobKindDownload {
		_, _ = m.db.NewUpdate().Model((*model.Chapter)(nil)).Set("state = ?", chapterState).Set("updated_at = ?", now).Where("id = ?", job.ChapterID).Exec(ctx)
		m.bus.Changed("chapter", "updated", job.ChapterID)
	}
	m.bus.Changed("queue", "updated", job.ID)
}

// progress records how far a download is, for the queue and the live
// stream. bytesIn is what has been pulled from the site so far (0 when the
// caller doesn't count it).
func (m *Manager) progress(job *model.DownloadJob, done, total int, bytesIn int64) {
	m.Live.Update(job.ID, progress.Event{Stage: progress.StageDownload, Done: done, Total: total, BytesIn: bytesIn})
	job.PagesDone, job.PagesTotal = done, total
	if total > 0 {
		job.Progress = done * 100 / total
	}
	m.progressMu.Lock()
	last := m.lastPersist[job.ID]
	persist := time.Since(last) > 2*time.Second || done == total
	if persist {
		m.lastPersist[job.ID] = time.Now()
	}
	m.progressMu.Unlock()
	if persist {
		_, _ = m.db.NewUpdate().Model(job).Column("pages_done", "pages_total", "progress").WherePK().Exec(context.Background())
		m.bus.Changed("queue", "updated", job.ID)
	}
}

// claim atomically moves a queued job to "downloading" so a stale dispatch
// snapshot can never run the same job twice.
func (m *Manager) claim(ctx context.Context, job *model.DownloadJob) bool {
	now := time.Now().UTC()
	res, err := m.db.NewUpdate().Model((*model.DownloadJob)(nil)).
		Set("status = ?", model.JobDownloading).Set("updated_at = ?", now).
		Where("id = ? AND status = ?", job.ID, model.JobQueued).Exec(ctx)
	if err != nil {
		return false
	}
	n, _ := res.RowsAffected()
	return n == 1
}

// Bulk applies an action to queue entries and returns how many changed.
// Actions: pause, resume, retry, remove, blocklist, high, normal, top, bottom.
func (m *Manager) Bulk(ctx context.Context, ids []int64, action string) (int, error) {
	if len(ids) == 0 {
		return 0, nil
	}
	now := time.Now().UTC()
	affected := 0
	exec := func(q *bun.UpdateQuery) error {
		res, err := q.Where("id IN (?)", bun.List(ids)).Exec(ctx)
		if err == nil {
			n, _ := res.RowsAffected()
			affected = int(n)
		}
		return err
	}
	var err error
	switch action {
	case "pause":
		err = exec(m.db.NewUpdate().Model((*model.DownloadJob)(nil)).Set("status = ?", model.JobPaused).Set("updated_at = ?", now).
			Where("status IN (?)", bun.List([]string{model.JobQueued, model.JobDownloading, model.JobProcessing})))
		if err == nil {
			// stops running ones; their status stays paused. One that reached
			// importing since it was picked finishes: stopped there, nothing
			// would move it on and it would sit at importing until a restart
			var paused []int64
			if err := m.db.NewSelect().Model((*model.DownloadJob)(nil)).Column("id").
				Where("id IN (?) AND status = ?", bun.List(ids), model.JobPaused).Scan(ctx, &paused); err != nil {
				return affected, err
			}
			for _, id := range paused {
				m.Cancel(id)
			}
			// chapters of paused downloads show as queued again
			_, err = m.db.NewUpdate().Model((*model.Chapter)(nil)).Set("state = ?", model.ChapterQueued).Set("updated_at = ?", now).
				Where("id IN (SELECT chapter_id FROM download_jobs WHERE id IN (?) AND status = ? AND kind = ? AND is_upgrade = ?)", bun.List(ids), model.JobPaused, model.JobKindDownload, false).
				Where("state IN (?)", bun.List([]string{model.ChapterDownloading, model.ChapterProcessing})).Exec(ctx)
		}
	case "resume":
		err = exec(m.db.NewUpdate().Model((*model.DownloadJob)(nil)).Set("status = ?", model.JobQueued).Set("not_before = ?", now).Set("updated_at = ?", now).
			Where("status = ?", model.JobPaused))
	case "retry":
		affected, _, err = m.queue.RetryFailed(ctx, ids)
	case "remove", "blocklist":
		for _, id := range ids {
			m.Cancel(id)
			if e := m.queue.Remove(ctx, id, action == "blocklist"); e == nil {
				affected++
			} else if !errors.Is(e, sql.ErrNoRows) {
				err = e
			}
		}
	case "high", "normal":
		high := action == "high"
		if !high {
			if err := m.declineReading(ctx, ids); err != nil {
				return 0, err
			}
		}
		err = exec(m.db.NewUpdate().Model((*model.DownloadJob)(nil)).Set("high_priority = ?", high).Set("reading = ?", false).Set("updated_at = ?", now).
			Where("high_priority <> ? AND status <> ?", high, model.JobCompleted))
		if err == nil {
			err = m.setHigh(ctx, ids, high, false)
		}
	case "top", "bottom":
		return m.queue.Move(ctx, ids, action, 0)
	default:
		return 0, fmt.Errorf("unknown action %q", action)
	}
	m.queue.signal()
	m.bus.Changed("queue", "sync", 0)
	m.bus.Changed("chapter", "updated", 0)
	return affected, err
}

// setHigh tells whatever runs these jobs now that they got high priority, or
// lost it.
func (m *Manager) setHigh(ctx context.Context, ids []int64, high, reading bool) error {
	m.mu.Lock()
	for _, id := range ids {
		if _, ok := m.running[id]; ok && high {
			m.runningHigh[id] = true
		} else {
			delete(m.runningHigh, id)
		}
	}
	m.mu.Unlock()
	for _, id := range ids {
		m.gate.Set(id, gateMode(high))
	}
	if m.Tasks == nil {
		return nil
	}
	return m.Tasks.SetPriority(ctx, ids, high, reading)
}
