// Package downloads owns the download queue: deciding what to grab
// (Searcher), queueing jobs and running the fetch → validate → process →
// import pipeline (Manager).
package downloads

import (
	"context"
	"database/sql"
	"errors"
	"strconv"
	"strings"
	"time"

	"github.com/uptrace/bun"

	"github.com/Asion001/mangarr/internal/access"
	"github.com/Asion001/mangarr/internal/activity"
	"github.com/Asion001/mangarr/internal/db"
	"github.com/Asion001/mangarr/internal/events"
	"github.com/Asion001/mangarr/internal/history"
	"github.com/Asion001/mangarr/internal/model"
)

// activeStatuses are jobs that still hold their chapter (one per chapter).
var activeStatuses = []string{model.JobQueued, model.JobPaused, model.JobDownloading, model.JobProcessing, model.JobImporting}

// ActiveStatuses returns the statuses of unfinished jobs.
func ActiveStatuses() []string { return append([]string(nil), activeStatuses...) }

type Queue struct {
	db   *db.DB
	bus  *events.Bus
	wake chan struct{}
	// Removed (optional) is told which entry was taken out of the queue.
	Removed func(job model.DownloadJob)
}

func NewQueue(d *db.DB, bus *events.Bus) *Queue {
	return &Queue{db: d, bus: bus, wake: make(chan struct{}, 1)}
}

// Wake makes the manager look at the queue now.
func (q *Queue) Wake() { q.signal() }

func (q *Queue) signal() {
	select {
	case q.wake <- struct{}{}:
	default:
	}
}

// Enqueue creates a job unless the chapter already has an active one.
func (q *Queue) Enqueue(ctx context.Context, seriesID, chapterID int64, releaseID *int64, kind string, isUpgrade bool) (*model.DownloadJob, bool, error) {
	return q.EnqueuePriority(ctx, seriesID, chapterID, releaseID, kind, isUpgrade, 0)
}

// EnqueuePriority is Enqueue with a queue priority (higher runs first).
func (q *Queue) EnqueuePriority(ctx context.Context, seriesID, chapterID int64, releaseID *int64, kind string, isUpgrade bool, priority int) (*model.DownloadJob, bool, error) {
	return q.EnqueueConfigured(ctx, seriesID, chapterID, releaseID, kind, isUpgrade, priority, JobOptions{})
}

type JobOptions struct {
	ProfileName    string
	RecycledFileID *int64
	Config         *model.ProfileConfig
	ForceDownload  bool
	PinRelease     bool
}

// EnqueueConfigured persists who asked (access.ByFrom), run-specific input and settings before dispatch can claim it.
func (q *Queue) EnqueueConfigured(ctx context.Context, seriesID, chapterID int64, releaseID *int64, kind string, isUpgrade bool, priority int, options JobOptions) (*model.DownloadJob, bool, error) {
	if preview, err := IsPreview(ctx, q.db, seriesID); err != nil {
		return nil, false, err
	} else if preview {
		return nil, false, ErrPreview
	}
	var existing model.DownloadJob
	err := q.db.NewSelect().Model(&existing).Where("chapter_id = ? AND kind <> ?", chapterID, model.JobKindCompare).Where("status IN (?)", bun.List(activeStatuses)).Limit(1).Scan(ctx)
	if err == nil {
		if err := q.Raise(ctx, chapterID, priority); err != nil {
			return nil, false, err
		}
		if err := q.db.NewSelect().Model(&existing).Where("id = ?", existing.ID).Scan(ctx); err != nil {
			return nil, false, err
		}
		return &existing, false, nil
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return nil, false, err
	}
	now := time.Now().UTC()
	job := &model.DownloadJob{Kind: kind, SeriesID: seriesID, ChapterID: chapterID, ReleaseID: releaseID, Status: model.JobQueued,
		IsUpgrade: isUpgrade, Priority: priority, NotBefore: now, CreatedAt: now, UpdatedAt: now,
		ProfileName: options.ProfileName, RecycledFileID: options.RecycledFileID, ConfigOverride: options.Config, ForceDownload: options.ForceDownload, PinRelease: options.PinRelease, By: access.ByFrom(ctx)}
	err = q.orderTx(ctx, func(ctx context.Context, tx bun.Tx) error {
		ranks, err := insertionRanks(ctx, tx, priority, 1)
		if err != nil {
			return err
		}
		job.Rank = ranks[0]
		if err := bumpOrder(ctx, tx); err != nil {
			return err
		}
		if _, err := tx.NewInsert().Model(job).Exec(ctx); err != nil {
			return err
		}
		if kind == model.JobKindDownload && !isUpgrade {
			_, err := tx.NewUpdate().Model((*model.Chapter)(nil)).Set("state = ?", model.ChapterQueued).Set("updated_at = ?", now).
				Where("id = ?", chapterID).Exec(ctx)
			return err
		}
		return nil
	})
	if err != nil {
		if isUniqueViolation(err) {
			// lost a race with a concurrent enqueue: return the winner
			var winner model.DownloadJob
			if e2 := q.db.NewSelect().Model(&winner).Where("chapter_id = ? AND kind <> ?", chapterID, model.JobKindCompare).Where("status IN (?)", bun.List(activeStatuses)).Limit(1).Scan(ctx); e2 == nil {
				return &winner, false, nil
			}
		}
		return nil, false, err
	}
	q.bus.Changed("queue", "created", job.ID)
	q.bus.Changed("chapter", "updated", chapterID)
	q.signal()
	return job, true, nil
}

