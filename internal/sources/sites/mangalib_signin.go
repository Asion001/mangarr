package sites

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"strings"
	"time"
	"unicode"

	"github.com/Asion001/mangarr/internal/sources/sourcekit"
)

// MangaLib hides some titles (18+ mostly, but others too) from guests. Its
// site signs in on a page of its own and keeps the result in the browser's
// local storage under "auth", which is what is pasted here: only the access
// token in it is kept, and it goes to the API as a bearer token.

func (m *mangalib) SignInHelp() sourcekit.AccountHelp {
	return sourcekit.AccountHelp{Field: "Sign-in data", Secret: true, Steps: []string{
		"Sign in at mangalib.me in a computer browser.",
		"Open the developer tools (F12), then Application (Storage in Firefox), then Local Storage, then the site.",
		"Copy the value of auth and paste it here.",
	}}
}

func (m *mangalib) SignIn(ctx context.Context, pasted string) (sourcekit.SignedIn, error) {
	in, err := mangalibAuth(pasted)
	if err != nil {
		return sourcekit.SignedIn{}, err
	}
	user, err := m.CheckToken(ctx, in.Token)
	if err != nil {
		return sourcekit.SignedIn{}, err
	}
	if user != "" {
		in.User = user
	}
	return in, nil
}

// mangalibAuth reads what was pasted: the whole "auth" value, or just the
// token in it.
func mangalibAuth(pasted string) (sourcekit.SignedIn, error) {
	pasted = strings.TrimSpace(pasted)
	bad := fmt.Errorf("%w: paste the whole value of auth from the site's local storage", sourcekit.ErrAccount)
	if !strings.HasPrefix(pasted, "{") {
		token := strings.TrimSpace(strings.TrimPrefix(strings.Trim(pasted, `"`), "Bearer "))
		if len(token) < 20 || strings.ContainsAny(token, " \t\r\n{}\"") {
			return sourcekit.SignedIn{}, bad
		}
		return sourcekit.SignedIn{Token: token, ExpiresAt: jwtExpiry(token)}, nil
	}
	var v struct {
		Auth struct {
			Username string `json:"username"`
		} `json:"auth"`
		Token struct {
			AccessToken string  `json:"access_token"`
			Timestamp   float64 `json:"timestamp"`  // when it was given, in milliseconds
			ExpiresIn   float64 `json:"expires_in"` // seconds from then
		} `json:"token"`
	}
	if err := json.Unmarshal([]byte(pasted), &v); err != nil || strings.TrimSpace(v.Token.AccessToken) == "" {
		return sourcekit.SignedIn{}, bad
	}
	in := sourcekit.SignedIn{User: v.Auth.Username, Token: strings.TrimSpace(v.Token.AccessToken)}
	if v.Token.Timestamp > 0 && v.Token.ExpiresIn > 0 {
		at := time.UnixMilli(int64(v.Token.Timestamp + v.Token.ExpiresIn*1000)).UTC()
		in.ExpiresAt = &at
	} else {
		in.ExpiresAt = jwtExpiry(in.Token)
	}
	return in, nil
}

// jwtExpiry is the end a token names itself, nil when it doesn't.
func jwtExpiry(token string) *time.Time {
	parts := strings.Split(token, ".")
	if len(parts) != 3 {
		return nil
	}
	data, err := base64.RawURLEncoding.DecodeString(strings.TrimRight(parts[1], "="))
	if err != nil {
		return nil
	}
	var claims struct {
		Exp float64 `json:"exp"`
	}
	if json.Unmarshal(data, &claims) != nil || claims.Exp <= 0 {
		return nil
	}
	at := time.Unix(int64(claims.Exp), 0).UTC()
	return &at
}

// CheckToken asks the API who the token is. (Its other calls answer a bad
// token as they answer a guest, so only this one tells.)
func (m *mangalib) CheckToken(ctx context.Context, token string) (string, error) {
	var out struct {
		Data struct {
			Username string `json:"username"`
		} `json:"data"`
	}
	err := m.c.JSON(ctx, m.request("/api/auth/me", nil, token), &out)
	var se *sourcekit.StatusError
	if asStatusError(err, &se) && se.Code == http.StatusUnauthorized {
		return "", sourcekit.ErrUnauthorized
	}
	return out.Data.Username, err
}

func (m *mangalib) UseToken(token string) {
	m.mu.Lock()
	m.token = token
	for slug, seen := range m.hidden {
		if seen.removed { // another account may see it
			delete(m.hidden, slug)
		}
	}
	m.mu.Unlock()
}

func (m *mangalib) currentToken() string {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.token
}

// request builds an API call, signed in when there is a token. A signed-in
// call keeps no cookies, so signing out leaves nothing behind.
func (m *mangalib) request(path string, q url.Values, token string) sourcekit.Request {
	r := sourcekit.Request{URL: m.api + path, Query: q, Headers: m.headers()}
	if token != "" {
		r.Headers["Authorization"] = "Bearer " + token
		r.Private = true
	}
	return r
}

// The account is used as little as possible, so it doesn't stand out to the
// site: everything is read as a guest, and only what the site hides from
// guests is read again with the account.

// mangalibHiddenFor is how long a title is remembered as hidden, and so read
// with the account right away.
const mangalibHiddenFor = 24 * time.Hour

// get reads from the API as a guest.
func (m *mangalib) get(ctx context.Context, path string, q url.Values, out any) error {
	return m.c.JSON(ctx, m.request(path, q, ""), out)
}

