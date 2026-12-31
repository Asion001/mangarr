package api

import (
	"cmp"
	"context"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/uptrace/bun"

	"github.com/Asion001/mangarr/internal/catalogs"
	"github.com/Asion001/mangarr/internal/genres"
	"github.com/Asion001/mangarr/internal/listquery"
	"github.com/Asion001/mangarr/internal/model"
	"github.com/Asion001/mangarr/internal/reading"
)

// discoverShelfFields are the typed filters of the shelves of library titles,
// discoverPopularFields those of the sources' popular titles.
var (
	discoverShelfFields = listquery.Fields{
		"status": {}, "genre": {}, "format": {}, "language": {}, "library": {}, "source": {}, "tag": {},
		"score": {Kind: listquery.Number}, "year": {Kind: listquery.Number}, "added": {Kind: listquery.Days},
	}
	discoverPopularFields = listquery.Fields{"language": {}, "source": {}, "added": {}, "library": {}}
)

// DiscoverShelfOptions are the values a shelf's filters can be set to.
type DiscoverShelfOptions struct {
	Languages []string `json:"languages"`
	Genres    []string `json:"genres"`
	Sources   []string `json:"sources"`
	Libraries []string `json:"libraries"`
	Tags      []string `json:"tags"`
}

// names collects different names, in order.
type names map[string]bool

func (n names) add(list ...string) {
	for _, s := range list {
		if s != "" {
			n[s] = true
		}
	}
}

func (n names) sorted() []string {
	out := make([]string, 0, len(n))
	for s := range n {
		out = append(out, s)
	}
	slices.SortFunc(out, func(a, b string) int {
		return cmp.Or(strings.Compare(strings.ToLower(a), strings.ToLower(b)), strings.Compare(a, b))
	})
	return out
}

// everyLanguage says whether a catalog has titles in many languages.
func everyLanguage(lang string) bool { return lang == "" || lang == "all" || lang == "multi" }

// picked are the values rules ask for with "is", without the ones ruled out.
func picked(rules []listquery.Rule, key string) []string {
	var out []string
	for _, r := range rules {
		if r.Key == key && r.Op == "=" {
			out = append(out, slices.Concat(r.Any...)...)
		}
	}
	return out
}

// discoverFacts are what the typed filters ask about library titles beyond
// the titles themselves.
type discoverFacts struct {
	library map[int64]string
	tags    map[int64]string
	// sources are the names and keys of the catalogs a title is linked to
	sources map[int64][]string
}

func (s *Server) discoverFacts(ctx context.Context, titles []reading.SeriesInfo) (discoverFacts, []string, error) {
	out := discoverFacts{tags: map[int64]string{}, sources: map[int64][]string{}}
	var err error
	if out.library, err = s.libraryNames(ctx); err != nil {
		return out, nil, err
	}
	var tags []model.Tag
	if err := s.app.DB.NewSelect().Model(&tags).Scan(ctx); err != nil {
		return out, nil, err
	}
	for _, tag := range tags {
		out.tags[tag.ID] = tag.Label
	}
	shown := names{}
	for ids := range slices.Chunk(titles, 500) {
		in := make([]int64, len(ids))
		for i, info := range ids {
			in[i] = info.Series.ID
		}
		var links []model.SeriesSource
		if err := s.app.DB.NewSelect().Model(&links).Column("series_id", "module_id", "source_id", "source_name").Where("series_id IN (?)", bun.List(in)).Scan(ctx); err != nil {
			return out, nil, err
		}
		for _, link := range links {
			out.sources[link.SeriesID] = append(out.sources[link.SeriesID], catalogs.Key(link.ModuleID, link.SourceID), link.SourceName)
			shown.add(link.SourceName)
		}
	}
	return out, shown.sorted(), nil
}

func discoverGenres(md model.SeriesMetadata) []string {
	out := []string{}
	for _, g := range slices.Concat(md.Genres, md.Tags) {
		out = append(out, genres.Name(g))
	}
	return out
}