// EnqueueComparison queues a comparison of upscale models on a chapter's
// pages, with high priority: someone wants to see it. It can be there next
// to the chapter's own download or processing.
func (q *Queue) EnqueueComparison(ctx context.Context, seriesID, chapterID int64, comparisonID string) (*model.DownloadJob, error) {
	now := time.Now().UTC()
	job := &model.DownloadJob{Kind: model.JobKindCompare, SeriesID: seriesID, ChapterID: chapterID, ComparisonID: comparisonID, HighPriority: true,
		Status: model.JobQueued, NotBefore: now, CreatedAt: now, UpdatedAt: now, By: access.ByFrom(ctx)}
	err := q.orderTx(ctx, func(ctx context.Context, tx bun.Tx) error {
		ranks, err := insertionRanks(ctx, tx, 0, 1)
		if err != nil {
			return err
		}
		job.Rank = ranks[0]
		if err := bumpOrder(ctx, tx); err != nil {
			return err
		}
		_, err = tx.NewInsert().Model(job).Exec(ctx)
		return err
	})
	if err != nil {
		return nil, err
	}
	q.bus.Changed("queue", "created", job.ID)
	q.signal()
	return job, nil
}

// ComparisonJob is the unfinished entry that runs a comparison (0: none).
func (q *Queue) ComparisonJob(ctx context.Context, comparisonID string) (int64, error) {
	var ids []int64
	err := q.db.NewSelect().Model((*model.DownloadJob)(nil)).Column("id").
		Where("comparison_id = ? AND kind = ? AND status <> ?", comparisonID, model.JobKindCompare, model.JobCompleted).Limit(1).Scan(ctx, &ids)
	if err != nil || len(ids) == 0 {
		return 0, err
	}
	return ids[0], nil
}

// EnqueueReprocessFiles materializes planned processing in bounded bulk
// inserts. Existing active chapter jobs win through the partial unique index.
func (q *Queue) EnqueueReprocessFiles(ctx context.Context, files []model.ChapterFile, priority int) (int, error) {
	return q.EnqueueReprocessFor(ctx, files, priority, nil)
}

// EnqueueReprocessFor is EnqueueReprocessFiles with who some chapters'
// processing is for (by chapter id); the others go by ctx.
func (q *Queue) EnqueueReprocessFor(ctx context.Context, files []model.ChapterFile, priority int, whose map[int64]model.RequestedBy) (int, error) {
	const batchSize = 250
	created := 0
	now := time.Now().UTC()
	for start := 0; start < len(files); start += batchSize {
		end := min(start+batchSize, len(files))
		jobs := make([]model.DownloadJob, 0, end-start)
		for _, file := range files[start:end] {
			by, ok := whose[file.ChapterID]
			if !ok {
				by = access.ByFrom(ctx)
			}
			jobs = append(jobs, model.DownloadJob{Kind: model.JobKindReprocess, SeriesID: file.SeriesID, ChapterID: file.ChapterID,
				ReleaseID: file.ReleaseID, Status: model.JobQueued, IsUpgrade: true, Priority: priority, NotBefore: now, CreatedAt: now, UpdatedAt: now, By: by})
		}
		var added int64
		err := q.orderTx(ctx, func(ctx context.Context, tx bun.Tx) error {
			values, err := insertionRanks(ctx, tx, priority, len(jobs))
			if err != nil {
				return err
			}
			for i := range jobs {
				jobs[i].Rank = values[i]
			}
			res, err := tx.NewInsert().Model(&jobs).On("CONFLICT DO NOTHING").Exec(ctx)
			if err != nil {
				return err
			}
			added, _ = res.RowsAffected()
			return bumpOrder(ctx, tx)
		})
		if err != nil {
			return created, err
		}
		created += int(added)
	}
	if created > 0 {
		q.bus.Changed("queue", "sync", 0)
		q.signal()
	}
	return created, nil
}

