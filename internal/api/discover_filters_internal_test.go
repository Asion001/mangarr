package api

import (
	"reflect"
	"slices"
	"testing"

	"github.com/Asion001/mangarr/internal/catalogs"
	"github.com/Asion001/mangarr/internal/model"
	"github.com/Asion001/mangarr/internal/modules/source"
	"github.com/Asion001/mangarr/internal/testutil/fakesource"
)

func TestDiscoverShelfTypedFilters(t *testing.T) {
	discoverTestDialects(t, func(t *testing.T, e *discoverTestEnv) {
		rated := func(score float64) map[string]model.Rating {
			return map[string]model.Rating{"anilist": {Score: score, Max: 10, Votes: 500}}
		}
		a := e.add(t, "Amber Voyage", 100)
		b := e.add(t, "Beryl Voyage", 50)
		c := e.add(t, "Cobalt: The Long Road", 1)
		tag := &model.Tag{Label: "Shared"}
		if _, err := e.s.app.DB.NewInsert().Model(tag).Exec(e.ctx); err != nil {
			t.Fatal(err)
		}
		a.Metadata.Ratings, a.Metadata.Year, a.Metadata.AltTitles = rated(9), 2010, []string{"Yantar"}
		b.Metadata.Ratings, b.Metadata.Year, b.Language, b.Status = rated(6), 2020, "fr", model.StatusCompleted
		b.Metadata.Format, b.Metadata.Genres, b.Tags = "manhwa", []string{"Drama", "Adventure"}, []int64{tag.ID}
		for _, ser := range []*model.Series{a, b, c} {
			e.save(t, ser)
		}
		if _, err := e.s.app.DB.NewUpdate().Model((*model.RootFolder)(nil)).Set("name = ?", "Main shelf").Where("id = ?", e.root).Exec(e.ctx); err != nil {
			t.Fatal(err)
		}
		link := &model.SeriesSource{SeriesID: b.ID, ModuleID: 4, SourceID: "B", SourceName: "Beryl Source", MangaURL: "/beryl", CreatedAt: e.now, NextCheckAt: e.now}
		if _, err := e.s.app.DB.NewInsert().Model(link).Exec(e.ctx); err != nil {
			t.Fatal(err)
		}
		all := []int64{a.ID, b.ID, c.ID}
		for _, shelf := range []string{"recommendations", "recently-updated"} {
			for _, tc := range []struct {
				q, sort, order string
				want           []int64
			}{
				{"", "title", "", all},
				{"voyage", "title", "", []int64{a.ID, b.ID}},
				{"yantar", "title", "", []int64{a.ID}},
				{"cobalt the long", "title", "", []int64{c.ID}},
				{"language=FR", "title", "", []int64{b.ID}},
				{"language!=fr", "title", "", []int64{a.ID, c.ID}},
				{"status=completed,ongoing voyage", "title", "", []int64{a.ID, b.ID}},
				{"genre=drama;adventure", "title", "", []int64{b.ID}},
				{"genre=quest", "title", "", all},
				{"format=manhwa", "title", "", []int64{b.ID}},
				{`library="main shelf"`, "title", "", all},
				{"library=other", "title", "", []int64{}},
				{`source="beryl source"`, "title", "", []int64{b.ID}},
				{"source=4:B", "title", "", []int64{b.ID}},
				{"tag=shared", "title", "", []int64{b.ID}},
				{"score>7", "title", "", []int64{a.ID}},
				{"year>=2010 year<2020", "title", "", []int64{a.ID}},
				{"added<1", "title", "", []int64{c.ID}},
				{"", "title", "desc", []int64{c.ID, b.ID, a.ID}},
				{"", "newest", "asc", all},
				{"", "rating", "", all},
				{"", "rating", "asc", []int64{b.ID, a.ID, c.ID}},
			} {
				t.Run(shelf+"/"+tc.q+tc.sort+tc.order, func(t *testing.T) {
					got := e.page(t, DiscoverShelfInput{Shelf: shelf, Query: tc.q, Sort: tc.sort, Order: tc.order})
					if !reflect.DeepEqual(discoverIDs(got), tc.want) || got.Total == nil || *got.Total != len(tc.want) {
						t.Fatalf("got %v want %v (total %v)", discoverIDs(got), tc.want, got.Total)
					}
					// the choices don't shrink to what is chosen
					want := &DiscoverShelfOptions{Languages: []string{"en", "fr"}, Genres: got.Options.Genres, Sources: []string{"Beryl Source"}, Libraries: []string{"Main shelf"}, Tags: []string{"Shared"}}
					if !reflect.DeepEqual(got.Options, want) || !slices.Contains(got.Options.Genres, "Drama") {
						t.Fatalf("options %+v", got.Options)
					}
				})
			}
		}
		first := e.page(t, DiscoverShelfInput{Shelf: "recently-updated", Query: "voyage", PageSize: 1})
		next := DiscoverShelfInput{Shelf: "recently-updated", Query: "voyage", PageSize: 1, Cursor: first.NextCursor}
		second := e.page(t, next)
		if len(second.Library) != 1 || second.Options != nil || *second.Total != 2 {
			t.Fatalf("second page: %+v", second)
		}
		next.Query = "cobalt"
		if _, err := e.s.discoverShelf(e.ctx, next); err == nil {
			t.Fatal("another search accepted the cursor")
		}
		if item := e.page(t, DiscoverShelfInput{Shelf: "recommendations", Query: "beryl"}).Library[0]; item.Score == nil || *item.Score != 6 || item.Year != 2020 || item.Format != "manhwa" || !item.AddedAt.Equal(b.AddedAt) {
			t.Fatalf("card facts: %+v", item)
		}
		if _, err := e.s.discoverShelf(e.ctx, DiscoverShelfInput{Shelf: "recommendations", Order: "asc"}); err == nil {
			t.Fatal("recommended order turned around")
		}
	})
}

