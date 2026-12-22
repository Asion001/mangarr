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
