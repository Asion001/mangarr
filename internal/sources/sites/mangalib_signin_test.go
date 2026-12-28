package sites

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/Asion001/mangarr/internal/sources/sourcekit"
)

const mlToken = "test-token-that-is-long-enough"

// hiddenMangaLib answers as the site does about a title it hides from
// guests: "not found" for the title and its pages, an empty chapter list.
type hiddenMangaLib struct {
	*mangalib
	valid  string // the token the site takes
	reject bool   // answer 401 on every signed-in call
	sent   []string
}

func newHiddenMangaLib(t *testing.T) *hiddenMangaLib {
	t.Helper()
	h := &hiddenMangaLib{valid: mlToken}
	mux := http.NewServeMux()
	auth := func(w http.ResponseWriter, r *http.Request) (in, stop bool) {
		got := r.Header.Get("Authorization")
		h.sent = append(h.sent, r.URL.Path+" "+got)
		if h.reject && got != "" {
			w.WriteHeader(http.StatusUnauthorized)
			return false, true
		}
		return got == "Bearer "+h.valid, false
	}
	hide := func(body, guest string) http.HandlerFunc {
		return func(w http.ResponseWriter, r *http.Request) {
			in, stop := auth(w, r)
			switch {
			case stop:
			case in:
				_, _ = w.Write([]byte(body))
			case guest != "":
				_, _ = w.Write([]byte(guest))
			default:
				w.WriteHeader(http.StatusNotFound)
			}
		}
	}
	mux.HandleFunc("/api/manga/41--kuroshitsuji", hide(mlDetailsJSON, ""))
	mux.HandleFunc("/api/manga/41--kuroshitsuji/chapters", hide(mlChaptersJSON, `{"data":[]}`))
	mux.HandleFunc("/api/manga/41--kuroshitsuji/chapter", hide(mlPagesJSON, ""))
	// hidden from this account too
	mux.HandleFunc("/api/manga/50--banned/chapters", hide(`{"data":[]}`, `{"data":[]}`))
	mux.HandleFunc("/api/constants", func(w http.ResponseWriter, r *http.Request) { _, _ = w.Write([]byte(mlConstantsJSON)) })
	mux.HandleFunc("/api/auth/me", func(w http.ResponseWriter, r *http.Request) {
		if in, _ := auth(w, r); !in {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		_, _ = w.Write([]byte(`{"data":{"id":7,"username":"reader"}}`))
	})
	srv := httptest.NewServer(mux)
	t.Cleanup(srv.Close)
	h.mangalib = &mangalib{c: sourcekit.NewClient(srv.Client()), site: "https://mangalib.example", api: srv.URL, title: "en", server: "main"}
	return h
}

// TestMangaLibHiddenTitle: a hidden title says it needs an account, a removed
// one is still "not found", and signing in opens the hidden one.
func TestMangaLibHiddenTitle(t *testing.T) {
	m, ctx := newHiddenMangaLib(t), context.Background()
	ref := sourcekit.Ref{URL: "/41--kuroshitsuji"}
	page := sourcekit.PageRef{URL: "/41--kuroshitsuji/chapter?number=1&volume=1"}

	if _, err := m.Details(ctx, ref); !errors.Is(err, sourcekit.ErrNeedsAccount) {
		t.Fatalf("details of a hidden title as a guest: %v", err)
	}
	if _, err := m.Pages(ctx, page); !errors.Is(err, sourcekit.ErrNeedsAccount) {
		t.Fatalf("pages of a hidden title as a guest: %v", err)
	}
	var se *sourcekit.StatusError
	if _, err := m.Details(ctx, sourcekit.Ref{URL: "/99--removed"}); errors.Is(err, sourcekit.ErrNeedsAccount) || !errors.As(err, &se) || se.Code != http.StatusNotFound {
		t.Fatalf("a removed title: %v", err)
	}
	for _, s := range m.sent {
		if !strings.HasSuffix(s, " ") {
			t.Fatalf("a guest sent a sign-in: %q", s)
		}
	}

	m.UseToken(mlToken)
	if d, err := m.Details(ctx, ref); err != nil || d.Title != "Black Butler" {
		t.Fatalf("details signed in: %v %+v", err, d)
	}
	if chs, err := m.Chapters(ctx, ref); err != nil || len(chs) != 3 {
		t.Fatalf("chapters signed in: %v %+v", err, chs)
	}
	pages, err := m.Pages(ctx, page)
	if err != nil || len(pages) != 2 {
		t.Fatalf("pages signed in: %v %+v", err, pages)
	}
	// the image servers must never see the sign-in
	for _, p := range pages {
		if strings.Contains(fmt.Sprint(p), mlToken) || p.Headers["Authorization"] != "" {
			t.Fatalf("a page carries the sign-in: %+v", p)
		}
	}
	// signed in, but this account may not see it: not an ended sign-in
	if _, err := m.Details(ctx, sourcekit.Ref{URL: "/50--banned"}); !errors.Is(err, sourcekit.ErrNeedsAccount) {
		t.Fatalf("hidden from the account too: %v", err)
	}

	// the site answers an ended sign-in as it does a guest
	m.valid = "another"
	if _, err := m.Chapters(ctx, ref); !errors.Is(err, sourcekit.ErrSignInExpired) {
		t.Fatalf("a list read with an ended sign-in: %v", err)
	}
	if _, err := m.Details(ctx, sourcekit.Ref{URL: "/98--no-list"}); !errors.Is(err, sourcekit.ErrSignInExpired) {
		t.Fatalf("a title that may be hidden, with an ended sign-in: %v", err)
	}
	if _, err := m.Details(ctx, ref); !errors.Is(err, sourcekit.ErrSignInExpired) {
		t.Fatalf("ended sign-in: %v", err)
	}
	m.reject = true
	if _, err := m.Chapters(ctx, ref); !errors.Is(err, sourcekit.ErrSignInExpired) {
		t.Fatalf("refused sign-in: %v", err)
	}
}

func TestMangaLibSignIn(t *testing.T) {
	m, ctx := newHiddenMangaLib(t), context.Background()
	given := time.Now().Add(-time.Hour).Truncate(time.Second)
	whole := fmt.Sprintf(`{"auth":{"id":7,"username":"old-name"},"token":{"timestamp":%d,"expires_in":7200,"token_type":"Bearer","access_token":%q,"refresh_token":"keep-out"}}`,
		given.UnixMilli(), mlToken)
	for name, pasted := range map[string]string{"whole value": whole, "token": " " + mlToken + "\n", "header": "Bearer " + mlToken} {
		in, err := m.SignIn(ctx, pasted)
		if err != nil || in.Token != mlToken || in.User != "reader" {
			t.Fatalf("%s: %v %+v", name, err, in)
		}
		if name == "whole value" && (in.ExpiresAt == nil || !in.ExpiresAt.Equal(given.Add(2*time.Hour))) {
			t.Fatalf("expires %v, want %v", in.ExpiresAt, given.Add(2*time.Hour))
		}
	}
	if m.currentToken() != "" {
		t.Fatal("checking a sign-in put it to use")
	}
	for _, pasted := range []string{"", "short", "{}", `{"token":`, "two words that are long enough"} {
		if _, err := m.SignIn(ctx, pasted); !errors.Is(err, sourcekit.ErrAccount) {
			t.Errorf("%q: %v", pasted, err)
		}
	}
	if _, err := m.SignIn(ctx, "wrong-token-that-is-long-enough"); !errors.Is(err, sourcekit.ErrUnauthorized) || strings.Contains(err.Error(), "wrong-token") {
		t.Fatalf("a token the site refuses: %v", err)
	}
	// {"exp":1767225600}
	if at := jwtExpiry("e30.eyJleHAiOjE3NjcyMjU2MDB9.sig"); at == nil || at.Unix() != 1767225600 {
		t.Fatalf("jwt expiry %v", at)
	}
}

// TestMangaLibGuestFirst: the account is used only for what the site hides
// from guests.
func TestMangaLibGuestFirst(t *testing.T) {
	const berserk, spinOff, naruto = `{"id":1,"name":"Berserk","slug_url":"1--berserk"}`, `{"id":2,"name":"Berserk Memorial","slug_url":"2--memorial"}`, `{"id":3,"name":"Naruto","rus_name":"Наруто","slug_url":"3--naruto"}`
	var signed []string // the calls made with the account
	guests, broken := 0, false
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		in := r.Header.Get("Authorization") != ""
		if in {
			signed = append(signed, r.URL.Path)
		} else {
			guests++
		}
		body := ""
		switch q := r.URL.Query(); r.URL.Path {
		case "/api/manga":
			body = `{"data":[` + spinOff + `],"meta":{"has_next_page":true}}`
			if q.Get("q") == "наруто" || q.Get("q") == "" {
				body = `{"data":[` + naruto + `]}`
			} else if in {
				body = `{"data":[` + berserk + `,` + spinOff + `]}`
			}
			if in && broken {
				w.WriteHeader(http.StatusForbidden)
				return
			}
		case "/api/latest-updates":
			body = `{"data":[` + naruto + `]}`
		case "/api/constants":
			body = mlConstantsJSON
		case "/api/manga/3--naruto":
			body = mlDetailsJSON
		case "/api/manga/3--naruto/chapters":
			body = mlChaptersJSON
		case "/api/manga/3--naruto/chapter":
			if q.Get("number") == "1" {
				body = mlPagesJSON
			}
		case "/api/manga/4--announced":
			body = mlDetailsJSON
		case "/api/manga/4--announced/chapters":
			body = `{"data":[]}`
		case "/api/auth/me":
			if in {
				body = `{"data":{"username":"reader"}}`
			}
		case "/api/manga/8--bare":
			if in {
				body = mlDetailsJSON
			}
		case "/api/manga/8--bare/chapters":
			if in {
				body = mlChaptersJSON
			}
		case "/api/manga/8--bare/chapter":
			body = mlPagesJSON
		case "/api/manga/1--berserk":
			if in {
				body = mlDetailsJSON
			}
		case "/api/manga/1--berserk/chapters":
			body = `{"data":[]}`
			if in {
				body = mlChaptersJSON
			}
		case "/api/manga/1--berserk/chapter":
			if in && q.Get("number") == "1" {
				body = mlPagesJSON
			}
		}
		if body == "" {
			w.WriteHeader(http.StatusNotFound)
			return
		}
		_, _ = w.Write([]byte(body))
	}))
	defer srv.Close()
	m, ctx := &mangalib{c: sourcekit.NewClient(srv.Client()), site: "https://mangalib.example", api: srv.URL, title: "en", server: "main"}, context.Background()
	m.UseToken(mlToken)
	used := func(what string, want ...string) {
		t.Helper()
		if fmt.Sprint(signed) != fmt.Sprint(want) {
			t.Errorf("%s: the account was used for %v, want %v", what, signed, want)
		}
		signed, guests = nil, 0
	}

	ref := sourcekit.Ref{URL: "/3--naruto"}
	if _, err := m.Details(ctx, ref); err != nil {
		t.Fatal(err)
	}
	if _, err := m.Chapters(ctx, ref); err != nil {
		t.Fatal(err)
	}
	if _, err := m.Pages(ctx, sourcekit.PageRef{URL: "/3--naruto/chapter?number=1&volume=1"}); err != nil {
		t.Fatal(err)
	}
	if _, err := m.Pages(ctx, sourcekit.PageRef{URL: "/3--naruto/chapter?number=9&volume=1"}); err == nil || errors.Is(err, sourcekit.ErrNeedsAccount) {
		t.Errorf("a removed chapter: %v", err)
	}
	if _, err := m.Chapters(ctx, sourcekit.Ref{URL: "/4--announced"}); !errors.Is(err, sourcekit.ErrNotFound) {
		t.Errorf("a title without chapters: %v", err)
	}
	if _, err := m.Popular(ctx, 1); err != nil {
		t.Fatal(err)
	}
	if _, err := m.Latest(ctx, 1); err != nil {
		t.Fatal(err)
	}
	used("titles guests see")

	// a removed title looks hidden until the account has asked, once
	removed := sourcekit.Ref{URL: "/99--removed"}
	for i := range 2 {
		if _, err := m.Details(ctx, removed); !isNotFound(err) {
			t.Errorf("a removed title: %v", err)
		}
		if _, err := m.Chapters(ctx, removed); !isNotFound(err) {
			t.Errorf("a removed title's chapters: %v", err)
		}
		if i == 0 {
			used("a removed title", "/api/manga/99--removed", "/api/manga/99--removed/chapters", "/api/auth/me")
		}
	}
	used("a removed title asked for again")

	// some hidden titles have no chapter list for guests either, but do show
	// them the pages
	bare := sourcekit.Ref{URL: "/8--bare"}
	if d, err := m.Details(ctx, bare); err != nil || d.Title != "Black Butler" {
		t.Fatalf("a hidden title without a list: %v %+v", err, d)
	}
	if chs, err := m.Chapters(ctx, bare); err != nil || len(chs) != 3 {
		t.Fatalf("its chapters: %v %+v", err, chs)
	}
	used("a hidden title without a list", "/api/manga/8--bare", "/api/manga/8--bare/chapters")
	if pages, err := m.Pages(ctx, sourcekit.PageRef{URL: "/8--bare/chapter?number=1&volume=1"}); err != nil || len(pages) != 2 {
		t.Fatalf("its pages: %v %+v", err, pages)
	}
	used("pages guests can read")

	// a hidden title's list can be asked for first: it is empty, not refused
	hidden := sourcekit.Ref{URL: "/1--berserk"}
	if chs, err := m.Chapters(ctx, hidden); err != nil || len(chs) != 3 {
		t.Fatalf("chapters of a hidden title: %v %+v", err, chs)
	}
	used("a hidden title's chapters", "/api/manga/1--berserk/chapters")
	if _, err := m.Details(ctx, hidden); err != nil {
		t.Fatal(err)
	}
	if guests != 0 {
		t.Errorf("asked %d times as a guest for a title known to be hidden", guests)
	}
	used("a hidden title", "/api/manga/1--berserk")
	if _, err := m.Pages(ctx, sourcekit.PageRef{URL: "/1--berserk/chapter?number=9&volume=1"}); err == nil || errors.Is(err, sourcekit.ErrNeedsAccount) || errors.Is(err, sourcekit.ErrSignInExpired) {
		t.Errorf("a removed chapter of a hidden title: %v", err)
	}
	signed = nil

	search := func(q string, page int, want string) {
		t.Helper()
		res, err := m.Search(ctx, q, page)
		var got []string
		for _, x := range res.Mangas {
			got = append(got, x.Title)
		}
		if err != nil || strings.Join(got, ", ") != want {
			t.Errorf("search %q page %d: %v %v, want %s", q, page, err, got, want)
		}
		if q == "Berserk" && !res.HasNext {
			t.Errorf("search %q page %d lost the next page", q, page)
		}
	}
	search("наруто", 1, "Naruto")
	search("", 1, "Naruto")
	search("Berserk", 2, "Berserk Memorial")
	used("searches a guest can answer")
	search("Berserk", 1, "Berserk, Berserk Memorial")
	used("a search that may leave a title out", "/api/manga")
	broken = true
	search("Berserk", 1, "Berserk Memorial")
	m.UseToken("")
	signed = nil
	search("Berserk", 1, "Berserk Memorial")
	used("signed out")
}
