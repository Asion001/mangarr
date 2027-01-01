package downloads

import (
	"context"
	"sync"
	"time"

	"github.com/uptrace/bun"

	"github.com/Asion001/mangarr/internal/model"
)

// ReadingFor is how long a chapter counts as being read after the last page
// someone asked for or turned.
const ReadingFor = 3 * time.Minute

// readers are the chapters being read while they aren't downloaded yet.
// Their downloads have high priority until nobody reads them any more.
type readers struct {
	mu   sync.Mutex
	last map[int64]time.Time
	// declined are those someone gave normal priority meanwhile.
	declined map[int64]bool
	// known: what the queue says was looked at since the start, when entries
	// may be left from before it.
	known bool
}

// ReadingNow says that someone reads a chapter that isn't downloaded yet.
func (m *Manager) ReadingNow(chapterID int64) {
	r := &m.reading
	r.mu.Lock()
	if r.last == nil {
		r.last, r.declined = map[int64]time.Time{}, map[int64]bool{}
	}
	_, again := r.last[chapterID]
	r.last[chapterID] = time.Now()
	r.mu.Unlock()
	if !again {
		m.queue.signal()
	}
}

// StillReading says that someone turned a page of these chapters, which may
// all have been fetched ahead.
func (m *Manager) StillReading(chapterIDs []int64) {
	r := &m.reading
	r.mu.Lock()
	defer r.mu.Unlock()
	for _, id := range chapterIDs {
		if _, ok := r.last[id]; ok {
			r.last[id] = time.Now()
		}
	}
}

// declineReading keeps the entries that someone gives normal priority now
// from getting it back while their chapters are read on.
func (m *Manager) declineReading(ctx context.Context, jobIDs []int64) error {
	var chapters []int64
	if err := m.db.NewSelect().Model((*model.DownloadJob)(nil)).Column("chapter_id").
		Where("id IN (?) AND reading = ?", bun.List(jobIDs), true).Scan(ctx, &chapters); err != nil {
		return err
	}
	r := &m.reading
	r.mu.Lock()
	defer r.mu.Unlock()
	for _, id := range chapters {
		if _, ok := r.last[id]; ok {
			r.declined[id] = true
		}
	}
	return nil
}

// followReading gives the downloads of chapters being read high priority,
// and takes it from those nobody reads any more.
func (m *Manager) followReading(ctx context.Context, now time.Time) {
	r := &m.reading
	r.mu.Lock()
	ended := !r.known
	wanted := []int64{0} // never empty, for IN
	for id, at := range r.last {
		switch {
		case now.Sub(at) > ReadingFor:
			delete(r.last, id)
			delete(r.declined, id)
			ended = true
		case !r.declined[id]:
			wanted = append(wanted, id)
		}
	}
	r.mu.Unlock()
	change := func(high bool, which func(*bun.SelectQuery) *bun.SelectQuery) bool {
		var ids []int64
		err := which(m.db.NewSelect().Model((*model.DownloadJob)(nil)).Column("id")).Scan(ctx, &ids)
		if err == nil && len(ids) > 0 {
			if _, err = m.db.NewUpdate().Model((*model.DownloadJob)(nil)).Set("high_priority = ?", high).Set("reading = ?", high).
				Where("id IN (?) AND (reading = ? OR high_priority = ?)", bun.List(ids), true, false).Exec(ctx); err == nil {
				err = m.setHigh(ctx, ids, high, true)
			}
			m.bus.Changed("queue", "sync", 0)
		}
		if err != nil && ctx.Err() == nil {
			m.log.Warn("could not change the priority of a chapter being read", "err", err)
		}
		return err == nil
	}
	if len(wanted) > 1 {
		change(true, func(q *bun.SelectQuery) *bun.SelectQuery {
			return q.Where("chapter_id IN (?) AND kind = ? AND high_priority = ?", bun.List(wanted), model.JobKindDownload, false).
				Where("status IN (?)", bun.List([]string{model.JobQueued, model.JobDownloading, model.JobProcessing}))
		})
	}
	if ended {
		ok := change(false, func(q *bun.SelectQuery) *bun.SelectQuery {
			return q.Where("reading = ? AND chapter_id NOT IN (?)", true, bun.List(wanted))
		})
		r.mu.Lock()
		r.known = ok
		r.mu.Unlock()
	}
}