// JustDownloadedFor is who the downloads of a series that finished since
// were for, by chapter id: the processing that follows is for them too.
func (q *Queue) JustDownloadedFor(ctx context.Context, seriesID int64, since time.Time) (map[int64]model.RequestedBy, error) {
	var jobs []model.DownloadJob
	err := q.db.NewSelect().Model(&jobs).Column("chapter_id", "requested_by", "requested_via").
		Where("series_id = ? AND kind = ? AND status = ? AND updated_at >= ?", seriesID, model.JobKindDownload, model.JobCompleted, since.UTC()).
		OrderExpr("id").Scan(ctx)
	out := map[int64]model.RequestedBy{}
	for _, j := range jobs {
		out[j.ChapterID] = j.By
	}
	return out, err
}

type JobView struct {
	model.DownloadJob
	// Requester is who asked for it, as the viewer may see it (set by the API).
	Requester   *access.JobRequester `json:"requestedBy,omitempty" bun:"-"`
	SeriesTitle string               `json:"seriesTitle"`
	Chapter     string               `json:"chapter"`
	NumberSort  float64              `json:"numberSort"`
	SourceName  string               `json:"sourceName"`
	Scanlator   string               `json:"scanlator"`
	// Place is where a waiting entry stands in the queue of its kind (0 = not waiting).
	Place int64 `json:"place"`
	// Profile is the profile it runs with.
	Profile string `json:"profile"`
	// Live is the progress of a running job (not stored).
	Live *LiveProgress `json:"live,omitempty" bun:"-"`
	// Worker is the machine doing it, when it isn't this one.
	Worker string `json:"worker,omitempty" bun:"-"`
}

// ListFilter selects queue entries.
type ListFilter struct {
	// Statuses limits to these statuses (empty = active ones, plus failed
	// ones and recently completed ones when IncludeDone).
	Statuses []string `json:"statuses,omitempty"`
	Kind     string   `json:"kind,omitempty" enum:",download,reprocess"`
	SeriesID int64    `json:"seriesId,omitempty"`
	// Source limits to entries whose release comes from this catalog
	// ("moduleId:sourceId").
	Source string `json:"source,omitempty"`
	// Query matches the series' names and chapter numbers, and holds typed
	// filters like status=failed chapter>24 (see queueFields).
	Query string `json:"q,omitempty"`
	// RequestedBy limits to what a user (by id) asked for, or to "auto",
	// "apikey", "admin" or "unknown".
	RequestedBy string `json:"requestedBy,omitempty"`
	IncludeDone bool   `json:"includeDone,omitempty"`
	// IDs limits to these jobs.
	IDs []int64 `json:"ids,omitempty"`
	// Sort is the order of a page: names of queueSorts, "-" for descending.
	Sort string `json:"-"`
	// Scoped limits to the series in Visible (people who see only part of
	// the library).
	Scoped  bool    `json:"-"`
	Visible []int64 `json:"-"`
}

