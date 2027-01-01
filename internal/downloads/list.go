package downloads

import (
	"context"
	"strings"

	"github.com/uptrace/bun"

	"github.com/Asion001/mangarr/internal/activity"
	"github.com/Asion001/mangarr/internal/listquery"
)

// queueFields are what the queue can be filtered by in its search text.
var queueFields = listquery.Fields{
	"status":    {Kind: listquery.Choice, Expr: "j.status"},
	"title":     {Kind: listquery.Text, Expr: "s.title"},
	"chapter":   {Kind: listquery.Number, Expr: "c.number_sort"},
	"place":     {Kind: listquery.Number, Expr: "p.place"},
	"by":        {Match: func(v string) (string, []any) { return activity.RequesterSQL("j", v) }},
	"source":    {Match: activity.SourceSQL("ss")},
	"scanlator": {Kind: listquery.Text, Expr: "r.scanlator"},
	"kind":      {Kind: listquery.Choice, Expr: "CASE WHEN j.kind = 'compare' THEN 'compare' WHEN j.is_upgrade THEN 'upgrade' ELSE 'new' END"},
	"priority":  {Kind: listquery.Choice, Expr: "CASE WHEN j.high_priority THEN 'high' ELSE 'normal' END"},
	"profile":   {Kind: listquery.Text, Expr: profileExpr},
	"added":     {Kind: listquery.Days, Expr: "j.created_at"},
	"tries":     {Kind: listquery.Number, Expr: triesExpr},
	"pages":     {Kind: listquery.Number, Expr: "j.pages_total"},
	"error":     {Kind: listquery.Text, Expr: "j.error"},
}

const (
	// a run's own profile, or the title's
	profileExpr = "COALESCE(NULLIF(j.profile_name, ''), (SELECT pr.name FROM profiles AS pr WHERE pr.id = s.profile_id), '')"
	triesExpr   = "CASE WHEN j.status IN ('queued', 'paused') THEN j.attempt ELSE j.attempt + 1 END"
	// what the queue does first: running jobs, then the waiting, failed and finished ones
	statusRank = "CASE j.status WHEN 'importing' THEN 0 WHEN 'processing' THEN 1 WHEN 'downloading' THEN 2 WHEN 'queued' THEN 3 WHEN 'paused' THEN 3 WHEN 'failed' THEN 4 ELSE 5 END"
	// where a title goes: failed first, then running, then waiting
	sectionRank = "CASE WHEN j.status = 'failed' THEN 0 WHEN j.status IN ('importing', 'processing', 'downloading') THEN 1 ELSE 2 END"
	// lane is the queue an entry waits in: downloads, or processing
	lane = "CASE WHEN kind = 'download' THEN 0 ELSE 1 END"
	// firstFirst puts high priority entries before the others, chapters being
	// read before the rest of them
	firstFirst = "CASE WHEN reading THEN 0 WHEN high_priority THEN 1 ELSE 2 END"
	// placeJoin numbers the waiting jobs of each kind in the order they run
	placeJoin = "LEFT JOIN (SELECT id, ROW_NUMBER() OVER (PARTITION BY " + lane + " ORDER BY " + firstFirst + ", rank, id) AS place FROM download_jobs WHERE status IN ('queued', 'paused')) AS p ON p.id = j.id"
)

// queueSorts are the orders of the queue's rows, by column or grouping.
var queueSorts = listquery.Sorts{
	"chapter":   {Expr: "c.number_sort"},
	"place":     {Expr: "p.place"},
	"status":    {Expr: sectionRank},
	"by":        {Expr: activity.RequesterOrder("j"), Text: true},
	"source":    {Expr: "ss.source_name", Text: true},
	"scanlator": {Expr: "r.scanlator", Text: true},
	"kind":      {Expr: "CASE WHEN j.kind = 'compare' THEN 2 WHEN j.is_upgrade THEN 1 ELSE 0 END"},
	"priority":  {Expr: "CASE WHEN j.reading THEN 0 WHEN j.high_priority THEN 1 ELSE 2 END"},
	"profile":   {Expr: profileExpr, Text: true},
	"added":     {Expr: "j.created_at"},
	"started":   {Expr: "j.started_at"},
	"changed":   {Expr: "j.updated_at"},
	"next":      {Expr: "CASE WHEN j.status = 'queued' AND j.attempt > 0 THEN j.not_before END"},
	"pages":     {Expr: "NULLIF(j.pages_total, 0)"},
	"tries":     {Expr: triesExpr},
	"error":     {Expr: "j.error", Text: true},
	// titles in the order the queue gets to them
	"title": {Expr: "MIN(" + sectionRank + ") OVER (PARTITION BY j.series_id) * 4503599627370496.0 + MIN(j.rank) OVER (PARTITION BY j.series_id)"},
}

// Rules reads the filters typed in f's search text.
func (f ListFilter) Rules() []listquery.Rule {
	rules, _ := queueFields.Parse(f.Query)
	return rules
}

// QueueKey is an entry of the queue and the title it belongs to.
type QueueKey struct {
	ID       int64 `json:"id" bun:"id"`
	SeriesID int64 `json:"seriesId" bun:"series_id"`
}

