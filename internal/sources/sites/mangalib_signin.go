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

// get reads from the API with the account, when there is one.
func (m *mangalib) get(ctx context.Context, path string, q url.Values, out any) error {
	token := m.currentToken()
	err := m.c.JSON(ctx, m.request(path, q, token), out)
	var se *sourcekit.StatusError
	if token != "" && asStatusError(err, &se) && se.Code == http.StatusUnauthorized {
		return sourcekit.ErrSignInExpired
	}
	return err
}

// hidden tells a title the site hides from one it doesn't have. Both answer
// 404, but a hidden title still has a chapter list, which comes back empty.
func (m *mangalib) hidden(ctx context.Context, slug string, err error) error {
	var se *sourcekit.StatusError
	if !asStatusError(err, &se) || se.Code != http.StatusNotFound {
		return err
	}
	token := m.currentToken()
	var chapters struct {
		Data []json.RawMessage `json:"data"`
	}
	if e := m.c.JSON(ctx, m.request("/api/manga/"+slug+"/chapters", nil, token), &chapters); e != nil || len(chapters.Data) > 0 {
		return err
	}
	if token != "" {
		if _, e := m.CheckToken(ctx, token); errors.Is(e, sourcekit.ErrUnauthorized) {
			return sourcekit.ErrSignInExpired
		}
	}
	return sourcekit.ErrNeedsAccount
}