func (q *Queue) base(ctx context.Context, d bun.IDB, f ListFilter, withStatus bool) (*bun.SelectQuery, error) {
	sel := d.NewSelect().TableExpr("download_jobs AS j").
		Join("JOIN series AS s ON s.id = j.series_id").
		Join("JOIN chapters AS c ON c.id = j.chapter_id").
		Join("LEFT JOIN chapter_releases AS r ON r.id = j.release_id").
		Join("LEFT JOIN series_sources AS ss ON ss.id = r.series_source_id").
		Join(placeJoin)
	rules, words := queueFields.Parse(f.Query)
	sel = queueFields.Where(sel, rules)
	switch f.Kind {
	case "":
	case model.JobKindReprocess: // the processing queue, with its comparisons
		sel = sel.Where("j.kind <> ?", model.JobKindDownload)
	default:
		sel = sel.Where("j.kind = ?", f.Kind)
	}
	if f.SeriesID > 0 {
		sel = sel.Where("j.series_id = ?", f.SeriesID)
	}
	if f.Source != "" {
		m, src, _ := strings.Cut(f.Source, ":")
		sel = sel.Where("ss.module_id = ? AND ss.source_id = ?", m, src)
	}
	if len(f.IDs) > 0 {
		sel = sel.Where("j.id IN (?)", bun.List(f.IDs))
	}
	if f.Scoped {
		if len(f.Visible) == 0 {
			sel = sel.Where("1 = 0")
		} else {
			sel = sel.Where("j.series_id IN (?)", bun.List(f.Visible))
		}
	}
	sel = activity.WhereRequester(sel, "j", f.RequestedBy)
	sel, err := activity.Search(ctx, d, sel, words, "s", "c")
	if err != nil {
		return nil, err
	}
	switch {
	case withStatus && len(f.Statuses) > 0:
		sel = sel.Where("j.status IN (?)", bun.List(f.Statuses))
	case f.IncludeDone:
		// a failed job stays until it is retried or removed, however old: the
		// status counts come from here and must match the failed rows listed
		sel = sel.Where("(j.status IN (?) OR j.updated_at > ?)", bun.List(append(ActiveStatuses(), model.JobFailed)), time.Now().UTC().Add(-24*time.Hour))
	default:
		sel = sel.Where("j.status IN (?)", bun.List(activeStatuses))
	}
	return sel, nil
}

// QueueSource is a catalog with entries in the queue.
type QueueSource struct {
	Value string `json:"value" bun:"value" doc:"moduleId:sourceId, for the source filter"`
	Name  string `json:"name" bun:"name"`
}

// Sources lists the catalogs of the entries matching f, by name.
func (q *Queue) Sources(ctx context.Context, f ListFilter) ([]QueueSource, error) {
	sel, err := q.base(ctx, q.db, f, true)
	if err != nil {
		return nil, err
	}
	var rows []struct {
		ModuleID int64  `bun:"module_id"`
		SourceID string `bun:"source_id"`
		Name     string `bun:"name"`
	}
	if err := sel.Where("ss.id IS NOT NULL").ColumnExpr("ss.module_id, ss.source_id, MIN(ss.source_name) AS name").
		GroupExpr("ss.module_id, ss.source_id").OrderExpr("MIN(ss.source_name)").Scan(ctx, &rows); err != nil {
		return nil, err
	}
	out := make([]QueueSource, len(rows))
	for i, r := range rows {
		out[i] = QueueSource{Value: strconv.FormatInt(r.ModuleID, 10) + ":" + r.SourceID, Name: r.Name}
	}
	return out, nil
}

// Requesters lists who asked for the entries matching f.
func (q *Queue) Requesters(ctx context.Context, f ListFilter) ([]model.RequestedBy, error) {
	sel, err := q.base(ctx, q.db, f, true)
	if err != nil {
		return nil, err
	}
	var out []model.RequestedBy
	err = sel.ColumnExpr("DISTINCT j.requested_by, j.requested_via").Scan(ctx, &out)
	return out, err
}

// QueuePage is one page of the queue.
type QueuePage struct {
	Revision int64     `json:"revision" doc:"Rank revision; send on later pages to detect intervening rank changes"`
	Items    []JobView `json:"items"`
	Total    int       `json:"total"`
	All      int       `json:"all" doc:"Entries without the search text and seriesId"`
	Page     int       `json:"page"`
	PageSize int       `json:"pageSize"`
	// Counts are per status for the filter without its status part.
	Counts map[string]int `json:"counts"`
	// SeriesTotals are the matching entries per series (keyed by series id)
	// for the series on this page, so a group cut by the page can say so.
	SeriesTotals map[string]int `json:"seriesTotals"`
}

// ListPage returns a page of the queue: running jobs first, then by durable rank.
func (q *Queue) ListPage(ctx context.Context, f ListFilter, page, pageSize int) (*QueuePage, error) {
	return q.ListPageAt(ctx, f, page, pageSize, nil)
}

var ErrQueueOrderChanged = errors.New("queue order changed; restart pagination")

