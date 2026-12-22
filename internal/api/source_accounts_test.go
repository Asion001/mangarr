package api_test

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/Asion001/mangarr/internal/api"
	"github.com/Asion001/mangarr/internal/model"
	"github.com/Asion001/mangarr/internal/modules/source"
	"github.com/Asion001/mangarr/internal/testutil/fakesource"
)

// TestSourceAccount signs a catalog in and out: the sign-in is never sent
// back, and signing in checks the titles that waited for it.
func TestSourceAccount(t *testing.T) {
	const token = "account-test-token"
	srv, a := newServer(t, true)
	ctx := context.Background()
	sc := fakesource.NewScenario("source-account")
	sc.Sources = []source.SourceInfo{{ID: "A", Name: "Members", DisplayName: "Members (EN)", Lang: "en"}}
	sc.SignInToken = token
	sc.AddManga(&fakesource.Manga{SourceID: "A", URL: "/hidden", Title: "Hidden", NeedsAccount: true,
		Chapters: []fakesource.Chapter{{URL: "/hidden/1", Name: "Chapter 1", Number: 1, Pages: 1}}})
	def := &model.ProviderDefinition{Kind: "source", Implementation: "fake", Name: "Fake", Enabled: true, Settings: map[string]any{"scenario": "source-account"}}
	if err := a.Modules.Create(ctx, def); err != nil {
		t.Fatal(err)
	}
	root := &model.RootFolder{Path: t.TempDir(), CreatedAt: time.Now()}
	if _, err := a.DB.NewInsert().Model(root).Exec(ctx); err != nil {
		t.Fatal(err)
	}
	ser := &model.Series{Title: "Hidden", SortTitle: "hidden", RootFolderID: root.ID, ProfileID: 1, Path: "hidden", Tags: []int64{}, Monitored: true, AddedAt: time.Now(), UpdatedAt: time.Now()}
	if _, err := a.DB.NewInsert().Model(ser).Exec(ctx); err != nil {
		t.Fatal(err)
	}
	later := time.Now().Add(20 * time.Hour).UTC()
	ss := &model.SeriesSource{SeriesID: ser.ID, ModuleID: def.ID, SourceID: "A", MangaURL: "/hidden", SourceName: "Members (EN)", Enabled: true,
		FailKind: model.FailNeedsAccount, LastError: "hidden", NextCheckAt: later, CreatedAt: time.Now()}
	if _, err := a.DB.NewInsert().Model(ss).Exec(ctx); err != nil {
		t.Fatal(err)
	}

	call := func(method, path, body string) (int, string) {
		t.Helper()
		req, _ := http.NewRequest(method, srv.URL+path, strings.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		b, _ := io.ReadAll(resp.Body)
		if strings.Contains(string(b), token) {
			t.Fatalf("%s %s sent the sign-in back: %s", method, path, b)
		}
		return resp.StatusCode, string(b)
	}
	state := func() api.SourceSignIn {
		t.Helper()
		var list []api.SourceSignIn
		_, body := call(http.MethodGet, "/api/v1/sources/accounts", "")
		if err := json.Unmarshal([]byte(body), &list); err != nil || len(list) != 1 || list[0].ModuleID != def.ID {
			t.Fatalf("accounts: %v %s", err, body)
		}
		return list[0]
	}
	var health []api.CatalogHealth
	doJSON(t, http.MethodGet, srv.URL+"/api/v1/catalogs/health", "", &health)
	if len(health) != 1 || health[0].NeedAccount != 1 || health[0].Failing != 0 {
		t.Fatalf("catalog health %+v", health)
	}
	path := fmt.Sprintf("/api/v1/sources/%d/A/account", def.ID)
	if st := state(); st.State != source.SignInNone {
		t.Fatalf("at first %+v", st)
	}
	if code, body := call(http.MethodPut, path, `{"signIn":"wrong"}`); code != http.StatusUnprocessableEntity {
		t.Fatalf("wrong sign-in: %d %s", code, body)
	}
	if code, body := call(http.MethodPut, path, `{"signIn":"`+token+`"}`); code != http.StatusOK {
		t.Fatalf("sign in: %d %s", code, body)
	}
	if st := state(); st.State != source.SignInOK || st.User != "reader" {
		t.Fatalf("signed in %+v", st)
	}
	var got model.SeriesSource
	if err := a.DB.NewSelect().Model(&got).Where("id = ?", ss.ID).Scan(ctx); err != nil {
		t.Fatal(err)
	}
	if got.FailKind != "" || got.LastError != "" || got.NextCheckAt.After(time.Now()) {
		t.Fatalf("the waiting title isn't due: %+v", got)
	}
	if n, err := a.DB.NewSelect().Model((*model.Command)(nil)).Where("name = ?", "RefreshSources").Count(ctx); err != nil || n != 1 {
		t.Fatalf("no check of the due titles was queued: %d %v", n, err)
	}
	if code, _ := call(http.MethodPost, path+"/check", ""); code != http.StatusOK {
		t.Fatalf("check: %d", code)
	}
	if code, _ := call(http.MethodDelete, path, ""); code != http.StatusOK || state().State != source.SignInNone {
		t.Fatalf("sign out: %d %+v", code, state())
	}
}
