package api_test

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/Asion001/mangarr/internal/api"
	"github.com/Asion001/mangarr/internal/auth"
	"github.com/Asion001/mangarr/internal/model"
	"github.com/Asion001/mangarr/internal/modules/source"
	"github.com/Asion001/mangarr/internal/testutil/fakesource"
)

// Popular titles get a score and facts from the providers after the list is
// shown; someone who can only request opens one as a preview with the token
// the list gave, with its metadata, and titles with genres their group hides
// neither show nor open.
func TestDiscoverInfoAndPreviews(t *testing.T) {
	srv, a := newServer(t, false)
	ctx := t.Context()
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		w.Header().Set("Content-Type", "application/json")
		w.Header().Set("X-RateLimit-Limit", "60000")
		tower := `{"id":11,"type":"MANGA","title":{"english":"Tower of Ash"},"format":"MANGA","status":"RELEASING","startDate":{"year":2020},
"genres":["Action","Drama"],"averageScore":87,"stats":{"scoreDistribution":[{"amount":900}]},"description":"A tower."}`
		gore := `{"id":12,"type":"MANGA","title":{"english":"Splatter"},"format":"MANGA","genres":["Gore"],"averageScore":60,"stats":{"scoreDistribution":[{"amount":900}]}}`
		// the one-shot it began as comes first, under the same name
		oneshot := `{"id":13,"type":"MANGA","title":{"english":"Tower of Ash"},"format":"ONE_SHOT","averageScore":50}`
		media := ""
		switch q := string(body); {
		case strings.Contains(q, "Tower of Ash") || strings.Contains(q, `"id":11`):
			media = tower
			if !strings.Contains(q, `"id":11`) {
				media = oneshot + "," + tower
			}
		case strings.Contains(q, "Splatter") || strings.Contains(q, `"id":12`):
			media = gore
		}
		if strings.Contains(string(body), `"id":1`) {
			_, _ = io.WriteString(w, `{"data":{"Media":`+media+`}}`)
			return
		}
		_, _ = io.WriteString(w, `{"data":{"Page":{"media":[`+media+`]}}}`)
	}))
	defer upstream.Close()
	if err := a.Modules.Create(ctx, &model.ProviderDefinition{Kind: "metadata", Implementation: "anilist", Name: "AniList", Enabled: true,
		Settings: map[string]any{"endpoint": upstream.URL}}); err != nil {
		t.Fatal(err)
	}
	sc := fakesource.NewScenario("discover-info")
	sc.Sources = []source.SourceInfo{{ID: "A", Name: "Alpha", DisplayName: "Alpha (EN)", Lang: "en", SupportsLatest: true}}
	for _, title := range []string{"Tower of Ash", "Splatter", "Unheard Of"} {
		sc.AddManga(&fakesource.Manga{SourceID: "A", URL: "/" + title, Title: title, Status: source.StatusOngoing,
			Chapters: []fakesource.Chapter{{URL: "/1", Name: "Chapter 1", Number: 1, Uploaded: time.Now()}}})
	}
	if err := a.Modules.Create(ctx, &model.ProviderDefinition{Kind: "source", Implementation: "fake", Name: "Fake", Enabled: true,
		Settings: map[string]any{"scenario": "discover-info"}}); err != nil {
		t.Fatal(err)
	}
	rf := &model.RootFolder{Path: t.TempDir(), CreatedAt: time.Now().UTC()}
	if _, err := a.DB.NewInsert().Model(rf).Exec(ctx); err != nil {
		t.Fatal(err)
	}
	if _, err := a.Auth.CreateUser(ctx, auth.NewUser{Username: "boss", Password: "boss-pass-1"}); err != nil {
		t.Fatal(err)
	}
	kids := &model.Group{Name: "Kids", Permissions: []string{"requests.create"}, IncludeTags: []int64{}, ExcludeTags: []int64{},
		BlockedGenres: []string{"gore"}, CreatedAt: time.Now().UTC()}
	if _, err := a.DB.NewInsert().Model(kids).Exec(ctx); err != nil {
		t.Fatal(err)
	}
	if _, err := a.Auth.CreateUser(ctx, auth.NewUser{Username: "kid", Password: "kid-pass-1", GroupID: kids.ID}); err != nil {
		t.Fatal(err)
	}
	kid := caller{t, login(t, srv.URL, "kid", "kid-pass-1"), srv.URL}
	boss := caller{t, login(t, srv.URL, "boss", "boss-pass-1"), srv.URL}

	popular := func(c caller) map[string]api.DiscoverSourceItem {
		t.Helper()
		var page api.DiscoverShelfPage
		if code := c.do("GET", "/api/v1/discover/popular", "", &page); code != 200 {
			t.Fatalf("popular: %d", code)
		}
		out := map[string]api.DiscoverSourceItem{}
		for _, item := range page.Popular {
			out[item.Title] = item
		}
		return out
	}
	first := popular(kid)
	if len(first) != 3 || !first["Tower of Ash"].InfoPending || first["Tower of Ash"].Info != nil {
		t.Fatalf("first list: %+v", first)
	}
	ask := `{"titles":["Tower of Ash","Unheard Of","Not Listed"]}`
	var info api.DiscoverInfo
	if code := kid.do("POST", "/api/v1/discover/info", ask, &info); code != 200 || len(info.Pending) != 2 || len(info.Items) != 0 {
		t.Fatalf("info before the lookups: %d %+v", code, info)
	}
	workCtx, stop := context.WithCancel(ctx)
	defer stop()
	if err := a.TitleInfo.Start(workCtx); err != nil {
		t.Fatal(err)
	}
	for end := time.Now().Add(10 * time.Second); len(info.Pending) > 0 || len(a.TitleInfo.Pending()) > 0; time.Sleep(20 * time.Millisecond) {
		info = api.DiscoverInfo{}
		if code := kid.do("POST", "/api/v1/discover/info", ask, &info); code != 200 || time.Now().After(end) {
			t.Fatalf("info: %d %+v", code, info)
		}
	}
	tower := info.Items["Tower of Ash"]
	if len(info.Items) != 1 || tower.Score == nil || *tower.Score != 8.7 || tower.Year != 2020 || tower.Format != "manga" || tower.Status != "ongoing" || len(tower.Genres) != 2 {
		t.Fatalf("info: %+v", info)
	}
	second := popular(kid)
	if second["Tower of Ash"].Info == nil || second["Tower of Ash"].InfoPending || second["Unheard Of"].Info != nil || second["Unheard Of"].InfoPending {
		t.Fatalf("second list: %+v", second)
	}
	if _, shown := second["Splatter"]; shown || len(popular(boss)) != 3 {
		t.Fatal("a title with a hidden genre is listed for the group, or missing for the admin")
	}

	open := func(c caller, token string, out any) int {
		t.Helper()
		body, _ := json.Marshal(map[string]string{"discoverToken": token})
		return c.do("POST", "/api/v1/previews", string(body), out)
	}
	var opened api.TitlePreview
	if code := open(kid, first["Tower of Ash"].PreviewToken, &opened); code != 200 || !opened.Created || opened.InLibrary {
		t.Fatalf("open a preview: %d %+v", code, opened)
	}
	var ser struct {
		Title    string               `json:"title"`
		Preview  bool                 `json:"preview"`
		Language string               `json:"language"`
		Metadata model.SeriesMetadata `json:"metadata"`
	}
	if code := kid.do("GET", "/api/v1/series/"+strconv.FormatInt(opened.SeriesID, 10), "", &ser); code != 200 || !ser.Preview || ser.Language != "en" ||
		ser.Metadata.ExternalIDs["anilist"] != "11" || ser.Metadata.Ratings["anilist"].Score != 87 {
		t.Fatalf("preview: %d %+v", code, ser)
	}
	if code := open(kid, first["Splatter"].PreviewToken, nil); code != 403 {
		t.Fatalf("open a title with a hidden genre: %d", code)
	}
	if code := open(kid, first["Unheard Of"].PreviewToken, &opened); code != 200 {
		t.Fatalf("open a title no provider has: %d", code)
	}
	_, thumb, _ := strings.Cut(first["Unheard Of"].ThumbnailURL, "token=")
	for name, token := range map[string]string{"tampered": first["Tower of Ash"].PreviewToken + "x", "thumbnail": thumb} {
		if code := open(kid, token, nil); code != 410 {
			t.Fatalf("open with a %s token: %d", name, code)
		}
	}
	if code := kid.do("GET", "/api/v1/discover/thumbnail?token="+first["Unheard Of"].PreviewToken, "", nil); code != 404 {
		t.Fatalf("a preview token used for a thumbnail: %d", code)
	}
}
