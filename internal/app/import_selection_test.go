package app_test

import (
	"testing"

	"github.com/Asion001/mangarr/internal/backupimport"
	"github.com/Asion001/mangarr/internal/dbtest"
	"github.com/Asion001/mangarr/internal/imports"
	"github.com/Asion001/mangarr/internal/model"
	"github.com/Asion001/mangarr/internal/modules/source"
	"github.com/Asion001/mangarr/internal/testutil/fakesource"
)

// choose changes which titles are imported, like the switch in the review.
func (e *testEnv) choose(t *testing.T, imp int64, entry model.ImportEntry, on bool) {
	t.Helper()
	if _, err := e.App.Imports.UpdateEntries(e.Ctx, imp, imports.EntryFilter{IDs: []int64{entry.ID}}, imports.EntryPatch{Selected: &on}); err != nil {
		t.Fatal(err)
	}
}

// chosen fails the test unless exactly these titles are imported.
func (e *testEnv) chosen(t *testing.T, imp int64, when string, want map[string]bool) {
	t.Helper()
	got := e.entries(t, imp)
	for title, on := range want {
		if got[title].Selected != on {
			t.Errorf("%s: %s selected=%v, want %v", when, title, got[title].Selected, on)
		}
	}
}

func (e *testEnv) options(t *testing.T, imp int64, opts model.ImportOptions) {
	t.Helper()
	if _, err := e.App.Imports.SetOptions(e.Ctx, imp, opts); err != nil {
		t.Fatal(err)
	}
}

// TestImportOptionsKeepChoices: what someone chose by hand stays when an
// option changes, unless the option is about that very title.
func TestImportOptionsKeepChoices(t *testing.T) {
	for dialect, dsn := range dbtest.DSNs(t) {
		t.Run(dialect, func(t *testing.T) {
			sc := fakesource.NewScenario("choices-" + dialect)
			sc.Sources = []source.SourceInfo{{ID: "2499", Name: "MangaDex", Lang: "en"}}
			backup := &backupimport.Backup{Categories: []string{"Reading", "Dropped"}, Sources: map[string]string{"2499": "MangaDex"}}
			for _, m := range []struct {
				title, list string
				favorite    bool
			}{{"Kept", "Reading", true}, {"Left out", "Reading", true}, {"Dropped", "Dropped", true}, {"Wanted anyway", "Dropped", true}, {"History", "", false}} {
				sc.AddManga(&fakesource.Manga{SourceID: "2499", URL: "/" + m.title, Title: m.title, Status: source.StatusOngoing})
				entry := backupimport.BackupManga{SourceID: "2499", URL: "/" + m.title, Title: m.title, Favorite: m.favorite}
				if m.list != "" {
					entry.Categories = []string{m.list}
				}
				backup.Entries = append(backup.Entries, entry)
			}
			e := newTestApp(t, dsn)
			e.addFakeModule(t, "choices-"+dialect)
			imp, err := e.App.Imports.Create(e.Ctx, "mihon.tachibk", backupimport.MarshalMihon(backup))
			if err != nil {
				t.Fatal(err)
			}
			if err := e.App.Imports.Map(e.Ctx, imp.ID, nil, nil); err != nil {
				t.Fatal(err)
			}
			opts := imp.Options
			opts.Categories = map[string]model.ImportCategory{"Dropped": {Skip: true}}
			e.options(t, imp.ID, opts)
			e.chosen(t, imp.ID, "a skipped list", map[string]bool{"Kept": true, "Left out": true, "Dropped": false, "Wanted anyway": false, "History": false})

			got := e.entries(t, imp.ID)
			e.choose(t, imp.ID, got["Left out"], false)
			e.choose(t, imp.ID, got["Wanted anyway"], true)
			opts.CategoryTags = !opts.CategoryTags
			e.options(t, imp.ID, opts)
			byHand := map[string]bool{"Kept": true, "Left out": false, "Dropped": false, "Wanted anyway": true, "History": false}
			e.chosen(t, imp.ID, "another option", byHand)

			// history comes in, and nothing else changes
			opts.OnlyFavorites = false
			e.options(t, imp.ID, opts)
			byHand["History"] = true
			e.chosen(t, imp.ID, "history too", byHand)

			// letting the list in brings its titles, not the one left out of another
			opts.Categories = map[string]model.ImportCategory{"Dropped": {}}
			e.options(t, imp.ID, opts)
			byHand["Dropped"] = true
			e.chosen(t, imp.ID, "the list let in", byHand)
		})
	}
}

// TestMangarrOptionsKeepChoices is the same for another server's library.
func TestMangarrOptionsKeepChoices(t *testing.T) {
	for dialect, dsn := range dbtest.DSNs(t) {
		t.Run(dialect, func(t *testing.T) {
			_, srv, key := otherServer(t, "choices-"+dialect)
			here, _ := hereFor(t, "choices-"+dialect, dsn)
			imp, err := here.App.Imports.CreateFromMangarr(here.Ctx, srv.URL, key)
			if err != nil {
				t.Fatal(err)
			}
			if err := here.App.Imports.Map(here.Ctx, imp.ID, nil, nil); err != nil {
				t.Fatal(err)
			}
			here.choose(t, imp.ID, here.entries(t, imp.ID)["Shared"], false)
			opts := imp.Options
			opts.CategoryTags = !opts.CategoryTags
			here.options(t, imp.ID, opts)
			here.chosen(t, imp.ID, "left out", map[string]bool{"Shared": false, "Gone": true, "Both": true})

			// one title of a library that stays out
			opts.Categories = map[string]model.ImportCategory{}
			for _, library := range imp.Info.Categories {
				opts.Categories[library] = model.ImportCategory{Skip: true}
			}
			here.options(t, imp.ID, opts)
			here.chosen(t, imp.ID, "skipped", map[string]bool{"Shared": false, "Gone": false, "Both": false})
			here.choose(t, imp.ID, here.entries(t, imp.ID)["Gone"], true)
			opts.CategoryTags = !opts.CategoryTags
			here.options(t, imp.ID, opts)
			here.chosen(t, imp.ID, "wanted anyway", map[string]bool{"Shared": false, "Gone": true, "Both": false})
		})
	}
}