// ListPageAt optionally rejects a page from a different rank revision. Each
// page's rows, total and counts come from one database snapshot.
func (q *Queue) ListPageAt(ctx context.Context, f ListFilter, page, pageSize int, revision *int64) (*QueuePage, error) {
	var out *QueuePage
	var opts *sql.TxOptions
	if q.db.Kind == db.Postgres {
		opts = &sql.TxOptions{Isolation: sql.LevelRepeatableRead, ReadOnly: true}
	}
	err := q.db.RunInTx(ctx, opts, func(ctx context.Context, tx bun.Tx) error {
		page, pageSize = max(page, 1), min(max(pageSize, 1), 500)
		out = &QueuePage{Items: []JobView{}, Page: page, PageSize: pageSize, Counts: map[string]int{}, SeriesTotals: map[string]int{}}
		if err := tx.NewSelect().Table("download_queue_order").Column("revision").Where("id = 1").Scan(ctx, &out.Revision); err != nil {
			return err
		}
		if revision != nil && *revision != out.Revision {
			return ErrQueueOrderChanged
		}
		matching, err := q.base(ctx, tx, f, true)
		if err != nil {
			return err
		}
		anyStatus, err := q.base(ctx, tx, f, false)
		if err != nil {
			return err
		}
		total, err := matching.Clone().Count(ctx)
		if err != nil {
			return err
		}
		out.Total = int(total)
		if f.Query != "" || f.SeriesID > 0 {
			all := f
			all.Query, all.SeriesID = "", 0
			sel, err := q.base(ctx, tx, all, true)
			if err != nil {
				return err
			}
			n, err := sel.Count(ctx)
			if err != nil {
				return err
			}
			out.All = int(n)
		} else {
			out.All = out.Total
		}
		err = f.order(matching.Clone().
			ColumnExpr("j.*").
			ColumnExpr("s.title AS series_title, c.number_key AS chapter, c.number_sort AS number_sort").
			ColumnExpr("COALESCE(ss.source_name, '') AS source_name, COALESCE(r.scanlator, '') AS scanlator").
			ColumnExpr("COALESCE(p.place, 0) AS place, "+profileExpr+" AS profile")).
			Limit(int64(pageSize)).Offset(int64((page-1)*pageSize)).Scan(ctx, &out.Items)
		if err != nil {
			return err
		}
		var counts []struct {
			Status string `bun:"status"`
			N      int    `bun:"n"`
		}
		if err := anyStatus.ColumnExpr("j.status AS status, COUNT(*) AS n").GroupExpr("j.status").Scan(ctx, &counts); err != nil {
			return err
		}
		for _, c := range counts {
			out.Counts[c.Status] = c.N
		}
		seen := map[int64]bool{}
		var series []int64
		for _, it := range out.Items {
			if !seen[it.SeriesID] {
				seen[it.SeriesID] = true
				series = append(series, it.SeriesID)
			}
		}
		if len(series) == 0 {
			return nil
		}
		var totals []struct {
			SeriesID int64 `bun:"series_id"`
			N        int   `bun:"n"`
		}
		if err := matching.Clone().Where("j.series_id IN (?)", bun.List(series)).ColumnExpr("j.series_id AS series_id, COUNT(*) AS n").GroupExpr("j.series_id").Scan(ctx, &totals); err != nil {
			return err
		}
		for _, t := range totals {
			out.SeriesTotals[strconv.FormatInt(t.SeriesID, 10)] = t.N
		}
		return nil
	})
	return out, err
}

// List returns active jobs (plus failed and recently completed ones when includeDone).
func (q *Queue) List(ctx context.Context, includeDone bool) ([]JobView, error) {
	p, err := q.ListPage(ctx, ListFilter{IncludeDone: includeDone}, 1, 500)
	if err != nil {
		return nil, err
	}
	return p.Items, nil
}

// IDs returns the ids of the jobs matching f.
func (q *Queue) IDs(ctx context.Context, f ListFilter) ([]int64, error) {
	sel, err := q.base(ctx, q.db, f, true)
	if err != nil {
		return nil, err
	}
	var ids []int64
	err = sel.ColumnExpr("j.id").OrderExpr("j.id").Scan(ctx, &ids)
	return ids, err
}

