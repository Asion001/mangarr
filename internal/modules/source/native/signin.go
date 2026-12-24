package native

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/Asion001/mangarr/internal/modules/source"
	"github.com/Asion001/mangarr/internal/sources/sourcekit"
)

// signIn is one site's kept sign-in. The file holding them is readable by
// the server's own user only, and nothing in it is ever sent to the browser.
type signIn struct {
	User      string     `json:"user,omitempty"`
	Token     string     `json:"token,omitempty"`
	ExpiresAt *time.Time `json:"expiresAt,omitempty"`
	CheckedAt *time.Time `json:"checkedAt,omitempty"`
	// ExpiredAt is set once the site stopped taking the token, which is
	// dropped then.
	ExpiredAt *time.Time `json:"expiredAt,omitempty"`
}

func (m *Module) signInsPath() string {
	if m.optionsPath == "" {
		return ""
	}
	return strings.TrimSuffix(m.optionsPath, ".json") + "-accounts.json"
}

// loadSignIns hands the kept tokens back to their sites.
func (m *Module) loadSignIns() {
	m.signIns = map[string]signIn{}
	if m.signInsPath() == "" {
		return
	}
	data, err := os.ReadFile(m.signInsPath())
	if err != nil {
		return
	}
	if err := json.Unmarshal(data, &m.signIns); err != nil {
		m.signIns = map[string]signIn{}
		if m.log != nil {
			m.log.Warn("couldn't read the saved source accounts; sign in again", "err", err)
		}
		return
	}
	for id, in := range m.signIns {
		if s, ok := m.byID[id].(sourcekit.SignedInSite); ok && in.Token != "" {
			s.UseToken(in.Token)
		}
	}
}

// saveSignIns writes the kept sign-ins (m.signMu held).
func (m *Module) saveSignIns() error {
	path := m.signInsPath()
	if path == "" {
		return nil
	}
	data, err := json.MarshalIndent(m.signIns, "", "  ")
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o775); err != nil {
		return err
	}
	// a new file every time: CreateTemp makes it private from the start
	tmp, err := os.CreateTemp(filepath.Dir(path), ".accounts-*")
	if err != nil {
		return err
	}
	_, err = tmp.Write(data)
	if e := tmp.Close(); err == nil {
		err = e
	}
	if err == nil {
		err = os.Rename(tmp.Name(), path)
	}
	if err != nil {
		_ = os.Remove(tmp.Name())
	}
	return err
}

// Removed deletes the kept sign-ins along with the module.
func (m *Module) Removed() error {
	if m.signInsPath() == "" {
		return nil
	}
	if err := os.Remove(m.signInsPath()); err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	return nil
}

// Secrets are the kept tokens, for masking logs.
func (m *Module) Secrets() []string {
	m.signMu.Lock()
	defer m.signMu.Unlock()
	var out []string
	for _, in := range m.signIns {
		if in.Token != "" {
			out = append(out, in.Token)
		}
	}
	return out
}

func (m *Module) signInSite(id string) (sourcekit.SignedInSite, sourcekit.Info, error) {
	s, err := m.site(id)
	if err != nil {
		return nil, sourcekit.Info{}, err
	}
	a, ok := s.(sourcekit.SignedInSite)
	if !ok {
		return nil, s.Info(), fmt.Errorf("%w: %s takes no account", source.ErrUnsupported, s.Info().Name)
	}
	return a, s.Info(), nil
}

// resource shows a site's sign-in without its token (m.signMu held).
func (m *Module) signInResource(a sourcekit.SignedInSite, i sourcekit.Info) source.SignIn {
	h, in := a.SignInHelp(), m.signIns[i.ID]
	out := source.SignIn{SourceID: i.ID, Name: i.Name, State: source.SignInNone, User: in.User, ExpiresAt: in.ExpiresAt,
		CheckedAt: in.CheckedAt, ExpiredAt: in.ExpiredAt, Field: h.Field, Steps: h.Steps}
	switch {
	case in.ExpiredAt != nil:
		out.State = source.SignInExpired
	case in.Token != "" && in.ExpiresAt != nil && !in.ExpiresAt.After(time.Now()):
		// nothing has asked the site since: it ended when it said it would
		out.State, out.ExpiredAt = source.SignInExpired, in.ExpiresAt
	case in.Token != "":
		out.State = source.SignInOK
	}
	return out
}

func (m *Module) SignIns(ctx context.Context) []source.SignIn {
	m.signMu.Lock()
	defer m.signMu.Unlock()
	out := []source.SignIn{}
	for _, s := range m.sites {
		if a, ok := s.(sourcekit.SignedInSite); ok {
			out = append(out, m.signInResource(a, s.Info()))
		}
	}
	return out
}