func (f discoverFacts) value(key string, ser model.Series, item DiscoverLibraryItem) listquery.Value {
	switch key {
	case "status":
		return listquery.Words(ser.Status)
	case "genre":
		return listquery.Words(discoverGenres(ser.Metadata)...)
	case "format":
		return listquery.Words(ser.Metadata.Format)
	case "language":
		return listquery.Words(ser.Language)
	case "library":
		return listquery.Words(strconv.FormatInt(ser.RootFolderID, 10), f.library[ser.RootFolderID])
	case "source":
		return listquery.Words(f.sources[ser.ID]...)
	case "tag":
		out := []string{}
		for _, id := range ser.Tags {
			out = append(out, strconv.FormatInt(id, 10), f.tags[id])
		}
		return listquery.Words(out...)
	case "score":
		if item.Score != nil {
			return listquery.Num(*item.Score)
		}
	case "year":
		if ser.Metadata.Year > 0 {
			return listquery.Num(float64(ser.Metadata.Year))
		}
	case "added":
		return daysAgo(&ser.AddedAt)
	}
	return listquery.Value{}
}

// options are what the filters of these titles can be set to.
func (f discoverFacts) options(titles []model.Series, sources []string) *DiscoverShelfOptions {
	languages, genreNames, libraries, tags := names{}, names{}, names{}, names{}
	for _, ser := range titles {
		languages.add(ser.Language)
		genreNames.add(discoverGenres(ser.Metadata)...)
		libraries.add(f.library[ser.RootFolderID])
		for _, id := range ser.Tags {
			tags.add(f.tags[id])
		}
	}
	return &DiscoverShelfOptions{Languages: languages.sorted(), Genres: genreNames.sorted(), Sources: sources, Libraries: libraries.sorted(), Tags: tags.sorted()}
}

// discoverQuery reads a shelf's search text; genres are asked for by the name
// they are known under.
func discoverQuery(fields listquery.Fields, text string) ([]listquery.Rule, string) {
	rules, words := fields.Parse(text)
	for _, r := range rules {
		if r.Key != "genre" {
			continue
		}
		for _, group := range r.Any {
			for i := range group {
				group[i] = genres.Name(group[i])
			}
		}
	}
	return rules, strings.ToLower(words)
}

func discoverNamed(ser model.Series, needle string) bool {
	return needle == "" || titleMatches(ser.Title, needle) ||
		slices.ContainsFunc(ser.Metadata.AltTitles, func(title string) bool { return titleMatches(title, needle) })
}

// popularRules are the typed filters of the popular shelf.
type popularRules struct {
	rules   []listquery.Rule
	library map[int64]string
}

func (p popularRules) match(key string, v listquery.Value) bool {
	return !slices.ContainsFunc(p.rules, func(r listquery.Rule) bool { return r.Key == key && !r.Match(listquery.Choice, v) })
}

// catalog says whether a catalog's titles are wanted.
func (p popularRules) catalog(c catalogs.Catalog) bool {
	return (everyLanguage(c.Lang) || p.match("language", listquery.Words(c.Lang))) &&
		p.match("source", listquery.Words(c.Key(), c.DisplayName, c.Name))
}

// root says whether being in a library counts as being added.
func (p popularRules) root(id int64) bool {
	return p.match("library", listquery.Words(strconv.FormatInt(id, 10), p.library[id]))
}

// priorities is the library whose order of sources counts: the only one
// picked, or 0.
func (p popularRules) priorities() int64 {
	if len(picked(p.rules, "library")) == 0 {
		return 0
	}
	var only int64
	for id := range p.library {
		if p.root(id) {
			if only != 0 {
				return 0
			}
			only = id
		}
	}
	return only
}

