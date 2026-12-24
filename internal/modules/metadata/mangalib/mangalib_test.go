package mangalib

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"

	"github.com/Asion001/mangarr/internal/model"
	"github.com/Asion001/mangarr/internal/modules/metadata"
)

// Trimmed from the site's own answers.
const (
	listJSON = `{"data":[
	  {"id":41,"name":"Kuroshitsuji","rus_name":"Тёмный дворецкий","eng_name":"Black Butler","slug_url":"41--kuroshitsuji",
	   "cover":{"default":"https://cover.example/41.jpg"},"type":{"id":1,"label":"Манга"},"status":{"id":4,"label":"Приостановлен"},
	   "releaseDate":"2006","rating":{"average":"9.42","votes":93981}},
	  {"id":42,"name":"Unrated","slug_url":"42--unrated","type":{"id":5},"status":{"id":1},"rating":{"average":"0","votes":0}}]}`
	detailsJSON = `{"data":{"id":41,"name":"Kuroshitsuji","rus_name":"Тёмный дворецкий","eng_name":"Black Butler","otherNames":["黒執事","black butler"],
	  "slug_url":"41--kuroshitsuji","cover":{"default":"https://cover.example/41.jpg"},"type":{"id":1},"status":{"id":4},"releaseDate":"2006",
	  "summary":{"type":"doc","content":[{"type":"paragraph","content":[{"type":"text","text":"Граф "},{"type":"text","text":"Фантомхайв."}]},{"type":"paragraph"},{"type":"paragraph","content":[{"type":"text","text":"Дворецкий."}]}]},
	  "genres":[{"id":40,"name":"Детектив"},{"id":999,"name":"Неведомое"}],
	  "rating":{"average":"9.42","votes":93981}}}`
)

func newModule(t *testing.T, h http.HandlerFunc) *Module {
	t.Helper()
	srv := httptest.NewServer(h)
	t.Cleanup(srv.Close)
	return &Module{s: &Settings{Endpoint: srv.URL, UserAgent: "test"}, http: srv.Client()}
}

func TestSearch(t *testing.T) {
	excluded := ""
	m := newModule(t, func(w http.ResponseWriter, r *http.Request) {
		q := r.URL.Query()
		if r.URL.Path != "/api/manga" || q.Get("q") != "butler" || q.Get("site_id[]") != "1" || r.Header.Get("Site-Id") != "1" {
			t.Errorf("request %s %v", r.URL, r.Header)
		}
		excluded = q.Get("genres_exclude[]")
		_, _ = w.Write([]byte(listJSON))
	})
	list, err := m.SearchLanguage(context.Background(), "butler", "ru", 5)
	if err != nil || len(list) != 2 || excluded != "" {
		t.Fatalf("%v %+v excluded=%q", err, list, excluded)
	}
	got := list[0]
	if got.ID != "41--kuroshitsuji" || got.Title != "Тёмный дворецкий" || got.Year != 2006 || got.Status != "hiatus" || got.Format != "manga" {
		t.Errorf("result %+v", got)
	}
	if want := (&model.Rating{Score: 9.42, Max: 10, Votes: 93981}); !reflect.DeepEqual(got.Rating, want) {
		t.Errorf("rating %+v", got.Rating)
	}
	if list[1].Rating != nil {
		t.Errorf("a title nobody rated has %+v", list[1].Rating)
	}
	if list, _ = m.Search(metadata.WithoutAdult(context.Background()), "butler", 1); len(list) != 1 || excluded != "71" {
		t.Errorf("with adult titles hidden: %d results, excluded=%q", len(list), excluded)
	}
}

func TestGet(t *testing.T) {
	m := newModule(t, func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/manga/41--kuroshitsuji":
			_, _ = w.Write([]byte(detailsJSON))
		case "/api/manga/5--hidden/chapters":
			_, _ = w.Write([]byte(`{"data":[]}`))
		case "/api/manga/7--unsure/chapters":
			w.WriteHeader(http.StatusBadRequest)
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	})
	ctx := context.Background()
	got, err := m.Get(ctx, "41--kuroshitsuji")
	if err != nil {
		t.Fatal(err)
	}
	if want := map[string]string{"ru": "Тёмный дворецкий", "en": "Black Butler", "romanized": "Kuroshitsuji"}; !reflect.DeepEqual(got.Titles, want) {
		t.Errorf("titles %v", got.Titles)
	}
	if got.Title != "Black Butler" || got.Description != "Граф Фантомхайв.\n\nДворецкий." || !reflect.DeepEqual(got.Genres, []string{"Detective"}) ||
		!reflect.DeepEqual(got.AltTitles, []string{"Kuroshitsuji", "Тёмный дворецкий", "黒執事"}) ||
		got.Links["MangaLib"] != "https://mangalib.me/ru/manga/41--kuroshitsuji" || got.Rating == nil {
		t.Errorf("details %+v", got)
	}
	// only a removed title loses its link
	if _, err := m.Get(ctx, "6--removed"); !errors.Is(err, metadata.ErrNotFound) {
		t.Errorf("removed: %v", err)
	}
	if _, err := m.Get(ctx, "5--hidden"); !errors.Is(err, ErrHidden) || errors.Is(err, metadata.ErrNotFound) {
		t.Errorf("hidden: %v", err)
	}
	if _, err := m.Get(ctx, "7--unsure"); err == nil || errors.Is(err, metadata.ErrNotFound) {
		t.Errorf("can't tell: %v", err)
	}
	if _, err := m.Get(ctx, "41"); err == nil {
		t.Error("took an id without its slug")
	}
}

type roundTrip func(*http.Request) (*http.Response, error)

func (f roundTrip) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

// TestSignIn: the catalog's account goes to the site's own API, never to
// another endpoint.
func TestSignIn(t *testing.T) {
	sent := ""
	m := &Module{s: &Settings{Endpoint: defaultEndpoint + "/"}, token: func(id string) string {
		if id != sourceID {
			t.Errorf("asked for the account of %q", id)
		}
		return "tok"
	}, http: &http.Client{Transport: roundTrip(func(r *http.Request) (*http.Response, error) {
		sent = r.Header.Get("Authorization")
		rec := httptest.NewRecorder()
		_, _ = rec.WriteString(`{"data":[]}`)
		return rec.Result(), nil
	})}}
	if _, err := m.Search(context.Background(), "x", 1); err != nil || sent != "Bearer tok" || !m.SignedIn() {
		t.Errorf("signed in as %q (%v)", sent, err)
	}
	m.s.Endpoint = "https://elsewhere.example"
	if _, err := m.Search(context.Background(), "x", 1); err != nil || strings.Contains(sent, "tok") || m.SignedIn() {
		t.Errorf("sent %q elsewhere (%v)", sent, err)
	}
}

func TestIDFromSource(t *testing.T) {
	m := &Module{}
	for in, want := range map[string]string{"/41--kuroshitsuji": "41--kuroshitsuji", "https://mangalib.me/ru/manga/41--kuroshitsuji?from=x": "41--kuroshitsuji", "/other": ""} {
		if got := m.IDFromSource(sourceID, in); got != want {
			t.Errorf("%s is %q, want %q", in, got, want)
		}
	}
	if got := m.IDFromSource("1", "/41--kuroshitsuji"); got != "" {
		t.Errorf("another catalog's link gave %q", got)
	}
}