func (m *Module) SignIn(ctx context.Context, sourceID, pasted string) (source.SignIn, error) {
	a, info, err := m.signInSite(sourceID)
	if err != nil {
		return source.SignIn{}, err
	}
	got, err := a.SignIn(ctx, pasted)
	if err != nil {
		return source.SignIn{}, accountError(err)
	}
	now := time.Now().UTC()
	if got.ExpiresAt != nil && !got.ExpiresAt.After(now) {
		return source.SignIn{}, source.ErrUnauthorized
	}
	return m.keep(a, info, &signIn{User: got.User, Token: got.Token, ExpiresAt: got.ExpiresAt, CheckedAt: &now})
}

// keep stores a site's sign-in (nil forgets it) and puts it to use.
func (m *Module) keep(a sourcekit.SignedInSite, info sourcekit.Info, in *signIn) (source.SignIn, error) {
	m.signMu.Lock()
	defer m.signMu.Unlock()
	if m.signIns == nil {
		m.signIns = map[string]signIn{}
	}
	prev, had := m.signIns[info.ID]
	token := ""
	if in == nil {
		delete(m.signIns, info.ID)
	} else {
		m.signIns[info.ID], token = *in, in.Token
	}
	if err := m.saveSignIns(); err != nil {
		delete(m.signIns, info.ID)
		if had {
			m.signIns[info.ID] = prev
		}
		return source.SignIn{}, fmt.Errorf("save the account: %w", err)
	}
	a.UseToken(token)
	return m.signInResource(a, info), nil
}

func (m *Module) CheckSignIn(ctx context.Context, sourceID string) (source.SignIn, error) {
	a, info, err := m.signInSite(sourceID)
	if err != nil {
		return source.SignIn{}, err
	}
	m.signMu.Lock()
	in, now := m.signIns[info.ID], m.signInResource(a, info)
	m.signMu.Unlock()
	if in.Token == "" {
		return now, nil
	}
	user, err := a.CheckToken(ctx, in.Token)
	if errors.Is(err, sourcekit.ErrUnauthorized) {
		m.expire(sourceID, in.Token)
		m.signMu.Lock()
		defer m.signMu.Unlock()
		return m.signInResource(a, info), nil
	}
	if err != nil {
		return source.SignIn{}, err
	}
	at := time.Now().UTC()
	m.signMu.Lock()
	defer m.signMu.Unlock()
	if cur := m.signIns[info.ID]; cur.Token == in.Token { // not replaced meanwhile
		cur.CheckedAt = &at
		if user != "" {
			cur.User = user
		}
		m.signIns[info.ID] = cur
		if err := m.saveSignIns(); err != nil {
			return source.SignIn{}, err
		}
	}
	return m.signInResource(a, info), nil
}

func (m *Module) SignOut(ctx context.Context, sourceID string) (source.SignIn, error) {
	a, info, err := m.signInSite(sourceID)
	if err != nil {
		return source.SignIn{}, err
	}
	return m.keep(a, info, nil)
}

// expire drops a token the site turned away and goes on as a guest. token
// guards against dropping one that has just replaced it.
func (m *Module) expire(sourceID, token string) {
	a, info, err := m.signInSite(sourceID)
	if err != nil {
		return
	}
	m.signMu.Lock()
	defer m.signMu.Unlock()
	in := m.signIns[info.ID]
	if in.Token == "" || in.Token != token {
		return
	}
	now := time.Now().UTC()
	m.signIns[info.ID] = signIn{User: in.User, ExpiredAt: &now}
	a.UseToken("")
	if m.log != nil {
		m.log.Warn("the site no longer takes the saved sign-in; reading it as a guest", "site", info.Name)
	}
	if err := m.saveSignIns(); err != nil && m.log != nil {
		m.log.Warn("couldn't save the source accounts", "err", err)
	}
}

// SourceToken is the token a call to a site is about to use.
func (m *Module) SourceToken(sourceID string) string {
	m.signMu.Lock()
	defer m.signMu.Unlock()
	return m.signIns[sourceID].Token
}

// signed reads from a site with its sign-in. When the site says that has
// ended, it is dropped and the call made once more as a guest, so an old
// sign-in never costs what a guest can read.
func signed[T any](m *Module, sourceID string, call func() (T, error)) (T, error) {
	token := m.SourceToken(sourceID)
	out, err := call()
	if token != "" && errors.Is(err, sourcekit.ErrSignInExpired) {
		m.expire(sourceID, token)
		return call()
	}
	return out, err
}

func accountError(err error) error {
	if errors.Is(err, sourcekit.ErrUnauthorized) {
		return source.ErrUnauthorized
	}
	if errors.Is(err, sourcekit.ErrAccount) {
		return fmt.Errorf("%w%s", source.ErrAccount, strings.TrimPrefix(err.Error(), sourcekit.ErrAccount.Error()))
	}
	return err
}
