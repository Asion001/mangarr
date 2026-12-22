package native

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/Asion001/mangarr/internal/modules/source"
	"github.com/Asion001/mangarr/internal/sources/sourcekit"
)

const testToken = "secret-test-token"

// memberSite is a fakeSite hiding its manga from guests.
type memberSite struct {
	*fakeSite
	token   string
	ended   bool
	expires *time.Time
	asGuest int
}

func (s *memberSite) SignInHelp() sourcekit.AccountHelp {
	return sourcekit.AccountHelp{Field: "Token", Secret: true, Steps: []string{"Paste it."}}
}
func (s *memberSite) SignIn(ctx context.Context, pasted string) (sourcekit.SignedIn, error) {
	user, err := s.CheckToken(ctx, pasted)
	return sourcekit.SignedIn{User: user, Token: pasted, ExpiresAt: s.expires}, err
}
func (s *memberSite) CheckToken(_ context.Context, token string) (string, error) {
	if token != testToken || s.ended {
		return "", sourcekit.ErrUnauthorized
	}
	return "reader", nil
}
func (s *memberSite) UseToken(token string) { s.token = token }
func (s *memberSite) Details(ctx context.Context, ref sourcekit.Ref) (sourcekit.Details, error) {
	if s.token != "" && s.ended {
		return sourcekit.Details{}, sourcekit.ErrSignInExpired
	}
	if s.token == "" {
		s.asGuest++
		if ref.URL == "/m/1" {
			return sourcekit.Details{}, sourcekit.ErrNeedsAccount
		}
		return sourcekit.Details{Title: "Open"}, nil
	}
	return s.fakeSite.Details(ctx, ref)
}

func TestSignIn(t *testing.T) {
	ctx := context.Background()
	m, fake := newModule(t, "https://fake.example", nil)
	var logs bytes.Buffer
	m.log = slog.New(slog.NewTextHandler(&logs, nil))
	site := &memberSite{fakeSite: fake}
	m.sites, m.byID["fake"] = []sourcekit.Site{site}, site
	hidden := source.MangaRef{SourceID: "fake", URL: "/m/1"}

	if in := m.SignIns(ctx); len(in) != 1 || in[0].State != source.SignInNone || in[0].Field != "Token" {
		t.Fatalf("before signing in: %+v", in)
	}
	if _, _, err := m.Manga(ctx, hidden, false); !errors.Is(err, source.ErrNeedsAccount) || errors.Is(err, source.ErrNotFound) {
		t.Fatalf("hidden title as a guest: %v", err)
	}
	if _, err := m.SignIn(ctx, "fake", "wrong"); !errors.Is(err, source.ErrUnauthorized) {
		t.Fatalf("wrong token: %v", err)
	}
	if _, err := os.Stat(m.signInsPath()); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("a refused sign-in was written: %v", err)
	}
	in, err := m.SignIn(ctx, "fake", testToken)
	if err != nil || in.State != source.SignInOK || in.User != "reader" || in.CheckedAt == nil {
		t.Fatalf("sign in: %v %+v", err, in)
	}
	if b, _ := json.Marshal(in); strings.Contains(string(b), testToken) {
		t.Fatalf("the answer carries the token: %s", b)
	}
	if st, err := os.Stat(m.signInsPath()); err != nil || st.Mode().Perm() != 0o600 {
		t.Fatalf("the saved sign-in must be private to the server's user: %v %v", err, st.Mode())
	}
	if s := m.Secrets(); len(s) != 1 || s[0] != testToken {
		t.Fatalf("secrets to mask in logs: %v", s)
	}
	if _, _, err := m.Manga(ctx, hidden, false); err != nil {
		t.Fatalf("hidden title signed in: %v", err)
	}

	// a restart keeps it
	site2 := &memberSite{fakeSite: fake}
	again := &Module{log: m.log, sites: []sourcekit.Site{site2}, byID: map[string]sourcekit.Site{"fake": site2}, optionsPath: m.optionsPath}
	again.loadSignIns()
	if site2.token != testToken || again.SignIns(ctx)[0].State != source.SignInOK {
		t.Fatalf("after a restart: %q %+v", site2.token, again.SignIns(ctx))
	}

	// once it ends, what a guest can read is still read, in the same call
	site.ended = true
	if d, _, err := m.Manga(ctx, source.MangaRef{SourceID: "fake", URL: "/m/2"}, false); err != nil || d.Title != "Open" {
		t.Fatalf("an open title when the sign-in ends: %v %+v", err, d)
	}
	st := m.SignIns(ctx)[0]
	if st.State != source.SignInExpired || st.ExpiredAt == nil || st.User != "reader" || site.token != "" || len(m.Secrets()) != 0 {
		t.Fatalf("after it ended: %+v token %q", st, site.token)
	}
	if _, _, err := m.Manga(ctx, hidden, false); !errors.Is(err, source.ErrNeedsAccount) {
		t.Fatalf("hidden title after it ended: %v", err)
	}
	if data, _ := os.ReadFile(m.signInsPath()); strings.Contains(string(data), testToken) {
		t.Fatal("an ended token was kept")
	}

	site.ended = false
	if _, err := m.SignIn(ctx, "fake", testToken); err != nil {
		t.Fatal(err)
	}
	site.ended = true
	if in, err := m.CheckSignIn(ctx, "fake"); err != nil || in.State != source.SignInExpired {
		t.Fatalf("check of an ended sign-in: %v %+v", err, in)
	}
	if in, err := m.SignOut(ctx, "fake"); err != nil || in.State != source.SignInNone || in.User != "" {
		t.Fatalf("sign out: %v %+v", err, in)
	}
	if err := m.Removed(); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(m.signInsPath()); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("deleting the module left the file: %v", err)
	}
	if strings.Contains(logs.String(), testToken) {
		t.Fatalf("the token was logged:\n%s", logs.String())
	}
}

// TestSignInEndsWhenItSaid: the end the site named counts without asking it,
// and one already past isn't taken.
func TestSignInEndsWhenItSaid(t *testing.T) {
	ctx := context.Background()
	m, fake := newModule(t, "https://fake.example", nil)
	past := time.Now().Add(-time.Minute)
	site := &memberSite{fakeSite: fake, expires: &past}
	m.sites, m.byID["fake"] = []sourcekit.Site{site}, site
	if _, err := m.SignIn(ctx, "fake", testToken); !errors.Is(err, source.ErrUnauthorized) {
		t.Fatalf("an ended sign-in was taken: %v", err)
	}
	soon := time.Now().Add(time.Hour)
	site.expires = &soon
	if _, err := m.SignIn(ctx, "fake", testToken); err != nil {
		t.Fatal(err)
	}
	in := m.signIns["fake"]
	in.ExpiresAt = &past
	m.signIns["fake"] = in
	if st := m.SignIns(ctx)[0]; st.State != source.SignInExpired || !st.ExpiredAt.Equal(past) {
		t.Fatalf("past its end: %+v", st)
	}
}
