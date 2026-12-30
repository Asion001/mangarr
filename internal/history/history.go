// Package history records and lists series/chapter events.
package history

import (
	"context"
	"fmt"
	"maps"
	"time"

	"github.com/uptrace/bun"
	"github.com/uptrace/bun/dialect"

	"github.com/Asion001/mangarr/internal/access"
	"github.com/Asion001/mangarr/internal/activity"
	"github.com/Asion001/mangarr/internal/listquery"
	"github.com/Asion001/mangarr/internal/model"
)

// Record inserts a history row (errors are returned but callers usually log
// them). Who it is for comes from ctx (access.ByFrom).
func Record(ctx context.Context, db bun.IDB, seriesID int64, chapterID *int64, event, sourceTitle string, data map[string]string) error {
	if data == nil {
		data = map[string]string{}
	}
	h := &model.History{SeriesID: seriesID, ChapterID: chapterID, EventType: event, SourceTitle: sourceTitle, Data: data, By: access.ByFrom(ctx), CreatedAt: time.Now().UTC()}
	_, err := db.NewInsert().Model(h).Exec(ctx)
	return err
}

// Query selects history rows.
type Query struct {
	SeriesID  int64
	ChapterID int64
	// EventTypes limits to these events, SkipTypes leaves these out.
	EventTypes []string
	SkipTypes  []string
	// Search matches the series' names and chapter numbers, and takes typed
	// filters (see fields).
	Search string
	// RequestedBy is a user's id, "auto", "apikey", "admin" or "unknown".
	RequestedBy string
	Since       time.Time
	Sort        string
	// UTCOffset is how many minutes the viewer's clock is ahead of UTC.
	UTCOffset int
	Page      int
	PageSize  int
}

type HistoryItem struct {
	model.History
	SeriesTitle string               `json:"seriesTitle"`
	Chapter     string               `json:"chapter,omitempty" doc:"The chapter's number, when it is about one that still exists"`
	Requester   *access.JobRequester `json:"requestedBy,omitempty" bun:"-"`
}

type Page struct {
	Items    []HistoryItem `json:"items"`
	Total    int           `json:"total"`
	All      int           `json:"all" doc:"Events without the search"`
	Page     int           `json:"page"`
	PageSize int           `json:"pageSize"`
}

func List(ctx context.Context, db bun.IDB, q Query) (*Page, error) {
	if q.Page < 1 {
		q.Page = 1
	}
	if q.PageSize <= 0 || q.PageSize > 500 {
		q.PageSize = 50
	}
	items := []HistoryItem{}
	sel := db.NewSelect().TableExpr("history AS h").
		Join("LEFT JOIN series AS s ON s.id = h.series_id").
		Join("LEFT JOIN chapters AS c ON c.id = h.chapter_id")
	if q.SeriesID > 0 {
		sel = sel.Where("h.series_id = ?", q.SeriesID)
	}
	if q.ChapterID > 0 {
		sel = sel.Where("h.chapter_id = ?", q.ChapterID)
	}
	if len(q.EventTypes) > 0 {
		sel = sel.Where("h.event_type IN (?)", bun.List(q.EventTypes))
	}
	if len(q.SkipTypes) > 0 {
		sel = sel.Where("h.event_type NOT IN (?)", bun.List(q.SkipTypes))
	}
	if !q.Since.IsZero() {
		sel = sel.Where("h.created_at >= ?", q.Since.UTC())
	}
	sel = activity.WhereRequester(sel, "h", q.RequestedBy)
	all := 0
	if q.Search != "" {
		n, err := sel.Clone().Count(ctx)
		if err != nil {
			return nil, err
		}
		all = int(n)
	}
	rules, words := fields.Parse(q.Search)
	sel, err := activity.Search(ctx, db, fields.Where(sel, rules), words, "s", "c")
	if err != nil {
		return nil, err
	}
	total, err := sel.Clone().Count(ctx)
	if err != nil {
		return nil, err
	}
	if q.Search == "" {
		all = int(total)
	}
	switch q.Sort {
	case "", "newest":
		sel = sel.OrderExpr("h.id DESC")
	case "oldest":
		sel = sel.OrderExpr("h.id ASC")
	case "series":
		sel = sel.OrderExpr("LOWER(s.title) ASC, h.id DESC")
	case "event":
		sel = sel.OrderExpr("h.event_type ASC, h.id DESC")
	default:
		sel = sorts(db, q.UTCOffset).Order(sel, q.Sort).OrderExpr("h.id DESC")
	}
	if err := sel.ColumnExpr("h.*").ColumnExpr("COALESCE(s.title, '') AS series_title, COALESCE(c.number_key, '') AS chapter").
		Limit(int64(q.PageSize)).Offset(int64((q.Page-1)*q.PageSize)).Scan(ctx, &items); err != nil {
		return nil, err
	}
	return &Page{Items: items, Total: int(total), All: all, Page: q.Page, PageSize: q.PageSize}, nil
}

