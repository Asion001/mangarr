package api_test

import (
	"encoding/json"
	"testing"
	"time"

	"github.com/Asion001/mangarr/internal/api"
	"github.com/Asion001/mangarr/internal/catalogs"
	"github.com/Asion001/mangarr/internal/model"
	"github.com/Asion001/mangarr/internal/modules/source"
	"github.com/Asion001/mangarr/internal/settings"
	"github.com/Asion001/mangarr/internal/testutil/fakesource"
)

// A title is looked for at each language's own sources by any of its names,
// the preferred language's first, and then at the other catalogs.
func TestPreviewFindsATitleAtTheSources(t *testing.T) {
	srv, a := newServer(t, true)
	ctx := t.Context()
	sc := fakesource.NewScenario("preview-find")
	sc.Sources = []source.SourceInfo{{ID: "en", Name: "Alpha", Lang: "en"}, {ID: "ru", Name: "Beta", Lang: "ru"}, {ID: "rest", Name: "Gamma", Lang: "en"}}
	add := func(src, title string) {
		sc.AddManga(&fakesource.Manga{SourceID: src, URL: "/" + title, Title: title, Status: source.StatusOngoing,
			Chapters: []fakesource.Chapter{{URL: "/1", Name: "Chapter 1", Number: 1, Uploaded: time.Now()}}})
	}
	add("en", "Tower of Ash")
	add("ru", "Tower of Ash")
	add("en", "Tsukiyo no Niwa")
	add("rest", "Paper Comet")
	def := &model.ProviderDefinition{Kind: "source", Implementation: "fake", Name: "Fake", Enabled: true, Settings: map[string]any{"scenario": "preview-find"}}
	if err := a.Modules.Create(ctx, def); err != nil {
		t.Fatal(err)
	}
	if _, err := a.DB.NewInsert().Model(&model.RootFolder{Path: t.TempDir(), CreatedAt: time.Now().UTC()}).Exec(ctx); err != nil {
		t.Fatal(err)
	}
	st, err := a.Settings.Sources(ctx)
	if err != nil {
		t.Fatal(err)
	}
	st.DefaultLanguages = []string{"en", "ru"}
	st.LanguageDefaults = []settings.LanguageDefault{{Language: "en", Sources: []string{catalogs.Key(def.ID, "en")}}, {Language: "ru", Sources: []string{catalogs.Key(def.ID, "ru")}}}
	if err := a.Settings.Set(ctx, settings.KeySources, st); err != nil {
		t.Fatal(err)
	}
	c := caller{t, srv.Client(), srv.URL}
	for _, tc := range []struct {
		name, title, preferred string
		names                  []string
		code                   int
		source                 string
	}{
		{"first language", "Tower of Ash", "", nil, 200, "en"},
		{"preferred language", "Tower of Ash", "ru", nil, 200, "ru"},
		{"not in the preferred language, under another name", "Moonlit Garden", "ru", []string{"月夜の庭", "Tsukiyo no Niwa"}, 200, "en"},
		{"only at another catalog", "Paper Comet", "ru", nil, 200, "rest"},
		{"nowhere", "Unheard Of", "", []string{"Nobody Knows"}, 404, ""},
	} {
		body, _ := json.Marshal(map[string]any{"title": tc.title, "titles": tc.names, "preferredLanguage": tc.preferred})
		var out api.TitlePreview
		if code := c.do("POST", "/api/v1/previews", string(body), &out); code != tc.code {
			t.Fatalf("%s: status %d", tc.name, code)
		}
		if tc.code != 200 {
			continue
		}
		var link model.SeriesSource
		if err := a.DB.NewSelect().Model(&link).Where("series_id = ?", out.SeriesID).Scan(ctx); err != nil || link.SourceID != tc.source {
			t.Fatalf("%s: from %q, want %q (%v)", tc.name, link.SourceID, tc.source, err)
		}
	}
}