// ActiveChapters returns chapter ids with active jobs for a series.
func (q *Queue) ActiveChapters(ctx context.Context, seriesID int64) (map[int64]bool, error) {
	var ids []int64
	err := q.db.NewSelect().Model((*model.DownloadJob)(nil)).Column("chapter_id").
		Where("series_id = ? AND kind <> ?", seriesID, model.JobKindCompare).Where("status IN (?)", bun.List(activeStatuses)).Scan(ctx, &ids)
	out := map[int64]bool{}
	for _, id := range ids {
		out[id] = true
	}
	return out, err
}

// Remove cancels a queued/failed job (running jobs are cancelled by the manager).
func (q *Queue) Remove(ctx context.Context, id int64, blocklist bool) error {
	var job model.DownloadJob
	if err := q.db.NewSelect().Model(&job).Where("id = ?", id).Scan(ctx); err != nil {
		return err
	}
	err := q.db.RunInTx(ctx, nil, func(ctx context.Context, tx bun.Tx) error {
		if blocklist && job.ReleaseID != nil {
			if err := BlocklistRelease(ctx, tx, *job.ReleaseID, "removed from queue by user"); err != nil {
				return err
			}
		}
		if _, err := tx.NewDelete().Model((*model.DownloadJob)(nil)).Where("id = ?", id).Exec(ctx); err != nil {
			return err
		}
		if job.Kind == model.JobKindCompare {
			return nil // it never changed its chapter
		}
		return resetChapterState(ctx, tx, job.ChapterID)
	})
	if err == nil && q.Removed != nil {
		q.Removed(job)
	}
	return err
}

// ErrChapterActive is returned when a failed job can't be retried because
// its chapter already has a job queued or running.
var ErrChapterActive = errors.New("this chapter already has a download in the queue")

// Retry requeues a failed job.
func (q *Queue) Retry(ctx context.Context, id int64) error {
	_, skipped, err := q.RetryFailed(ctx, []int64{id})
	if err == nil && skipped > 0 {
		err = ErrChapterActive
	}
	return err
}

// RetryFailed requeues the failed jobs among ids. A chapter holds one active
// job at a time, so a failed job whose chapter is already queued or running,
// or a second failed job for a chapter retried in the same call, stays failed
// and is counted as skipped. When several share a chapter the newest wins.
func (q *Queue) RetryFailed(ctx context.Context, ids []int64) (retried, skipped int, err error) {
	if len(ids) == 0 {
		return 0, 0, nil
	}
	var failed []model.DownloadJob
	if err := q.db.NewSelect().Model(&failed).Column("id", "chapter_id", "kind").
		Where("id IN (?) AND status = ?", bun.List(ids), model.JobFailed).OrderExpr("id DESC").Scan(ctx); err != nil {
		return 0, 0, err
	}
	if len(failed) == 0 {
		return 0, 0, nil
	}
	chapters := make([]int64, 0, len(failed))
	for _, j := range failed {
		chapters = append(chapters, j.ChapterID)
	}
	var activeChapters []int64
	if err := q.db.NewSelect().Model((*model.DownloadJob)(nil)).Column("chapter_id").
		Where("chapter_id IN (?) AND status IN (?) AND kind <> ?", bun.List(chapters), bun.List(activeStatuses), model.JobKindCompare).Scan(ctx, &activeChapters); err != nil {
		return 0, 0, err
	}
	active := map[int64]bool{}
	for _, c := range activeChapters {
		active[c] = true
	}
	defer func() {
		if retried > 0 {
			q.signal()
			q.bus.Changed("queue", "sync", 0)
		}
	}()
	now := time.Now().UTC()
	for _, j := range failed {
		holds := j.Kind != model.JobKindCompare
		if holds && active[j.ChapterID] {
			skipped++
			continue
		}
		res, err := q.db.NewUpdate().Model((*model.DownloadJob)(nil)).
			Set("status = ?", model.JobQueued).Set("error = ''").Set("attempt = 0").Set("not_before = ?", now).Set("updated_at = ?", now).
			Where("id = ? AND status = ?", j.ID, model.JobFailed).Exec(ctx)
		if err != nil {
			if isUniqueViolation(err) {
				// a job for this chapter was queued since the check above
				active[j.ChapterID] = true
				skipped++
				continue
			}
			return retried, skipped, err
		}
		if n, _ := res.RowsAffected(); n == 1 {
			active[j.ChapterID] = active[j.ChapterID] || holds
			retried++
		}
	}
	return retried, skipped, nil
}

