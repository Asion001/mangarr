// Package history records and lists series/chapter events.
package history

import (
	"context"
	"time"

	"github.com/uptrace/bun"

	"github.com/Asion001/mangarr/internal/access"
	"github.com/Asion001/mangarr/internal/activity"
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
	// Search matches the series' names and chapter numbers.
	Search string
	// RequestedBy is a user's id, "auto", "apikey", "admin" or "unknown".
	RequestedBy string
	Since       time.Time
	Sort        string
	Page        int
	PageSize    int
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
	sel, err := activity.Search(ctx, db, sel, q.Search, "s", "c")
	if err != nil {
		return nil, err
	}
	total, err := sel.Clone().Count(ctx)
	if err != nil {
		return nil, err
	}
	switch q.Sort {
	case "oldest":
		sel = sel.OrderExpr("h.id ASC")
	case "series":
		sel = sel.OrderExpr("LOWER(s.title) ASC, h.id DESC")
	case "event":
		sel = sel.OrderExpr("h.event_type ASC, h.id DESC")
	default:
		sel = sel.OrderExpr("h.id DESC")
	}
	if err := sel.ColumnExpr("h.*").ColumnExpr("COALESCE(s.title, '') AS series_title, COALESCE(c.number_key, '') AS chapter").
		Limit(int64(q.PageSize)).Offset(int64((q.Page-1)*q.PageSize)).Scan(ctx, &items); err != nil {
		return nil, err
	}
	return &Page{Items: items, Total: int(total), Page: q.Page, PageSize: q.PageSize}, nil
}

// Requesters lists who asked for what history holds.
func Requesters(ctx context.Context, db bun.IDB) ([]model.RequestedBy, error) {
	var out []model.RequestedBy
	err := db.NewSelect().TableExpr("history").ColumnExpr("DISTINCT requested_by, requested_via").Scan(ctx, &out)
	return out, err
}
