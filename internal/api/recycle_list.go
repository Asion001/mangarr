package api

import (
	"context"

	"github.com/uptrace/bun"

	"github.com/Asion001/mangarr/internal/listquery"
	"github.com/Asion001/mangarr/internal/model"
)

// RecycleFind is a search in the recycle bin.
type RecycleFind struct {
	IDs     []int64 `query:"ids,explode" maxItems:"500" doc:"Only these files (repeat the parameter)"`
	Series  int64   `query:"series" minimum:"0" doc:"Only this series' files; with byTitle, 0 is files not linked to one"`
	Title   string  `query:"title" maxLength:"1000" doc:"With byTitle: the title as the list groups it (seriesTitle)"`
	ByTitle bool    `query:"byTitle" doc:"Only the files of one title: series and title together"`
	Reason  string  `query:"reason" enum:",upgraded,reprocessed,cleaned,deleted,series_deleted,restored_over,unknown"`
	Q       string  `query:"q" maxLength:"2000" doc:"Words from the title or file name, and filters like why=deleted size>20mb"`
}

// RecycleKey is a recycled file and the title it belongs to.
type RecycleKey struct {
	ID          int64  `json:"id"`
	SeriesID    *int64 `json:"seriesId,omitempty"`
	SeriesTitle string `json:"seriesTitle"`
}

// snapshot reads a value the file had when it was recycled.
func snapshot(name string) string { return "(rf.file_snapshot ->> '" + name + "')" }

func yesNo(condition string) string {
	return "CASE WHEN " + condition + " THEN 'yes' ELSE 'no' END"
}

const recycleChapter = "ch.number_sort"

// recycleFields are what the recycle bin can be filtered by; keep is how
// many days files stay in it.
func recycleFields(keep int) listquery.Fields {
	return listquery.Fields{
		"why":       {Kind: listquery.Choice, Expr: "rf.reason"},
		"title":     {Kind: listquery.Text, Expr: "rf.series_title"},
		"chapter":   {Kind: listquery.Number, Expr: recycleChapter},
		"purged":    {Kind: listquery.Left, Expr: "rf.recycled_at", Keep: keep},
		"recycled":  {Kind: listquery.Days, Expr: "rf.recycled_at"},
		"changed":   {Kind: listquery.Choice, Expr: yesNo("cf.id IS NOT NULL AND cf.page_count <> rf.page_count")},
		"inlibrary": {Kind: listquery.Choice, Expr: yesNo("cf.id IS NOT NULL")},
		"size":      {Kind: listquery.Size, Expr: "rf.size"},
		"pages":     {Kind: listquery.Number, Expr: "rf.page_count"},
		"source":    {Kind: listquery.Choice, Expr: "rf.source_name"},
		"scanlator": {Kind: listquery.Text, Expr: "rf.scanlator"},
		"format":    {Kind: listquery.Choice, Expr: snapshot("format")},
		"upscaled":  {Kind: listquery.Choice, Expr: yesNo("CAST(" + snapshot("upscaled") + " AS TEXT) IN ('true', '1')")},
		"profile":   {Kind: listquery.Text, Expr: "rf.profile_name"},
		"library":   {Kind: listquery.Choice, Expr: "lib.name"},
		"file":      {Kind: listquery.Text, Expr: "rf.original_relative_path"},
	}
}

func snapshotNumber(name string) listquery.Sort {
	return listquery.Sort{Expr: "CAST(" + snapshot(name) + " AS DOUBLE PRECISION)"}
}

// recycleSorts are the orders of the bin's rows, by column or grouping.
var recycleSorts = listquery.Sorts{
	"title":        {Expr: "rf.series_title", Text: true},
	"chapter":      {Expr: recycleChapter},
	"why":          {Expr: "rf.reason", Text: true},
	"pages":        {Expr: "rf.page_count"},
	"size":         {Expr: "rf.size"},
	"purged":       {Expr: "rf.recycled_at"},
	"recycled":     {Expr: "rf.recycled_at"},
	"file":         {Expr: "rf.original_relative_path", Text: true},
	"nowpages":     {Expr: "cf.page_count"},
	"nowsize":      {Expr: "cf.size"},
	"source":       {Expr: "rf.source_name", Text: true},
	"scanlator":    {Expr: "rf.scanlator", Text: true},
	"profile":      {Expr: "rf.profile_name", Text: true},
	"library":      {Expr: "lib.name", Text: true},
	"format":       {Expr: snapshot("format"), Text: true},
	"model":        {Expr: snapshot("upscaleModel"), Text: true},
	"width":        snapshotNumber("avgWidth"),
	"sizeoriginal": snapshotNumber("sizeOriginal"),
	"seconds":      snapshotNumber("processSeconds"),
	"downloaded":   {Expr: snapshot("importedAt"), Text: true},
}

// recycleMatch selects the recycled files a search finds, joined with what
// their filters and columns need: ch the chapter, cf its file in the library
// now, lib the title's library.
func (s *Server) recycleMatch(ctx context.Context, f RecycleFind) (*bun.SelectQuery, error) {
	mm, err := s.app.Settings.MediaManagement(ctx)
	if err != nil {
		return nil, err
	}
	q := s.app.DB.NewSelect().Model((*model.RecycledFile)(nil)).
		Join("LEFT JOIN chapters AS ch ON ch.id = rf.chapter_id").
		Join("LEFT JOIN chapter_files AS cf ON cf.chapter_id = rf.chapter_id").
		Join("LEFT JOIN series AS ser ON ser.id = rf.series_id").
		Join("LEFT JOIN root_folders AS lib ON lib.id = ser.root_folder_id")
	if len(f.IDs) > 0 {
		q = q.Where("rf.id IN (?)", bun.List(f.IDs))
	}
	switch {
	case f.Series > 0:
		q = q.Where("rf.series_id = ?", f.Series)
	case f.ByTitle:
		q = q.Where("rf.series_id IS NULL")
	}
	if f.ByTitle {
		q = q.Where("rf.series_title = ?", f.Title)
	}
	if f.Reason != "" {
		q = q.Where("rf.reason = ?", f.Reason)
	}
	fields := recycleFields(mm.RecycleBinDays)
	rules, words := fields.Parse(f.Q)
	if words != "" {
		title, a := listquery.Contains("rf.series_title", words)
		file, b := listquery.Contains("rf.original_relative_path", words)
		q = q.Where("("+title+" OR "+file+")", append(a, b...)...)
	}
	return fields.Where(q, rules), nil
}

// recycleLibraries names the library of each of the files' titles.
func (s *Server) recycleLibraries(ctx context.Context, rows []model.RecycledFile) (map[int64]string, error) {
	ids := []int64{0}
	for _, r := range rows {
		if r.SeriesID != nil {
			ids = append(ids, *r.SeriesID)
		}
	}
	var found []struct {
		ID   int64  `bun:"id"`
		Name string `bun:"name"`
	}
	err := s.app.DB.NewSelect().TableExpr("series AS s").Join("JOIN root_folders AS lib ON lib.id = s.root_folder_id").
		ColumnExpr("s.id, lib.name").Where("s.id IN (?)", bun.List(ids)).Scan(ctx, &found)
	out := make(map[int64]string, len(found))
	for _, f := range found {
		out[f.ID] = f.Name
	}
	return out, err
}
