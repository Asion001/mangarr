package mangadex

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"reflect"
	"slices"
	"strings"
	"testing"

	"github.com/Asion001/mangarr/internal/model"
	"github.com/Asion001/mangarr/internal/modules/metadata"
)

const onePiece = "a1c7c817-4e59-43b7-9365-09675a149a6f"

func newServer(t *testing.T) *httptest.Server {
	t.Helper()
	raw, err := os.ReadFile("testdata/manga.json")
	if err != nil {
		t.Fatal(err)
	}
	return httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("User-Agent") == "" {
			t.Error("no User-Agent")
		}
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/statistics/manga/" + onePiece:
			_, _ = w.Write([]byte(`{"result":"ok","statistics":{"` + onePiece + `":{"follows":9,"rating":{"average":9.1,"bayesian":9.0712,"distribution":{"1":2,"10":40}}}}}`))
			return
		case "/statistics/manga":
			if got := r.URL.Query()["manga[]"]; !slices.Equal(got, []string{onePiece}) {
				t.Errorf("statistics for %v", got)
			}
			_, _ = w.Write([]byte(`{"result":"ok","statistics":{"` + onePiece + `":{"rating":{"average":9.1,"bayesian":9.0712}}}}`))
			return
		}
		if q := r.URL.Query(); !slices.Contains(q["contentRating[]"], "pornographic") || !slices.Contains(q["includes[]"], "cover_art") {
			t.Errorf("query %s", r.URL.RawQuery)
		}
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/manga/" + onePiece:
			_, _ = w.Write(raw)
		case "/manga":
			if r.URL.Query().Get("title") != "One Piece" {
				t.Errorf("searched %q", r.URL.Query().Get("title"))
			}
			body := strings.Replace(string(raw), `"data": {`, `"data": [{`, 1)
			_, _ = w.Write([]byte(strings.TrimSuffix(strings.TrimSpace(body), "}") + "]}"))
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
}

func TestGet(t *testing.T) {
	server := newServer(t)
	defer server.Close()
	m := &Module{s: &Settings{Endpoint: server.URL, UserAgent: "mangarr-test"}, http: server.Client()}
	md, err := m.Get(context.Background(), onePiece)
	if err != nil {
		t.Fatal(err)
	}
	if want := (&model.Rating{Score: 9.07, Max: 10, Votes: 42}); !reflect.DeepEqual(md.Rating, want) {
		t.Errorf("rating %+v", md.Rating)
	}
	if md.Title != "One Piece" || md.Year != 1997 || md.Status != "ongoing" || md.Format != "manga" || md.Country != "JP" {
		t.Fatalf("got %+v", md)
	}
	wantTitles := map[string]string{model.TitleRomanized: "One Piece", model.TitleNative: "ワンピース", "uk": "Ван Піс", "ru": "One Piece. Большой куш", "en": "One Piece"}
	if !reflect.DeepEqual(md.Titles, wantTitles) {
		t.Errorf("titles %v", md.Titles)
	}
	wantIDs := map[string]string{"mangadex": onePiece, "anilist": "30013", "mal": "13", "mangaupdates": "55099564912"}
	if !reflect.DeepEqual(md.ExternalIDs, wantIDs) {
		t.Errorf("ids %v", md.ExternalIDs)
	}
	if !reflect.DeepEqual(md.Genres, []string{"Shounen", "Sci-Fi", "Action", "Comedy"}) || !reflect.DeepEqual(md.Tags, []string{"Monsters", "Animals"}) {
		t.Errorf("genres %v tags %v", md.Genres, md.Tags)
	}
	if len(md.Authors) != 1 || len(md.Artists) != 1 || !strings.HasPrefix(md.CoverURL, coversURL+onePiece+"/") {
		t.Errorf("authors %v artists %v cover %q", md.Authors, md.Artists, md.CoverURL)
	}
	if want := "From Viz:\nAs a child, Monkey D. Luffy was inspired to become a pirate.\n\nNote: won an award."; md.Description != want {
		t.Errorf("description %q", md.Description)
	}

	ru, err := m.GetLanguage(context.Background(), onePiece, "ru")
	if err != nil {
		t.Fatal(err)
	}
	if ru.Title != "One Piece. Большой куш" || ru.Description != "Описание." {
		t.Errorf("ru: %q %q", ru.Title, ru.Description)
	}
	if _, err := m.Get(context.Background(), "00000000-0000-0000-0000-000000000000"); !errors.Is(err, metadata.ErrNotFound) {
		t.Errorf("missing series: %v", err)
	}
	if _, err := m.Get(context.Background(), "30013"); err == nil {
		t.Error("an AniList id passed as a MangaDex one")
	}
}

