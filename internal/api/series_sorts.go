package api

import (
	"cmp"
	"context"
	"strings"
	"time"

	"github.com/Asion001/mangarr/internal/access"
	"github.com/Asion001/mangarr/internal/model"
)

// sortValue is what a table column orders a title by: a number, else text.
// A title without either comes last whichever way the column is sorted.
type sortValue struct {
	n     float64
	s     string
	empty bool
}

func (a sortValue) compare(b sortValue) int {
	return cmp.Or(cmp.Compare(a.n, b.n), strings.Compare(a.s, b.s))
}

func countValue[T int | int64](n T) sortValue { return sortValue{n: float64(n), empty: n == 0} }

func textValue(s string) sortValue {
	s = strings.ToLower(strings.TrimSpace(s))
	return sortValue{s: s, empty: s == ""}
}

func timeValue(t *time.Time) sortValue {
	if t == nil || t.IsZero() {
		return sortValue{empty: true}
	}
	return sortValue{n: float64(t.Unix())}
}

// columnSorts are the sorts of the table's further columns; the older ones
// are in sortSeriesSearch.
var columnSorts = map[string]func(r *SeriesResource) sortValue{
	"readChapters":  func(r *SeriesResource) sortValue { return countValue(r.Stats.ReadCount) },
	"inProgress":    func(r *SeriesResource) sortValue { return countValue(r.Stats.InProgressCount) },
	"votes":         func(r *SeriesResource) sortValue { return countValue(votes(r.Metadata)) },
	"sources":       func(r *SeriesResource) sortValue { return countValue(r.SourceCount) },
	"totalChapters": func(r *SeriesResource) sortValue { return countValue(r.Metadata.TotalChapters) },
	"cleaned":       func(r *SeriesResource) sortValue { return countValue(r.Stats.CleanedCount) },
	"spaceSaved":    func(r *SeriesResource) sortValue { return countValue(max(r.Stats.SpaceSaved, 0)) },
	"refreshed":     func(r *SeriesResource) sortValue { return timeValue(r.LastMetadataRefresh) },
	"kind":          func(r *SeriesResource) sortValue { return textValue(string(r.Metadata.Format)) },
	"library":       func(r *SeriesResource) sortValue { return textValue(r.libraryName) },
	"profile":       func(r *SeriesResource) sortValue { return textValue(r.profileName) },
	"following": func(r *SeriesResource) sortValue {
		if r.Following {
			return sortValue{n: 1}
		}
		return sortValue{empty: true}
	},
}

// votes is how many people rated a title, over every site.
func votes(md model.SeriesMetadata) int {
	n := 0
	for _, r := range md.Ratings {
		n += r.Votes
	}
	return n
}

// compareColumn orders two titles by a further column; ok is false for any
// other sort.
func compareColumn(a, b *SeriesResource, by string, desc bool) (c int, ok bool) {
	value := columnSorts[by]
	if value == nil {
		return 0, false
	}
	x, y := value(a), value(b)
	switch {
	case x.empty && y.empty:
		return 0, true
	case x.empty:
		return 1, true
	case y.empty:
		return -1, true
	case desc:
		return y.compare(x), true
	}
	return x.compare(y), true
}

// addSortNames sets the names a sort by library or profile goes by.
func (s *Server) addSortNames(ctx context.Context, items []SeriesResource, by string) error {
	switch by {
	case "library":
		names, err := s.libraryNames(ctx)
		if err != nil {
			return err
		}
		for i := range items {
			items[i].libraryName = names[items[i].RootFolderID]
		}
	case "profile":
		var profiles []model.Profile
		if err := s.app.DB.NewSelect().Model(&profiles).Column("id", "name").Scan(ctx); err != nil {
			return err
		}
		names := make(map[int64]string, len(profiles))
		for _, p := range profiles {
			names[p.ID] = p.Name
		}
		for i := range items {
			items[i].profileName = names[items[i].ProfileID]
		}
	}
	return nil
}

// addAdders sets who added each title, for people who manage requests.
func (s *Server) addAdders(ctx context.Context, items []SeriesResource) error {
	if len(items) == 0 || !access.From(ctx).Can(access.RequestsManage) {
		return nil
	}
	by := make([]model.RequestedBy, len(items))
	for i, item := range items {
		by[i] = model.RequestedBy{UserID: item.AddedBy, Via: item.AddedVia}
	}
	added, err := s.requesters(ctx, by)
	if err != nil {
		return err
	}
	for i := range items {
		items[i].Adder = &added[i]
	}
	return nil
}
