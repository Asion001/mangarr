package api

import (
	"cmp"
	"context"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/Asion001/mangarr/internal/access"
	"github.com/Asion001/mangarr/internal/genres"
	"github.com/Asion001/mangarr/internal/listquery"
	"github.com/Asion001/mangarr/internal/model"
	"github.com/danielgtaylor/huma/v2"
)

// editionFields are what the typed filters ask of each language edition, and
// titleFields of a title with its editions together. list is asked before
// both: it needs the database.
var (
	editionFields = map[string]func(*model.Series, map[int64]string) listquery.Value{
		"library": func(s *model.Series, library map[int64]string) listquery.Value {
			return listquery.Words(strconv.FormatInt(s.RootFolderID, 10), library[s.RootFolderID])
		},
		"language": func(s *model.Series, _ map[int64]string) listquery.Value { return listquery.Words(s.Language) },
	}
	titleFields = map[string]struct {
		kind listquery.Kind
		get  func(*SeriesResource) listquery.Value
	}{
		"status":    {get: func(r *SeriesResource) listquery.Value { return listquery.Words(r.Status) }},
		"reading":   {get: func(r *SeriesResource) listquery.Value { return listquery.Words(readingStates(r.Stats)...) }},
		"downloads": {get: func(r *SeriesResource) listquery.Value { return listquery.Words(downloadStates(r.Stats)...) }},
		"monitored": {get: func(r *SeriesResource) listquery.Value { return boolValue(r.Monitored) }},
		"following": {get: func(r *SeriesResource) listquery.Value { return boolValue(r.Following) }},
		"genre": {get: func(r *SeriesResource) listquery.Value {
			names := []string{}
			for _, g := range slices.Concat(r.Metadata.Genres, r.Metadata.Tags) {
				names = append(names, genres.Name(g))
			}
			return listquery.Words(names...)
		}},
		"by": {get: func(r *SeriesResource) listquery.Value {
			if len(r.RequestedBy) == 0 {
				return listquery.Words("none")
			}
			who := []string{}
			for _, p := range r.RequestedBy {
				who = append(who, strconv.FormatInt(p.ID, 10), p.Name)
			}
			return listquery.Words(who...)
		}},
		"score": {kind: listquery.Number, get: func(r *SeriesResource) listquery.Value {
			if r.Score == nil {
				return listquery.Value{}
			}
			return listquery.Num(*r.Score)
		}},
		"year": {kind: listquery.Number, get: func(r *SeriesResource) listquery.Value {
			if r.Metadata.Year == 0 {
				return listquery.Value{}
			}
			return listquery.Num(float64(r.Metadata.Year))
		}},
		"votes": {kind: listquery.Number, get: func(r *SeriesResource) listquery.Value {
			n := votes(r.Metadata)
			if n == 0 {
				return listquery.Value{}
			}
			return listquery.Num(float64(n))
		}},
		"chapters": {kind: listquery.Number, get: func(r *SeriesResource) listquery.Value { return listquery.Num(float64(r.Stats.ChapterCount)) }},
		"missing":  {kind: listquery.Number, get: func(r *SeriesResource) listquery.Value { return listquery.Num(float64(r.Stats.MissingCount)) }},
		"size":     {kind: listquery.Size, get: func(r *SeriesResource) listquery.Value { return listquery.Num(float64(r.Stats.SizeOnDisk)) }},
		"added":    {kind: listquery.Days, get: func(r *SeriesResource) listquery.Value { return daysAgo(&r.AddedAt) }},
		"read":     {kind: listquery.Days, get: func(r *SeriesResource) listquery.Value { return daysAgo(r.Stats.LastReadAt) }},
	}
	// libraryFields only names the fields, to tell rules from words
	libraryFields = func() listquery.Fields {
		out := listquery.Fields{"list": {}}
		for key := range editionFields {
			out[key] = listquery.Field{}
		}
		for key, f := range titleFields {
			out[key] = listquery.Field{Kind: f.kind}
		}
		return out
	}()
)

func boolValue(yes bool) listquery.Value {
	if yes {
		return listquery.Words("yes")
	}
	return listquery.Words("no")
}

func daysAgo(at *time.Time) listquery.Value {
	if at == nil || at.IsZero() {
		return listquery.Value{}
	}
	return listquery.Num(time.Since(*at).Hours() / 24)
}

// readingStates are how far a title is read; one can be both started and
// have unread chapters. The first is the one it is grouped under.
func readingStates(s SeriesStats) []string {
	switch {
	case s.ReadCount == 0 && s.InProgressCount == 0:
		if s.ChapterCount == 0 {
			return []string{"unstarted"}
		}
		return []string{"unstarted", "unread"}
	case s.ReadCount >= s.ChapterCount:
		return []string{"finished"}
	}
	return []string{"reading", "unread"}
}

// downloadStates are how much of a title is here, the one it is grouped
// under first.
func downloadStates(s SeriesStats) []string {
	switch {
	case s.FileCount == 0 && s.MissingCount > 0:
		return []string{"none", "missing"}
	case s.FileCount == 0:
		return []string{"none"}
	case s.MissingCount > 0:
		return []string{"missing"}
	}
	return []string{"complete"}
}

// libraryRules are the typed filters of a library search.
type libraryRules struct {
	edition, title, score []listquery.Rule
	// lists are the titles each value of a list rule holds
	listed []listquery.Rule
	lists  map[string]map[int64]bool
	// library is each library's name
	library map[int64]string
}