func TestSearchLanguage(t *testing.T) {
	server := newServer(t)
	defer server.Close()
	m := &Module{s: &Settings{Endpoint: server.URL, UserAgent: "mangarr-test"}, http: server.Client()}
	list, err := m.SearchLanguage(context.Background(), "One Piece", "uk", 5)
	if err != nil {
		t.Fatal(err)
	}
	if len(list) != 1 || list[0].Title != "Ван Піс" {
		t.Fatalf("got %+v", list)
	}
	if list[0].Rating == nil || list[0].Rating.Score != 9.07 {
		t.Errorf("rating %+v", list[0].Rating)
	}
}

func TestCovers(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/cover" || r.URL.Query().Get("manga[]") != onePiece {
			t.Errorf("asked %s", r.URL)
		}
		_, _ = w.Write([]byte(`{"data":[{"attributes":{"fileName":"b.jpg","volume":"110","locale":"ja"}},{"attributes":{"fileName":"a.png","volume":"1","locale":"uk"}},{"attributes":{"fileName":""}}]}`))
	}))
	defer server.Close()
	m := &Module{s: &Settings{Endpoint: server.URL, UserAgent: "mangarr-test"}, http: server.Client()}
	got, err := m.Covers(context.Background(), onePiece)
	if err != nil {
		t.Fatal(err)
	}
	want := []metadata.Cover{{URL: coversURL + onePiece + "/b.jpg", Thumb: coversURL + onePiece + "/b.jpg.256.jpg", Label: "vol. 110"},
		{URL: coversURL + onePiece + "/a.png", Thumb: coversURL + onePiece + "/a.png.256.jpg", Label: "vol. 1 uk"}}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("covers %+v", got)
	}
}

// TestWebPageIsAnOutage: a block or rate-limit page sent as HTTP 200 is a
// retryable outage with a plain message, not a JSON parse error.
func TestWebPageIsAnOutage(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		_, _ = w.Write([]byte("<!DOCTYPE html><html><body>Please wait</body></html>"))
	}))
	defer server.Close()
	m := &Module{s: &Settings{Endpoint: server.URL, UserAgent: "mangarr-test"}, http: server.Client()}
	_, err := m.Covers(context.Background(), onePiece)
	if err == nil || !metadata.Retryable(err) || !strings.Contains(err.Error(), "web page") {
		t.Fatalf("err = %v, want a retryable web-page error", err)
	}
}

// TestBrowserUserAgentIsReplaced: MangaDex sends browser User-Agents to a bot
// check, so a browser string in the settings goes out as mangarr's; and if
// the bot check comes anyway, the error says so.
func TestBrowserUserAgentIsReplaced(t *testing.T) {
	var sent string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/edge/challenge" {
			w.Header().Set("Content-Type", "text/html")
			_, _ = w.Write([]byte("<!doctype html><html></html>"))
			return
		}
		sent = r.Header.Get("User-Agent")
		if strings.HasPrefix(sent, "Mozilla/") || r.URL.Query().Get("challenge") != "" {
			http.Redirect(w, r, "/edge/challenge", http.StatusFound)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"result":"ok","data":[]}`))
	}))
	defer server.Close()
	browser := "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/155.0.0.0 Safari/537.36"
	m := &Module{s: &Settings{Endpoint: server.URL, UserAgent: browser}, http: server.Client()}
	if err := m.Test(context.Background()); err != nil {
		t.Fatalf("test with a browser User-Agent set: %v", err)
	}
	if sent != defaultUserAgent {
		t.Fatalf("sent User-Agent %q, want the default", sent)
	}
	if got := userAgent("my-mirror-client/1.0"); got != "my-mirror-client/1.0" {
		t.Fatalf("a non-browser User-Agent was replaced: %q", got)
	}

	var out map[string]any
	err := m.fetch(context.Background(), "/manga?challenge=1", &out)
	if err == nil || metadata.Retryable(err) || !strings.Contains(err.Error(), "bot check") {
		t.Fatalf("err = %v, want a bot-check error", err)
	}
}