// Requesters lists who asked for what history holds.
func Requesters(ctx context.Context, db bun.IDB) ([]model.RequestedBy, error) {
	var out []model.RequestedBy
	err := db.NewSelect().TableExpr("history").ColumnExpr("DISTINCT requested_by, requested_via").Scan(ctx, &out)
	return out, err
}

// data reads one of an event's details.
func data(name string) string { return "(h.data ->> '" + name + "')" }

// number reads one as a number; older events don't have them all.
func number(name string) string { return "CAST(NULLIF(" + data(name) + ", '') AS DOUBLE PRECISION)" }

const upscaled = "CASE WHEN h.event_type = 'upscaled' OR (h.data ->> 'upscaled') = 'true' THEN 'yes' ELSE 'no' END"

var fields = listquery.Fields{
	"event":     {Kind: listquery.Choice, Expr: "h.event_type"},
	"days":      {Kind: listquery.Days, Expr: "h.created_at"},
	"title":     {Kind: listquery.Text, Expr: "s.title"},
	"series":    {Kind: listquery.Number, Expr: "h.series_id"},
	"chapter":   {Kind: listquery.Number, Expr: "c.number_sort"},
	"by":        {Match: func(v string) (string, []any) { return activity.RequesterSQL("h", v) }},
	"how":       {Kind: listquery.Choice, Expr: "h.requested_via"},
	"source":    {Kind: listquery.Choice, Expr: data("source")},
	"scanlator": {Kind: listquery.Text, Expr: data("scanlator")},
	"size":      {Kind: listquery.Size, Expr: number("size")},
	"pages":     {Kind: listquery.Number, Expr: number("pages")},
	"upscaled":  {Kind: listquery.Choice, Expr: upscaled},
	"release":   {Kind: listquery.Text, Expr: "h.source_title"},
	"error":     {Kind: listquery.Text, Expr: "COALESCE(" + data("error") + ", " + data("reason") + ")"},
}

// day is an event's date on the clock of someone offset minutes ahead of UTC.
func day(db bun.IDB, offset int) string {
	if db.Dialect().Name() == dialect.PG {
		return fmt.Sprintf("CAST((h.created_at AT TIME ZONE 'UTC') + INTERVAL '%d minutes' AS DATE)", offset)
	}
	return fmt.Sprintf("date(h.created_at, '%+d minutes')", offset)
}

func sorts(db bun.IDB, offset int) listquery.Sorts {
	s := maps.Clone(columns)
	s["day"] = listquery.Sort{Expr: day(db, offset)}
	return s
}

var columns = listquery.Sorts{
	"time":         {Expr: "h.created_at"},
	"event":        {Expr: "h.event_type"},
	"title":        {Expr: "s.title", Text: true},
	"chapter":      {Expr: "c.number_sort"},
	"by":           {Expr: activity.RequesterOrder("h"), Text: true},
	"how":          {Expr: "h.requested_via", Text: true},
	"release":      {Expr: "h.source_title", Text: true},
	"source":       {Expr: data("source"), Text: true},
	"scanlator":    {Expr: data("scanlator"), Text: true},
	"size":         {Expr: number("size")},
	"sizeoriginal": {Expr: number("sizeOriginal")},
	"pages":        {Expr: number("pages")},
	"upscaled":     {Expr: upscaled},
	"file":         {Expr: data("path"), Text: true},
	"error":        {Expr: "COALESCE(" + data("error") + ", " + data("reason") + ")", Text: true},
}

// TypedRequesters are the people a search text asks for.
func TypedRequesters(search string) []string {
	rules, _ := fields.Parse(search)
	return listquery.Values(rules, "by")
}

// Sources names the catalogs events mention.
func Sources(ctx context.Context, db bun.IDB) ([]string, error) {
	out := []string{}
	err := db.NewSelect().TableExpr("history AS h").ColumnExpr("DISTINCT "+data("source")+" AS source").Where(data("source")+" <> ''").OrderExpr("source").Limit(500).Scan(ctx, &out)
	return out, err
}
