package app_test

import (
	"errors"
	"path/filepath"
	"testing"
	"time"

	"github.com/Asion001/mangarr/internal/dbtest"
	"github.com/Asion001/mangarr/internal/metadataagg"
	"github.com/Asion001/mangarr/internal/model"
	"github.com/Asion001/mangarr/internal/modules/source"
	"github.com/Asion001/mangarr/internal/series"
	"github.com/Asion001/mangarr/internal/testutil/fakesource"
)

func TestAddEditionsSplitsByLanguage(t *testing.T) {
	for dialect, dsn := range dbtest.DSNs(t) {
		t.Run(dialect, func(t *testing.T) {
			scenario := fakesource.NewScenario("langfolders")
			scenario.Sources = []source.SourceInfo{
				{ID: "en1", Name: "English 1", Lang: "en"}, {ID: "en2", Name: "English 2", Lang: "en"},
				{ID: "ru", Name: "Russian", Lang: "ru"}, {ID: "ja", Name: "Japanese", Lang: "ja"},
				{ID: "ko", Name: "Korean", Lang: "ko"}, {ID: "all", Name: "Everything", Lang: "all"},
			}
			for _, id := range []string{"en1", "en2", "ru", "ja", "ko", "all"} {
				scenario.AddManga(&fakesource.Manga{SourceID: id, URL: "/bl", Title: "Blue Lock"})
			}
			e := newTestApp(t, dsn)
			mod := e.addFakeModule(t, "langfolders")
			meta := &model.ProviderDefinition{Kind: "metadata", Implementation: "fakemeta", Name: "Metadata", Enabled: true}
			if err := e.App.Modules.Create(e.Ctx, meta); err != nil {
				t.Fatal(err)
			}
			lib := filepath.Join(t.TempDir(), "library")
			// any language, each in a subfolder: languages without a library of their own go here
			auto := &model.RootFolder{Path: lib, LanguageFolders: true, CreatedAt: time.Now().UTC()}
			if _, err := e.App.DB.NewInsert().Model(auto).Exec(e.Ctx); err != nil {
				t.Fatal(err)
			}
			link := func(id, lang string) series.SourceLink {
				return series.SourceLink{ModuleID: mod, SourceID: id, URL: "/bl", Title: "Blue Lock", Lang: lang}
			}

			// EN primary + fallback and RU in one add: two editions of one title
			res, err := e.App.Series.AddEditions(e.Ctx, series.AddEditionsRequest{
				Metadata: &metadataagg.Ref{ModuleID: meta.ID, Provider: "fakemeta", ID: "42"},
				Sources:  []series.SourceLink{link("en1", "en"), link("ru", "ru"), link("en2", "en")},
				Monitor:  model.MonitorNone, NoRefresh: true,
			})
			if err != nil {
				t.Fatal(err)
			}
			if len(res.Editions) != 2 {
				t.Fatalf("editions = %d, want 2", len(res.Editions))
			}
			en, ru := res.Editions[0], res.Editions[1]
			if en.Language != "en" || ru.Language != "ru" || en.WorkID != ru.WorkID || en.WorkID != res.WorkID {
				t.Fatalf("editions not split into one work: en=%+v ru=%+v", en, ru)
			}
			if en.RootFolderID != e.RFID {
				t.Fatalf("en edition went to folder %d, want the existing en folder %d", en.RootFolderID, e.RFID)
			}
			// ru goes into the any-language library, in its ru folder
			if dir, err := e.App.Library.SeriesDir(e.Ctx, ru); ru.RootFolderID != auto.ID || err != nil || dir != filepath.Join(lib, "ru", "Blue Lock") {
				t.Fatalf("ru edition in library %d at %q, %v", ru.RootFolderID, dir, err)
			}
			var enLinks []model.SeriesSource
			if err := e.App.DB.NewSelect().Model(&enLinks).Where("series_id = ?", en.ID).Order("priority").Scan(e.Ctx); err != nil {
				t.Fatal(err)
			}
			if len(enLinks) != 2 || enLinks[0].SourceID != "en1" || enLinks[1].SourceID != "en2" {
				t.Fatalf("en sources = %+v", enLinks)
			}

			// adding a language to the title: no metadata search, same work;
			// a multi-language catalog takes the language it was picked for
			res2, err := e.App.Series.AddEditions(e.Ctx, series.AddEditionsRequest{
				WorkID: res.WorkID, Sources: []series.SourceLink{link("ja", "ja"), link("all", "ja"), link("en1", "en")},
				Monitor: model.MonitorNone, NoRefresh: true,
			})
			if err != nil {
				t.Fatal(err)
			}
			if len(res2.Editions) != 2 || res2.Editions[0].Language != "ja" || res2.Editions[0].WorkID != res.WorkID || res2.Editions[1].ID != en.ID {
				t.Fatalf("add language = %+v", res2.Editions)
			}
			if n, _ := e.App.DB.NewSelect().Model((*model.SeriesSource)(nil)).Where("series_id = ?", en.ID).Count(e.Ctx); n != 2 {
				t.Fatalf("en sources after re-adding en1 = %d, want 2", n)
			}

			// a multi-language catalog without a language is refused
			if _, err := e.App.Series.AddEditions(e.Ctx, series.AddEditionsRequest{
				Sources: []series.SourceLink{link("all", "all")}, Monitor: model.MonitorNone, NoRefresh: true,
			}); !isValidation(err) {
				t.Fatalf("multi-language source without a language: %v", err)
			}

			// no library for any language: a language without one blocks the whole add
			if _, err := e.App.DB.NewUpdate().Model((*model.RootFolder)(nil)).Set("languages = ?", []string{"ru", "ja"}).Set("language_folders = ?", false).Where("id = ?", auto.ID).Exec(e.Ctx); err != nil {
				t.Fatal(err)
			}
			before, _ := e.App.DB.NewSelect().Model((*model.Series)(nil)).Count(e.Ctx)
			_, err = e.App.Series.AddEditions(e.Ctx, series.AddEditionsRequest{
				Title: "Other", Sources: []series.SourceLink{link("en2", "en"), link("ko", "ko")}, Monitor: model.MonitorNone, NoRefresh: true,
			})
			if !isValidation(err) {
				t.Fatalf("missing ko folder: %v", err)
			}
			if after, _ := e.App.DB.NewSelect().Model((*model.Series)(nil)).Count(e.Ctx); after != before {
				t.Fatalf("a blocked add created %d series", after-before)
			}
		})
	}
}