// ClearFinished removes completed/failed jobs older than d.
func (q *Queue) ClearFinished(ctx context.Context, d time.Duration) error {
	_, err := q.db.NewDelete().Model((*model.DownloadJob)(nil)).
		Where("status IN (?)", bun.List([]string{model.JobCompleted, model.JobFailed})).
		Where("updated_at < ?", time.Now().UTC().Add(-d)).Exec(ctx)
	return err
}

// resetChapterState sets a chapter back to imported/missing depending on its file.
func resetChapterState(ctx context.Context, db bun.IDB, chapterID int64) error {
	var ch model.Chapter
	if err := db.NewSelect().Model(&ch).Where("id = ?", chapterID).Scan(ctx); err != nil {
		return err
	}
	state := model.ChapterMissing
	switch {
	case ch.FileID != nil:
		state = model.ChapterImported
	case ch.CleanedAt != nil:
		state = model.ChapterCleaned
	}
	_, err := db.NewUpdate().Model((*model.Chapter)(nil)).Set("state = ?", state).Set("updated_at = ?", time.Now().UTC()).
		Where("id = ?", chapterID).Exec(ctx)
	return err
}

// BlocklistRelease adds a release to the blocklist and records history.
func BlocklistRelease(ctx context.Context, db bun.IDB, releaseID int64, reason string) error {
	var r model.ChapterRelease
	if err := db.NewSelect().Model(&r).Where("id = ?", releaseID).Scan(ctx); err != nil {
		return err
	}
	b := &model.Blocklist{SeriesID: r.SeriesID, ChapterID: r.ChapterID, SeriesSourceID: r.SeriesSourceID, ChapterURL: r.ChapterURL,
		Scanlator: r.Scanlator, Reason: reason, CreatedAt: time.Now().UTC()}
	if _, err := db.NewInsert().Model(b).On("CONFLICT (series_source_id, chapter_url) DO NOTHING").Exec(ctx); err != nil {
		return err
	}
	return history.Record(ctx, db, r.SeriesID, r.ChapterID, model.HistoryBlocklist, r.Name, map[string]string{"reason": reason, "scanlator": r.Scanlator})
}

func isUniqueViolation(err error) bool {
	msg := strings.ToLower(err.Error())
	return strings.Contains(msg, "unique") || strings.Contains(msg, "duplicate key")
}

// Raise lifts a chapter's queued job to priority when that is higher, so a
// chapter someone just opened passes work queued in the background. It does
// nothing once the job started.
func (q *Queue) Raise(ctx context.Context, chapterID int64, priority int) error {
	if priority <= 0 {
		return nil
	}
	changed := false
	err := q.orderTx(ctx, func(ctx context.Context, tx bun.Tx) error {
		var job model.DownloadJob
		err := tx.NewSelect().Model(&job).Where("chapter_id = ? AND status = ? AND priority < ? AND kind <> ?", chapterID, model.JobQueued, priority, model.JobKindCompare).Scan(ctx)
		if errors.Is(err, sql.ErrNoRows) {
			return nil
		}
		if err != nil {
			return err
		}
		values, err := insertionRanks(ctx, tx, priority, 1)
		if err != nil {
			return err
		}
		res, err := tx.NewUpdate().Model((*model.DownloadJob)(nil)).Set("priority = ?", priority).Set("rank = ?", values[0]).Set("updated_at = ?", time.Now().UTC()).Where("id = ? AND status = ?", job.ID, model.JobQueued).Exec(ctx)
		if err != nil {
			return err
		}
		n, _ := res.RowsAffected()
		changed = n > 0
		return bumpOrder(ctx, tx)
	})
	if err == nil && changed {
		q.signal()
		q.bus.Changed("queue", "sync", 0)
		q.bus.Changed("chapter", "updated", chapterID)
	}
	return err
}

// ErrPreview refuses downloads for a preview: its chapters only stream.
var ErrPreview = errors.New("this title is a preview: add it to the library to download chapters")

// IsPreview reports whether a series is a preview (see series.Preview).
func IsPreview(ctx context.Context, d bun.IDB, seriesID int64) (bool, error) {
	return d.NewSelect().Model((*model.Series)(nil)).Where("id = ? AND preview = ?", seriesID, true).Exists(ctx)
}
