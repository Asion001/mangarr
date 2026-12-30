package api

import (
	"context"
	"net/http"
	"time"

	"github.com/danielgtaylor/huma/v2"
	"github.com/uptrace/bun"

	"github.com/Asion001/mangarr/internal/activity"
	"github.com/Asion001/mangarr/internal/listquery"
	"github.com/Asion001/mangarr/internal/model"
)

// WantedFind is a search in the wanted chapters.
type WantedFind struct {
	SeriesID int64  `query:"seriesId" minimum:"0"`
	Query    string `query:"q" maxLength:"2000" doc:"Words from the series' names, chapter numbers, and filters like releases=0 chapter>24"`
}

// WantedTitle is a title with wanted chapters.
type WantedTitle struct {
	SeriesID    int64      `json:"seriesId" bun:"series_id"`
	Title       string     `json:"title" bun:"title"`
	Count       int        `json:"count" bun:"count"`
	NoSource    int        `json:"noSource" bun:"no_source" doc:"Chapters no source has"`
	ReleaseDate *time.Time `json:"releaseDate,omitempty" bun:"release_date" doc:"When the newest came out"`
}

// WantedKey is a wanted chapter and its title.
type WantedKey struct {
	ID       int64 `json:"id" bun:"id"`
	SeriesID int64 `json:"seriesId" bun:"series_id"`
}

const wantedReleases = "(SELECT COUNT(*) FROM chapter_releases r WHERE r.chapter_id = c.id AND NOT r.removed)"

var wantedFields = listquery.Fields{
	"state":    {Kind: listquery.Choice, Expr: "c.state"},
	"released": {Kind: listquery.Days, Expr: "c.release_date"},
	"releases": {Kind: listquery.Number, Expr: wantedReleases},
	"title":    {Kind: listquery.Text, Expr: "s.title"},
	"chapter":  {Kind: listquery.Number, Expr: "c.number_sort"},
	"name":     {Kind: listquery.Text, Expr: "c.title"},
	"language": {Kind: listquery.Choice, Expr: "s.language"},
	"library":  {Kind: listquery.Choice, Expr: "lib.name"},
	"seen":     {Kind: listquery.Days, Expr: "c.first_seen_at"},
	"cleaned":  {Kind: listquery.Choice, Expr: yesNo("c.cleaned_at IS NOT NULL")},
}

var wantedSorts = listquery.Sorts{
	"title":    {Expr: "s.title", Text: true},
	"chapter":  {Expr: "c.number_sort"},
	"state":    {Expr: "c.state"},
	"released": {Expr: "c.release_date"},
	"releases": {Expr: wantedReleases},
	"name":     {Expr: "c.title", Text: true},
	"volume":   {Expr: "c.volume", Text: true},
	"seen":     {Expr: "c.first_seen_at"},
	"changed":  {Expr: "c.updated_at"},
	"cleaned":  {Expr: "c.cleaned_at"},
	"language": {Expr: "s.language", Text: true},
	"library":  {Expr: "lib.name", Text: true},
}

// wantedMatch selects the monitored chapters without a file that f finds.
func (s *Server) wantedMatch(ctx context.Context, f WantedFind) (*bun.SelectQuery, error) {
	q := s.app.DB.NewSelect().TableExpr("chapters AS c").
		Join("JOIN series AS s ON s.id = c.series_id").
		Join("LEFT JOIN root_folders AS lib ON lib.id = s.root_folder_id").
		Where("s.monitored = ? AND c.monitored = ? AND c.file_id IS NULL AND c.state <> ?", true, true, model.ChapterCleaned)
	if f.SeriesID > 0 {
		q = q.Where("c.series_id = ?", f.SeriesID)
	}
	rules, words := wantedFields.Parse(f.Query)
	return activity.Search(ctx, s.app.DB, wantedFields.Where(q, rules), words, "s", "c")
}

func (s *Server) registerWanted(tags []string) {
	huma.Register(s.api, huma.Operation{OperationID: "wanted-missing", Method: http.MethodGet, Path: "/api/v1/wanted/missing", Tags: tags,
		Summary: "Monitored chapters of monitored series without a file"},
		func(ctx context.Context, in *struct {
			WantedFind
			Sort     string `query:"sort" maxLength:"200" doc:"Columns to order by, separated by commas, - for descending"`
			Page     int    `query:"page" default:"1"`
			PageSize int    `query:"pageSize" default:"50"`
		}) (*struct{ Body WantedPage }, error) {
			if in.Page < 1 {
				in.Page = 1
			}
			if in.PageSize <= 0 || in.PageSize > 500 {
				in.PageSize = 50
			}
			out := WantedPage{Items: []WantedItem{}, Page: in.Page, PageSize: in.PageSize}
			q, err := s.wantedMatch(ctx, in.WantedFind)
			if err != nil {
				return nil, toHTTPError(err)
			}
			total, err := q.Clone().Count(ctx)
			if err != nil {
				return nil, toHTTPError(err)
			}
			out.Total, out.All = int(total), int(total)
			if in.Query != "" || in.SeriesID > 0 {
				every, err := s.wantedMatch(ctx, WantedFind{})
				if err != nil {
					return nil, toHTTPError(err)
				}
				all, err := every.Count(ctx)
				if err != nil {
					return nil, toHTTPError(err)
				}
				out.All = int(all)
			}
			err = wantedSorts.Order(q, in.Sort).ColumnExpr("c.*, s.title AS series_title, "+wantedReleases+" AS releases").
				OrderExpr("c.release_date DESC NULLS LAST, c.id DESC").
				Limit(int64(in.PageSize)).Offset(int64((in.Page-1)*in.PageSize)).Scan(ctx, &out.Items)
			return &struct{ Body WantedPage }{out}, toHTTPError(err)
		})
	huma.Register(s.api, huma.Operation{OperationID: "wanted-titles", Method: http.MethodGet, Path: "/api/v1/wanted/titles", Tags: tags,
		Summary: "The titles with wanted chapters a search finds, the newest chapter first"},
		func(ctx context.Context, in *WantedFind) (*struct{ Body []WantedTitle }, error) {
			out := []WantedTitle{}
			q, err := s.wantedMatch(ctx, *in)
			if err == nil {
				err = q.ColumnExpr("c.series_id, s.title, COUNT(*) AS count, MAX(c.release_date) AS release_date").
					ColumnExpr("SUM(CASE WHEN "+wantedReleases+" = 0 THEN 1 ELSE 0 END) AS no_source").
					GroupExpr("c.series_id, s.title").OrderExpr("MAX(c.release_date) DESC NULLS LAST, s.title").Scan(ctx, &out)
			}
			return &struct{ Body []WantedTitle }{out}, toHTTPError(err)
		})
	huma.Register(s.api, huma.Operation{OperationID: "wanted-keys", Method: http.MethodGet, Path: "/api/v1/wanted/keys", Tags: tags,
		Summary: "The ids of every wanted chapter a search finds, to select all of them"},
		func(ctx context.Context, in *WantedFind) (*struct{ Body []WantedKey }, error) {
			out := []WantedKey{}
			q, err := s.wantedMatch(ctx, *in)
			if err == nil {
				err = q.ColumnExpr("c.id, c.series_id").OrderExpr("c.id").Scan(ctx, &out)
			}
			return &struct{ Body []WantedKey }{out}, toHTTPError(err)
		})
}
