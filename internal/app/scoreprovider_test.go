package app_test

import (
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"

	"github.com/Asion001/mangarr/internal/dbtest"
	"github.com/Asion001/mangarr/internal/metadataagg"
	"github.com/Asion001/mangarr/internal/model"
	"github.com/Asion001/mangarr/internal/modules/source"
	"github.com/Asion001/mangarr/internal/series"
	"github.com/Asion001/mangarr/internal/settings"
	"github.com/Asion001/mangarr/internal/sources/sourcekit"
	"github.com/Asion001/mangarr/internal/testutil/fakesource"
)

// TestScoreProvider: a title added before MangaLib gets its score there once
// that is the score picked for the library (found by name), or when it
// follows MangaLib as a source; its own name and info stay.
func TestScoreProvider(t *testing.T) {
	for name, dsn := range dbtest.DSNs(t) {
		t.Run(name, func(t *testing.T) {
			var searches atomic.Int32
			record := func(id, title, score string) string {
				return `{"name":"` + title + `","eng_name":"` + title + `","slug_url":"` + id + `","type":{"id":1},"status":{"id":4},"rating":{"average":"` + score + `","votes":500}}`
			}
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				body := `{"data":[]}`
				switch r.URL.Path {
				case "/api/manga":
					if r.URL.Query().Get("q") != "One Piece" { // the health check's
						searches.Add(1)
					}
					if r.URL.Query().Get("q") == "Blue Lock" {
						body = `{"data":[` + record("1--blue-lock", "Blue Lock", "9.1") + `]}`
					}
				case "/api/manga/1--blue-lock":
					body = `{"data":` + record("1--blue-lock", "Blue Lock", "9.1") + `}`
				case "/api/manga/2--kaiju":
					body = `{"data":` + record("2--kaiju", "Another Name", "8.2") + `}`
				default:
					w.WriteHeader(http.StatusNotFound)
				}
				_, _ = w.Write([]byte(body))
			}))
			defer srv.Close()

			scenario := fakesource.NewScenario("scoreprovider")
			scenario.Sources = []source.SourceInfo{{ID: "en", Name: "English", Lang: "en"}}
			e := newTestApp(t, dsn)
			sourceModule := e.addFakeModule(t, "scoreprovider")
			a, ctx := e.App, e.Ctx
			meta := &model.ProviderDefinition{Kind: "metadata", Implementation: "fakemeta", Name: "Meta", Enabled: true, Priority: 1}
			if err := a.Modules.Create(ctx, meta); err != nil {
				t.Fatal(err)
			}
			add := func(id, title string) int64 {
				scenario.AddManga(&fakesource.Manga{SourceID: "en", URL: "/" + id, Title: title})
				s, err := a.Series.Add(ctx, series.AddRequest{Title: title, RootFolderID: e.RFID, Language: "en", Monitor: model.MonitorNone, NoRefresh: true,
					Sources:  []series.SourceLink{{ModuleID: sourceModule, SourceID: "en", URL: "/" + id, Title: title, Lang: "en"}},
					Metadata: &metadataagg.Ref{ModuleID: meta.ID, Provider: "fakemeta", ID: id}})
				if err != nil {
					t.Fatal(err)
				}
				return s.ID
			}
			lock, kaiju, absent := add("42", "Blue Lock"), add("7", "Kaiju No. 8"), add("9", "Dandadan")
			if _, err := a.DB.NewInsert().Model(&model.SeriesSource{SeriesID: kaiju, ModuleID: sourceModule, SourceName: "MangaLib", Lang: "ru",
				SourceID: sourcekit.KeiyoushiID("MangaLib", "ru", 1), MangaURL: "/2--kaiju"}).Exec(ctx); err != nil {
				t.Fatal(err)
			}
			if err := a.Modules.Create(ctx, &model.ProviderDefinition{Kind: "metadata", Implementation: "mangalib", Name: "MangaLib",
				Enabled: true, Priority: 2, Settings: map[string]any{"endpoint": srv.URL}}); err != nil {
				t.Fatal(err)
			}
			refresh := func(id int64) *model.Series {
				if _, err := a.Series.RefreshMetadata(ctx, id); err != nil {
					t.Fatal(err)
				}
				s, err := a.Series.Get(ctx, id)
				if err != nil {
					t.Fatal(err)
				}
				return s
			}

			a.Health.Run(ctx) // its test search isn't one for a title
			// not picked: only what a source link gives, and nothing is searched
			if s := refresh(kaiju); s.Metadata.ExternalIDs["mangalib"] != "2--kaiju" || s.Metadata.Ratings["mangalib"].Score != 8.2 || s.Title != "Kaiju No. 8" {
				t.Errorf("by its source: %q %+v", s.Title, s.Metadata)
			}
			if s := refresh(lock); s.Metadata.ExternalIDs["mangalib"] != "" || searches.Load() != 0 {
				t.Errorf("searched for %d titles, linked %v", searches.Load(), s.Metadata.ExternalIDs)
			}

			cfg := settings.DefaultMetadata()
			cfg.LibraryScore = "mangalib"
			if err := a.Settings.Set(ctx, settings.KeyMetadata, cfg); err != nil {
				t.Fatal(err)
			}
			if s := refresh(lock); s.Metadata.ExternalIDs["mangalib"] != "1--blue-lock" || s.Metadata.Ratings["mangalib"].Score != 9.1 {
				t.Errorf("by its name: %+v", s.Metadata)
			}
			// one it doesn't have isn't searched for on every refresh
			if s := refresh(absent); s.Metadata.Lookups["mangalib"].IsZero() {
				t.Errorf("no note of the search: %+v", s.Metadata)
			}
			before := searches.Load()
			if refresh(absent); searches.Load() != before {
				t.Error("searched again at once for a title it doesn't have")
			}
		})
	}
}