// getSigned reads from the API with the account.
func (m *mangalib) getSigned(ctx context.Context, path string, q url.Values, token string, out any) error {
	err := m.c.JSON(ctx, m.request(path, q, token), out)
	var se *sourcekit.StatusError
	if asStatusError(err, &se) && se.Code == http.StatusUnauthorized {
		return sourcekit.ErrSignInExpired
	}
	return err
}

// getTitle reads something of one title: as a guest, or with the account
// when the site hides the title from guests.
func (m *mangalib) getTitle(ctx context.Context, slug, path string, q url.Values, out any) error {
	token := m.currentToken()
	if token != "" && m.knownHidden(slug) {
		return m.getHidden(ctx, slug, path, q, token, out)
	}
	err := m.get(ctx, path, q, out)
	if !isNotFound(err) {
		return err
	}
	if token == "" {
		if m.knownHidden(slug) || m.emptyList(ctx, slug, "") {
			m.setHidden(slug, true)
			return sourcekit.ErrNeedsAccount
		}
		return err
	}
	if !m.hiddenFromGuests(ctx, slug, path == mangalibTitlePath(slug)) {
		return err // removed, or only this chapter is
	}
	return m.getHidden(ctx, slug, path, q, token, out)
}

// getHidden reads something of a title hidden from guests with the account.
func (m *mangalib) getHidden(ctx context.Context, slug, path string, q url.Values, token string, out any) error {
	err := m.getSigned(ctx, path, q, token, out)
	if !isNotFound(err) {
		return err
	}
	hidden := m.emptyList(ctx, slug, token)
	// the site answers an ended sign-in as it does a guest
	if _, e := m.CheckToken(ctx, token); errors.Is(e, sourcekit.ErrUnauthorized) {
		return sourcekit.ErrSignInExpired
	} else if e != nil && !hidden {
		return e // can't tell: not a reason to call the title removed
	}
	if hidden {
		return sourcekit.ErrNeedsAccount
	}
	if !strings.HasSuffix(path, "/chapter") { // the title, not one chapter
		m.setHidden(slug, false)
	}
	return err
}

func mangalibTitlePath(slug string) string { return "/api/manga/" + slug }

// emptyList reports whether a title that answers 404 is surely hidden, not
// removed: most hidden ones still have a chapter list, which comes back empty.
// Some (Berserk) answer 404 there too, as a removed title does, and only the
// account can tell those apart.
func (m *mangalib) emptyList(ctx context.Context, slug, token string) bool {
	var chapters struct {
		Data []json.RawMessage `json:"data"`
	}
	err := m.c.JSON(ctx, m.request("/api/manga/"+slug+"/chapters", nil, token), &chapters)
	return err == nil && len(chapters.Data) == 0
}

// hiddenFromGuests reports whether the account should be asked for a title: a
// guest gets 404 for it, and the account hasn't lately got the same. missing
// says a guest was just told so.
func (m *mangalib) hiddenFromGuests(ctx context.Context, slug string, missing bool) bool {
	m.mu.Lock()
	seen, ok := m.hidden[slug]
	m.mu.Unlock()
	if ok && time.Since(seen.at) < mangalibHiddenFor {
		return !seen.removed
	}
	if !missing {
		var out json.RawMessage
		if !isNotFound(m.get(ctx, mangalibTitlePath(slug), nil, &out)) {
			return false
		}
	}
	m.setHidden(slug, true)
	return true
}

func (m *mangalib) knownHidden(slug string) bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	seen, ok := m.hidden[slug]
	return ok && !seen.removed && time.Since(seen.at) < mangalibHiddenFor
}

// setHidden remembers a title guests get 404 for: hidden from them, or
// removed when the account gets 404 too.
func (m *mangalib) setHidden(slug string, hidden bool) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.hidden == nil {
		m.hidden = map[string]mangalibMissing{}
	}
	m.hidden[slug] = mangalibMissing{at: time.Now(), removed: !hidden}
}

// mangalibMissing is a title guests get 404 for, and when that was seen.
type mangalibMissing struct {
	at      time.Time
	removed bool // the account gets 404 as well
}

// addHidden adds the titles a guest's search leaves out without a word. The
// account searches only when no result goes by the name searched for, and
// only once: its first page, put before the guest's.
func (m *mangalib) addHidden(ctx context.Context, query string, q url.Values, guest mangalibList) (mangalibList, error) {
	token, want := m.currentToken(), plainName(query)
	if token == "" || want == "" {
		return guest, nil
	}
	for _, x := range guest.Data {
		for _, name := range []string{x.Name, x.RusName, x.EngName} {
			if plainName(name) == want {
				return guest, nil
			}
		}
	}
	var all mangalibList
	if err := m.getSigned(ctx, "/api/manga", q, token, &all); err != nil {
		if errors.Is(err, sourcekit.ErrSignInExpired) {
			return guest, err
		}
		return guest, nil // what a guest finds still stands
	}
	seen := map[string]bool{}
	for _, x := range all.Data {
		seen[x.SlugURL] = true
	}
	for _, x := range guest.Data {
		if !seen[x.SlugURL] {
			all.Data = append(all.Data, x)
		}
	}
	all.Meta = guest.Meta // the next pages are the guest's
	return all, nil
}

// plainName is a name's letters and digits, to compare names by.
func plainName(s string) string {
	return strings.Map(func(r rune) rune {
		if unicode.IsLetter(r) || unicode.IsDigit(r) {
			return unicode.ToLower(r)
		}
		return -1
	}, s)
}

func isNotFound(err error) bool {
	var se *sourcekit.StatusError
	return asStatusError(err, &se) && se.Code == http.StatusNotFound
}