// Keys returns the entries matching f, for selecting all of them.
func (q *Queue) Keys(ctx context.Context, f ListFilter) ([]QueueKey, error) {
	sel, err := q.base(ctx, q.db, f, true)
	if err != nil {
		return nil, err
	}
	out := []QueueKey{}
	err = sel.ColumnExpr("j.id, j.series_id").OrderExpr("j.id").Scan(ctx, &out)
	return out, err
}

// QueueTitle is a title with entries in the queue.
type QueueTitle struct {
	SeriesID int64  `json:"seriesId" bun:"series_id"`
	Title    string `json:"title" bun:"title"`
	Count    int    `json:"count" bun:"n"`
	Failed   int    `json:"failed" bun:"failed"`
	Running  int    `json:"running" bun:"running"`
	Paused   int    `json:"paused" bun:"paused"`
	Waiting  int    `json:"waiting" bun:"waiting" doc:"Queued and paused entries"`
	High     int    `json:"high" bun:"high" doc:"Entries with high priority"`
	// Place is where its first waiting chapter stands in the queue (0 = none waits).
	Place int64 `json:"place" bun:"place"`
	// Now are the chapters being worked on.
	Now []QueueNow `json:"now" bun:"-"`
}

type QueueNow struct {
	SeriesID int64  `json:"-" bun:"series_id"`
	Chapter  string `json:"chapter" bun:"chapter"`
	Status   string `json:"status" bun:"status"`
}

// Titles lists the titles of the entries matching f: failed ones first, then
// running, then waiting, each in queue order.
func (q *Queue) Titles(ctx context.Context, f ListFilter) ([]QueueTitle, error) {
	sel, err := q.base(ctx, q.db, f, true)
	if err != nil {
		return nil, err
	}
	out := []QueueTitle{}
	sum := func(statuses string) string {
		return "SUM(CASE WHEN j.status IN (" + statuses + ") THEN 1 ELSE 0 END)"
	}
	err = sel.Clone().ColumnExpr("j.series_id, MIN(s.title) AS title, COUNT(*) AS n").
		ColumnExpr(sum("'failed'")+" AS failed").
		ColumnExpr(sum("'importing', 'processing', 'downloading'")+" AS running").
		ColumnExpr(sum("'paused'")+" AS paused").
		ColumnExpr(sum("'queued', 'paused'")+" AS waiting").
		ColumnExpr("SUM(CASE WHEN j.high_priority THEN 1 ELSE 0 END) AS high").
		ColumnExpr("COALESCE(MIN(p.place), 0) AS place").
		GroupExpr("j.series_id").
		OrderExpr("MIN("+sectionRank+"), MIN(CASE WHEN p.place IS NULL THEN 1 ELSE 0 END), MIN(p.place), MIN(j.rank), j.series_id").
		Scan(ctx, &out)
	if err != nil {
		return nil, err
	}
	var now []QueueNow
	if err := sel.Where("j.status IN ('importing', 'processing', 'downloading')").
		ColumnExpr("j.series_id, c.number_key AS chapter, j.status").OrderExpr("c.number_sort").Scan(ctx, &now); err != nil {
		return nil, err
	}
	at := make(map[int64]int, len(out))
	for i := range out {
		at[out[i].SeriesID] = i
		out[i].Now = []QueueNow{}
	}
	for _, n := range now {
		if i, ok := at[n.SeriesID]; ok {
			out[i].Now = append(out[i].Now, n)
		}
	}
	return out, nil
}

// Nudge moves the waiting jobs among ids one place up or down, past the
// nearest waiting job of their kind that isn't one of them.
func (q *Queue) Nudge(ctx context.Context, ids []int64, up bool) (int, error) {
	if len(ids) == 0 {
		return 0, nil
	}
	edge, side, order, action := "MIN(rank)", "<", "rank DESC, id DESC", "before"
	if !up {
		edge, side, order, action = "MAX(rank)", ">", "rank, id", "after"
	}
	picked := func(columns string) *bun.SelectQuery {
		return q.db.NewSelect().Table("download_jobs").ColumnExpr(columns).
			Where("id IN (?) AND status IN (?)", bun.List(ids), bun.List(pendingStatuses))
	}
	var anchor []int64
	err := q.db.NewSelect().Table("download_jobs").Column("id").
		Where("status IN (?)", bun.List(pendingStatuses)).
		Where("id NOT IN (?)", bun.List(ids)).
		Where(lane+" IN (?)", picked(lane)).
		Where(firstFirst+" IN (?)", picked(firstFirst)).
		Where("rank "+side+" (?)", picked(edge)).
		OrderExpr(order).Limit(1).Scan(ctx, &anchor)
	if err != nil || len(anchor) == 0 {
		return 0, err
	}
	return q.Move(ctx, ids, action, anchor[0])
}

// order sorts sel as f asks, ending in the queue's own order.
func (f ListFilter) order(sel *bun.SelectQuery) *bun.SelectQuery {
	sel = queueSorts.Order(sel, f.Sort)
	if strings.Contains(f.Sort, "title") {
		sel = sel.OrderExpr("j.series_id")
	}
	return sel.OrderExpr(statusRank).OrderExpr("CASE WHEN j.reading THEN 0 WHEN j.high_priority THEN 1 ELSE 2 END").OrderExpr("j.rank, j.id")
}