// discoverPopularOptions are the values of the popular shelf's filters.
func discoverPopularOptions(all []catalogs.Catalog, titles []reading.SeriesInfo, library map[int64]string) *DiscoverShelfOptions {
	languages, sources, libraries := names{}, names{}, names{}
	for _, c := range all {
		if !c.Enabled || c.Hidden {
			continue
		}
		sources.add(cmp.Or(c.DisplayName, c.Name))
		if !everyLanguage(c.Lang) {
			languages.add(c.Lang)
		}
	}
	for _, info := range titles {
		libraries.add(library[info.Series.RootFolderID])
	}
	return &DiscoverShelfOptions{Languages: languages.sorted(), Genres: []string{}, Sources: sources.sorted(), Libraries: libraries.sorted(), Tags: []string{}}
}

// discoverPopularCatalogs are the catalogs to browse, in their order of
// priority. Languages and sources asked for count even when they aren't
// among the languages usually shown.
func (s *Server) discoverPopularCatalogs(ctx context.Context, in DiscoverShelfInput, p popularRules, all []catalogs.Catalog) ([]catalogs.Catalog, []string) {
	languages := []string{in.Lang}
	if in.Lang == "" {
		typed, sources := picked(p.rules, "language"), picked(p.rules, "source")
		if len(typed)+len(sources) > 0 {
			found := names{}
			for _, c := range all {
				if c.Enabled && !c.Hidden && p.catalog(c) && (len(typed) == 0 || !everyLanguage(c.Lang)) {
					found.add(c.Lang)
				}
			}
			languages = found.sorted()
			if len(languages) == 0 { // only catalogs of many languages, if any
				languages = []string{""}
			}
		}
	}
	root := in.RootFolderID
	if root == 0 {
		root = p.priorities()
	}
	var out []catalogs.Catalog
	var errs []string
	seen := map[string]bool{}
	for _, lang := range languages {
		targets, failed := s.app.Catalogs.Select(ctx, catalogs.Filter{RootFolderID: root, Scope: catalogs.ScopeActive, Lang: lang})
		for _, e := range failed {
			if !slices.Contains(errs, e) {
				errs = append(errs, e)
			}
		}
		for _, c := range targets {
			if !seen[c.Key()] && p.catalog(c) && (in.Source == "" || c.Key() == in.Source) {
				seen[c.Key()] = true
				out = append(out, c)
			}
		}
	}
	return out, errs
}

// discoverByTitle orders titles that are otherwise equal.
func discoverByTitle(a, b discoverCandidate) int {
	return cmp.Or(strings.Compare(strings.ToLower(a.item.Title), strings.ToLower(b.item.Title)), cmp.Compare(a.item.SeriesID, b.item.SeriesID))
}

// discoverOrder compares two titles the way the sort asks; order turns it
// around ("asc" or "desc", empty for the usual one). Titles without a score
// come last either way.
func discoverOrder(sort, order string) func(a, b discoverCandidate) int {
	newest := func(a, b time.Time) int { return b.Compare(a) }
	turned := order == "asc"
	var by func(a, b discoverCandidate) int
	switch sort {
	case "recommended":
		return func(a, b discoverCandidate) int {
			return cmp.Or(cmp.Compare(b.score, a.score), newest(a.added, b.added), discoverByTitle(a, b))
		}
	case "recently-updated":
		by = func(a, b discoverCandidate) int { return newest(a.item.ChangedAt, b.item.ChangedAt) }
	case "newest":
		by = func(a, b discoverCandidate) int { return newest(a.added, b.added) }
	case "rating":
		by = func(a, b discoverCandidate) int {
			if a.item.Score == nil || b.item.Score == nil {
				return 0
			}
			return cmp.Compare(*b.item.Score, *a.item.Score)
		}
	default: // title
		turned = order == "desc"
		by = func(a, b discoverCandidate) int {
			return strings.Compare(strings.ToLower(a.item.Title), strings.ToLower(b.item.Title))
		}
	}
	return func(a, b discoverCandidate) int {
		if sort == "rating" && (a.item.Score == nil) != (b.item.Score == nil) {
			if a.item.Score == nil {
				return 1
			}
			return -1
		}
		n := by(a, b)
		if turned {
			n = -n
		}
		return cmp.Or(n, discoverByTitle(a, b))
	}
}