// libraryNames are the names people see the libraries as.
func (s *Server) libraryNames(ctx context.Context) (map[int64]string, error) {
	var roots []model.RootFolder
	if err := s.app.DB.NewSelect().Model(&roots).Column("id", "name", "path").Scan(ctx); err != nil {
		return nil, err
	}
	library := make(map[int64]string, len(roots))
	for _, r := range roots {
		library[r.ID] = cmp.Or(r.Name, r.Path)
	}
	return library, nil
}

// libraryRules splits a search text into its filters and the words left over.
func (s *Server) libraryRules(ctx context.Context, text string, listUser int64) (libraryRules, string, error) {
	rules, words := libraryFields.Parse(text)
	out := libraryRules{lists: map[string]map[int64]bool{}}
	for _, r := range rules {
		switch {
		case r.Key == "list":
			for _, v := range slices.Concat(r.Any...) {
				if _, ok := out.lists[v]; ok {
					continue
				}
				titles, err := s.listFilter(ctx, v, listUser)
				if err != nil {
					// a half-typed or removed list holds nothing
					if e, ok := err.(huma.StatusError); !ok || e.GetStatus() != 400 {
						return out, "", err
					}
				}
				out.lists[v] = titles
			}
			out.listed = append(out.listed, r)
		case editionFields[r.Key] != nil:
			if r.Key == "library" && out.library == nil {
				var err error
				if out.library, err = s.libraryNames(ctx); err != nil {
					return out, "", toHTTPError(err)
				}
			}
			out.edition = append(out.edition, r)
		case r.Key == "by" && !access.From(ctx).Can(access.RequestsManage):
			// who asked is not theirs to know
		case r.Key == "score":
			out.score = append(out.score, r)
		default:
			if r.Key == "genre" {
				for _, group := range r.Any {
					for i := range group {
						group[i] = genres.Name(group[i])
					}
				}
			}
			out.title = append(out.title, r)
		}
	}
	return out, words, nil
}

func (l libraryRules) keepsEdition(s *model.Series, titleID int64) bool {
	for _, r := range l.listed {
		in := []string{}
		for v, titles := range l.lists {
			if titles[titleID] {
				in = append(in, v)
			}
		}
		if !r.Match(listquery.Choice, listquery.Words(in...)) {
			return false
		}
	}
	for _, r := range l.edition {
		if !r.Match(listquery.Choice, editionFields[r.Key](s, l.library)) {
			return false
		}
	}
	return true
}

func keepsTitle(rules []listquery.Rule, item *SeriesResource) bool {
	for _, r := range rules {
		f := titleFields[r.Key]
		if !r.Match(f.kind, f.get(item)) {
			return false
		}
	}
	return true
}

// libraryGroups put titles together before they are sorted: status, reading
// and downloads from the liveliest on, libraries by name, years newest first
// (a title without a year last), monitored titles first.
func libraryGroups(library map[int64]string) map[string]func(a, b *SeriesResource) int {
	readingOrder := []string{"reading", "unstarted", "finished"}
	downloadOrder := []string{"missing", "complete", "none"}
	rank := func(order []string, states []string) int { return slices.Index(order, states[0]) }
	status := func(r *SeriesResource) int {
		if n := seriesStatusOrder[r.Status]; n > 0 {
			return n
		}
		return len(seriesStatusOrder) + 1
	}
	return map[string]func(a, b *SeriesResource) int{
		"status": func(a, b *SeriesResource) int {
			return cmp.Or(cmp.Compare(status(a), status(b)), strings.Compare(a.Status, b.Status))
		},
		"reading": func(a, b *SeriesResource) int {
			return cmp.Compare(rank(readingOrder, readingStates(a.Stats)), rank(readingOrder, readingStates(b.Stats)))
		},
		"downloads": func(a, b *SeriesResource) int {
			return cmp.Compare(rank(downloadOrder, downloadStates(a.Stats)), rank(downloadOrder, downloadStates(b.Stats)))
		},
		"library": func(a, b *SeriesResource) int {
			return cmp.Or(strings.Compare(strings.ToLower(library[a.RootFolderID]), strings.ToLower(library[b.RootFolderID])), cmp.Compare(a.RootFolderID, b.RootFolderID))
		},
		"year": func(a, b *SeriesResource) int { return cmp.Compare(b.Metadata.Year, a.Metadata.Year) },
		"monitored": func(a, b *SeriesResource) int {
			if a.Monitored == b.Monitored {
				return 0
			}
			if a.Monitored {
				return -1
			}
			return 1
		},
	}
}

// groupSeries puts sorted items in groups, the outside one first; inside a
// group they keep their order. Unknown names are left out.
func (s *Server) groupSeries(ctx context.Context, items []SeriesResource, names string) error {
	if names == "" {
		return nil
	}
	library, err := s.libraryNames(ctx)
	if err != nil {
		return err
	}
	known := libraryGroups(library)
	var by []func(a, b *SeriesResource) int
	for _, name := range strings.SplitN(names, ",", 5) {
		if f := known[name]; f != nil {
			by = append(by, f)
		}
	}
	slices.SortStableFunc(items, func(a, b SeriesResource) int {
		for _, f := range by {
			if c := f(&a, &b); c != 0 {
				return c
			}
		}
		return 0
	})
	return nil
}