func isValidation(err error) bool {
	var ve series.ValidationError
	return errors.As(err, &ve)
}

// TestLibrariesFor: a library listing a language comes before one for any
// language, one with a subfolder per language before one without; a new
// library is named after its folder.
func TestLibrariesFor(t *testing.T) {
	for dialect, dsn := range dbtest.DSNs(t) {
		t.Run(dialect, func(t *testing.T) {
			e := newTestApp(t, dsn)
			now := time.Now().UTC()
			plain := &model.RootFolder{Path: filepath.Join(t.TempDir(), "plain"), CreatedAt: now}
			split := &model.RootFolder{Path: filepath.Join(t.TempDir(), "split"), LanguageFolders: true, CreatedAt: now}
			koja := &model.RootFolder{Path: filepath.Join(t.TempDir(), "webtoons"), Name: "Webtoons", Languages: []string{"ko", "ja"}, CreatedAt: now}
			for _, rf := range []*model.RootFolder{plain, split, koja} {
				if _, err := e.App.DB.NewInsert().Model(rf).Exec(e.Ctx); err != nil {
					t.Fatal(err)
				}
			}
			if plain.Name != "plain" || koja.Name != "Webtoons" {
				t.Fatalf("names %q %q", plain.Name, koja.Name)
			}
			ids := func(lang string) []int64 {
				list, err := e.App.Library.LibrariesFor(e.Ctx, lang)
				if err != nil {
					t.Fatal(err)
				}
				out := []int64{}
				for _, rf := range list {
					out = append(out, rf.ID)
				}
				return out
			}
			if got := ids("ko"); len(got) != 3 || got[0] != koja.ID || got[1] != split.ID || got[2] != plain.ID {
				t.Fatalf("ko: %v", got)
			}
			// the test app's own folder takes en
			if got := ids("ru"); len(got) != 2 || got[0] != split.ID || got[1] != plain.ID {
				t.Fatalf("ru: %v", got)
			}
		})
	}
}

// anyLanguage lets the test app's library take titles in any language.
func (e *testEnv) anyLanguage(t *testing.T) {
	t.Helper()
	if _, err := e.App.DB.NewUpdate().Model((*model.RootFolder)(nil)).Set("languages = ?", []string{}).Where("id = ?", e.RFID).Exec(e.Ctx); err != nil {
		t.Fatal(err)
	}
}

// TestAddEditionsToAPickedLibrary: an edition goes to the library picked
// for it, and only one that takes its language.
func TestAddEditionsToAPickedLibrary(t *testing.T) {
	for dialect, dsn := range dbtest.DSNs(t) {
		t.Run(dialect, func(t *testing.T) {
			scenario := fakesource.NewScenario("pickedlib-" + dialect)
			scenario.Sources = []source.SourceInfo{{ID: "ko", Name: "Korean", Lang: "ko"}}
			scenario.AddManga(&fakesource.Manga{SourceID: "ko", URL: "/sl", Title: "Solo Leveling"})
			e := newTestApp(t, dsn)
			mod := e.addFakeModule(t, "pickedlib-"+dialect)
			now := time.Now().UTC()
			adult := &model.RootFolder{Path: filepath.Join(t.TempDir(), "adult"), Name: "Adult", Restricted: true, CreatedAt: now}
			webtoons := &model.RootFolder{Path: filepath.Join(t.TempDir(), "webtoons"), Name: "Webtoons", Languages: []string{"ko"}, CreatedAt: now}
			for _, rf := range []*model.RootFolder{adult, webtoons} {
				if _, err := e.App.DB.NewInsert().Model(rf).Exec(e.Ctx); err != nil {
					t.Fatal(err)
				}
			}
			req := func(id int64) series.AddEditionsRequest {
				return series.AddEditionsRequest{
					Title:    "Solo Leveling",
					Sources:  []series.SourceLink{{ModuleID: mod, SourceID: "ko", URL: "/sl", Title: "Solo Leveling", Lang: "ko"}},
					Editions: []series.EditionOptions{{Language: "ko", RootFolderID: id}},
					Monitor:  model.MonitorNone, NoRefresh: true,
				}
			}
			// the test app's own library takes English only
			if _, err := e.App.Series.AddEditions(e.Ctx, req(e.RFID)); !isValidation(err) {
				t.Fatalf("a library that doesn't take the language: %v", err)
			}
			res, err := e.App.Series.AddEditions(e.Ctx, req(adult.ID))
			if err != nil {
				t.Fatal(err)
			}
			if got := res.Editions[0].RootFolderID; got != adult.ID {
				t.Fatalf("edition in library %d, want the picked %d", got, adult.ID)
			}
		})
	}
}