func TestDiscoverPopularTypedFilters(t *testing.T) {
	discoverTestDialects(t, func(t *testing.T, e *discoverTestEnv) {
		e.add(t, "Library Voyage", 1)
		if _, err := e.s.app.DB.NewUpdate().Model((*model.RootFolder)(nil)).Set("name = ?", "Main shelf").Where("id = ?", e.root).Exec(e.ctx); err != nil {
			t.Fatal(err)
		}
		scenario := "shelf-typed-" + string(e.s.app.DB.Kind)
		sc := fakesource.NewScenario(scenario)
		sc.Sources = []source.SourceInfo{{ID: "A", Name: "Amber", Lang: "en"}, {ID: "B", Name: "Beryl", Lang: "fr"}, {ID: "M", Name: "Many", Lang: "all"}}
		manga := func(title string) *source.MangaPage {
			return &source.MangaPage{Mangas: []source.Manga{{MangaRef: source.MangaRef{URL: "/" + title}, Title: title}}}
		}
		sc.BrowsePages = map[string]map[int]*source.MangaPage{
			"popular|A": {1: {Mangas: append(manga("Library Voyage").Mangas, manga("English Voyage").Mangas...)}},
			"popular|B": {1: manga("French Voyage")},
			"popular|M": {1: manga("Any Voyage")},
		}
		def := &model.ProviderDefinition{Kind: "source", Implementation: "fake", Name: "Typed provider", Enabled: true, Settings: map[string]any{"scenario": scenario}}
		if err := e.s.app.Modules.Create(e.ctx, def); err != nil {
			t.Fatal(err)
		}
		st, err := e.s.app.Settings.Sources(e.ctx)
		if err != nil {
			t.Fatal(err)
		}
		st.DefaultLanguages, st.Throttle.Preset = []string{"en"}, "fast"
		if err := e.s.app.Settings.Set(e.ctx, "sources", st); err != nil {
			t.Fatal(err)
		}
		e.s.app.Catalogs.Bump()
		on := true
		if err := e.s.app.Catalogs.Update(e.ctx, map[string]catalogs.Patch{catalogs.Key(def.ID, "B"): {Enabled: &on}}); err != nil {
			t.Fatal(err)
		}
		for _, tc := range []struct {
			q    string
			want []string
		}{
			{"", []string{"Any Voyage", "English Voyage", "Library Voyage"}},
			{"language=fr", []string{"Any Voyage", "French Voyage"}},
			{"language=fr,en", []string{"Any Voyage", "English Voyage", "French Voyage", "Library Voyage"}},
			{"language!=en", []string{"Any Voyage"}},
			{"source=beryl", []string{"French Voyage"}},
			{"source=" + catalogs.Key(def.ID, "B"), []string{"French Voyage"}},
			{"source=many", []string{"Any Voyage"}},
			{"added=yes", []string{"Library Voyage"}},
			{"added=no language=en", []string{"Any Voyage", "English Voyage"}},
			{`added=yes library="main shelf"`, []string{"Library Voyage"}},
			{"added=yes library=other", []string{}},
		} {
			t.Run(tc.q, func(t *testing.T) {
				got := e.page(t, DiscoverShelfInput{Shelf: "popular", Query: tc.q})
				titles := []string{}
				for _, item := range got.Popular {
					titles = append(titles, item.Title)
				}
				slices.Sort(titles)
				if !reflect.DeepEqual(titles, tc.want) || got.Total != nil {
					t.Fatalf("got %v want %v", titles, tc.want)
				}
				if !reflect.DeepEqual(got.Options.Languages, []string{"en", "fr"}) || len(got.Options.Sources) != 3 || !reflect.DeepEqual(got.Options.Libraries, []string{"Main shelf"}) {
					t.Fatalf("options %+v", got.Options)
				}
			})
		}
		for _, in := range []DiscoverShelfInput{{Query: "voyage"}, {Order: "asc"}, {Sort: "rating"}} {
			in.Shelf = "popular"
			if _, err := e.s.discoverShelf(e.ctx, in); err == nil {
				t.Fatalf("accepted %+v", in)
			}
		}
	})
}
