// Package mangalib implements a metadata module backed by the public API of
// MangaLib, a Russian manga site: Russian names and synopses, and the score
// its readers give a title. The site gives no other provider's ids, so
// titles are joined by name, or by the MangaLib source they follow.
package mangalib

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/Asion001/mangarr/internal/genres"
	"github.com/Asion001/mangarr/internal/model"
	"github.com/Asion001/mangarr/internal/modules"
	"github.com/Asion001/mangarr/internal/modules/metadata"
	"github.com/Asion001/mangarr/internal/sources/sourcekit"
	"github.com/Asion001/mangarr/internal/titlematch"
)

const (
	provider         = "mangalib"
	defaultEndpoint  = "https://api.cdnlibs.org"
	defaultUserAgent = "manga-library/1.0" // identifies no one: no project name or link
	siteURL          = "https://mangalib.me"
	// siteID picks MangaLib among the sites sharing the API.
	siteID = "1"
	// eroticaGenre is the site's id of its erotica genre.
	eroticaGenre = 71
)

// sourceID is MangaLib as a catalog, whose links name the title here too and
// whose account reads the titles hidden from guests.
var sourceID = sourcekit.KeiyoushiID("MangaLib", "ru", 1)

type Settings struct {
	Endpoint  string `json:"endpoint" label:"API endpoint" type:"url" order:"1" advanced:"true"`
	UserAgent string `json:"userAgent" label:"User-Agent" order:"2" advanced:"true"`
}

func init() {
	modules.Register(&modules.Implementation{
		Kind:        modules.KindMetadata,
		Name:        provider,
		DisplayName: "MangaLib",
		Description: "Russian manga metadata from MangaLib: the score its readers give, Russian titles, synopsis, genres, cover and status. Titles it hides from guests need the MangaLib catalog signed in (Sources).",
		InfoURL:     siteURL,
		Settings: func() any {
			return &Settings{Endpoint: defaultEndpoint, UserAgent: defaultUserAgent}
		},
		New: func(deps modules.Deps, raw any) (modules.Instance, error) {
			hc := deps.HTTP
			if hc == nil {
				hc = &http.Client{Timeout: 30 * time.Second}
			}
			s := raw.(*Settings)
			if strings.TrimSpace(s.Endpoint) == "" {
				s.Endpoint = defaultEndpoint
			}
			if strings.TrimSpace(s.UserAgent) == "" {
				s.UserAgent = defaultUserAgent
			}
			return &Module{s: s, http: hc, token: deps.SourceToken, interval: time.Second}, nil
		},
	})
}

type Module struct {
	s    *Settings
	http *http.Client
	// token is the sign-in kept for a catalog ("" = none), nil without one.
	token func(sourceID string) string
	// interval keeps calls apart; the site's own extension holds itself to
	// one a second.
	interval time.Duration

	mu   sync.Mutex
	next time.Time
	// backoff pauses calls while MangaLib is down.
	backoff metadata.Backoff
}

type named struct {
	ID   int    `json:"id"`
	Name string `json:"name"`
}

type manga struct {
	Name       string   `json:"name"`
	RusName    string   `json:"rus_name"`
	EngName    string   `json:"eng_name"`
	OtherNames []string `json:"otherNames"`
	SlugURL    string   `json:"slug_url"`
	Cover      struct {
		Default   string `json:"default"`
		Thumbnail string `json:"thumbnail"`
	} `json:"cover"`
	Type struct {
		ID int `json:"id"`
	} `json:"type"`
	Status struct {
		ID int `json:"id"`
	} `json:"status"`
	ReleaseDate string          `json:"releaseDate"`
	Summary     json.RawMessage `json:"summary"`
	Genres      []named         `json:"genres"`
	Rating      struct {
		Average string `json:"average"` // out of 10, as text ("9.42")
		Votes   int    `json:"votes"`
	} `json:"rating"`
}

// ErrHidden means MangaLib has the title but doesn't show it to guests.
var ErrHidden = errors.New("mangalib: shown to signed-in accounts only")

// Test always asks MangaLib, even while calls are paused, so a health check
// or the settings test sees the real state (and a success ends the pause).
func (m *Module) Test(ctx context.Context) error {
	var out json.RawMessage
	err := m.fetch(ctx, "/api/manga", url.Values{"q": {"One Piece"}, "site_id[]": {siteID}}, "", &out)
	m.backoff.Record(err)
	return err
}

func (m *Module) Search(ctx context.Context, q string, limit int) ([]metadata.SeriesMetadata, error) {
	return m.SearchLanguage(ctx, q, "", limit)
}

// SearchLanguage names the results in language when MangaLib has it.
func (m *Module) SearchLanguage(ctx context.Context, q, language string, limit int) ([]metadata.SeriesMetadata, error) {
	if limit <= 0 || limit > 50 {
		limit = 10
	}
	values := url.Values{"q": {q}, "site_id[]": {siteID}, "fields[]": {"rate", "rate_avg", "releaseDate"}}
	if metadata.AdultHidden(ctx) {
		// results don't say their genres, so the site leaves these out
		values.Set("genres_exclude[]", strconv.Itoa(eroticaGenre))
	}
	var out struct {
		Data []manga `json:"data"`
	}
	if err := m.call(ctx, "/api/manga", values, "", &out); err != nil {
		return nil, err
	}
	// Guests aren't told that a title was left out. The account looks only
	// for a person, and only when nothing goes by the name searched for.
	if t := m.account(); t != "" && metadata.AskedByPerson(ctx) && !anyNamed(out.Data, q) {
		guest := out.Data
		out.Data = nil
		if err := m.call(ctx, "/api/manga", values, t, &out); err != nil {
			out.Data = nil // what a guest finds still stands
		}
		for _, x := range guest {
			if !slices.ContainsFunc(out.Data, func(y manga) bool { return y.SlugURL == x.SlugURL }) {
				out.Data = append(out.Data, x)
			}
		}
	}
	res := []metadata.SeriesMetadata{}
	for _, x := range out.Data {
		if x.SlugURL != "" && len(res) < limit {
			res = append(res, convert(x, language))
		}
	}
	return res, nil
}

// anyNamed reports whether a title goes by exactly this name.
func anyNamed(list []manga, name string) bool {
	want := titlematch.Normalize(name)
	return slices.ContainsFunc(list, func(x manga) bool {
		return slices.ContainsFunc([]string{x.Name, x.RusName, x.EngName}, func(n string) bool { return titlematch.Normalize(n) == want })
	})
}

func (m *Module) Get(ctx context.Context, id string) (*metadata.SeriesMetadata, error) {
	return m.GetLanguage(ctx, id, "")
}

// slugRe is a title's address and id here: "<id>--<slug>".
var slugRe = regexp.MustCompile(`^[0-9]+--[^/?#\s]+$`)

func (m *Module) GetLanguage(ctx context.Context, id, language string) (*metadata.SeriesMetadata, error) {
	id = strings.TrimSpace(id)
	if !slugRe.MatchString(id) {
		return nil, fmt.Errorf("invalid MangaLib id %q", id)
	}
	path := "/api/manga/" + url.PathEscape(id)
	var out struct {
		Data manga `json:"data"`
	}
	fields := url.Values{"fields[]": {"eng_name", "otherNames", "summary", "genres", "releaseDate", "rate", "rate_avg"}}
	err := m.call(ctx, path, fields, "", &out)
	if errors.Is(err, metadata.ErrNotFound) {
		// a hidden title answers 404 like a removed one. Most still have a
		// chapter list, which comes back empty; for the others only the
		// account can tell. Saying it is hidden keeps its link.
		var chapters struct {
			Data []json.RawMessage `json:"data"`
		}
		e := m.call(ctx, path+"/chapters", nil, "", &chapters)
		if e != nil && !errors.Is(e, metadata.ErrNotFound) {
			return nil, e // can't tell: not a reason to drop the link
		}
		t := m.account()
		if t != "" {
			err = m.call(ctx, path, fields, t, &out)
		}
		if errors.Is(err, metadata.ErrNotFound) {
			if e == nil {
				return nil, ErrHidden // from this account too
			}
			if t != "" {
				// an ended sign-in gets a guest's answers
				var me json.RawMessage
				if m.call(ctx, "/api/auth/me", nil, t, &me) != nil {
					return nil, ErrHidden
				}
			}
		}
	}
	if err != nil {
		return nil, err
	}
	if out.Data.SlugURL == "" {
		return nil, metadata.ErrNotFound
	}
	md := convert(out.Data, language)
	return &md, nil
}

// LookupExternal only knows MangaLib's own ids, so other providers join it
// by title.
func (m *Module) LookupExternal(ctx context.Context, from, id string) (*metadata.SeriesMetadata, error) {
	if from != provider {
		return nil, metadata.ErrNotFound
	}
	return m.Get(ctx, id)
}

// IDFromSource is the id of the title a MangaLib source link points at.
func (m *Module) IDFromSource(source, mangaURL string) string {
	if source != sourceID {
		return ""
	}
	path, _, _ := strings.Cut(mangaURL, "?")
	for _, part := range strings.Split(path, "/") {
		if slugRe.MatchString(part) {
			return part
		}
	}
	return ""
}

func (m *Module) call(ctx context.Context, path string, q url.Values, token string, out any) error {
	if err := m.backoff.Check(); err != nil {
		return err
	}
	err := m.fetch(ctx, path, q, token, out)
	m.backoff.Record(err)
	return err
}

// pace waits for this call's turn.
func (m *Module) pace(ctx context.Context) error {
	m.mu.Lock()
	at := time.Now()
	if m.next.After(at) {
		at = m.next
	}
	m.next = at.Add(m.interval)
	m.mu.Unlock()
	timer := time.NewTimer(time.Until(at))
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-timer.C:
		return nil
	}
}

func (m *Module) endpoint() string { return strings.TrimRight(strings.TrimSpace(m.s.Endpoint), "/") }

// account is the catalog's sign-in, "" as a guest. It goes to the site's
// own API only, not to another endpoint.
func (m *Module) account() string {
	if m.token == nil || m.endpoint() != defaultEndpoint {
		return ""
	}
	return m.token(sourceID)
}

// fetch reads from the API, as a guest without a token.
func (m *Module) fetch(ctx context.Context, path string, q url.Values, token string, out any) error {
	if err := m.pace(ctx); err != nil {
		return err
	}
	target := m.endpoint() + path
	if len(q) > 0 {
		target += "?" + q.Encode()
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, target, nil)
	if err != nil {
		return err
	}
	req.Header.Set("Accept", "application/json")
	req.Header.Set("User-Agent", m.s.UserAgent)
	req.Header.Set("Site-Id", siteID)
	req.Header.Set("Referer", siteURL+"/")
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	resp, err := m.http.Do(req)
	if err != nil {
		return fmt.Errorf("mangalib: %w", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode == http.StatusNotFound {
		return metadata.ErrNotFound
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return metadata.StatusError(provider, resp)
	}
	if metadata.IsWebPage(resp) {
		return &metadata.ProviderError{Provider: provider, Status: resp.StatusCode, WebPage: true}
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, 8<<20)).Decode(out); err != nil {
		return fmt.Errorf("mangalib: %w", err)
	}
	return nil
}

// convert names the series in the requested language, or in English when
// none is asked for. The site's people and tags are left out: people are
// spelled surname first and tags are Russian only, so next to another
// provider's they would only repeat it.
func convert(x manga, language string) metadata.SeriesMetadata {
	title := firstNonEmpty(x.EngName, x.Name, x.RusName)
	switch strings.ToLower(strings.TrimSpace(language)) {
	case "ru":
		title = firstNonEmpty(x.RusName, x.EngName, x.Name)
	case model.TitleRomanized:
		title = firstNonEmpty(x.Name, x.EngName, x.RusName)
	}
	titles := map[string]string{}
	for k, v := range map[string]string{"ru": x.RusName, "en": x.EngName, model.TitleRomanized: x.Name} {
		if v = strings.TrimSpace(v); v != "" {
			titles[k] = v
		}
	}
	page := siteURL + "/ru/manga/" + x.SlugURL
	out := metadata.SeriesMetadata{
		Provider: provider, ID: x.SlugURL, Title: title, Titles: titles,
		AltTitles:   dedupeExcept(append([]string{x.Name, x.EngName, x.RusName}, x.OtherNames...), title),
		Description: text(x.Summary), Status: status(x.Status.ID), CoverURL: firstNonEmpty(x.Cover.Default, x.Cover.Thumbnail),
		Links: map[string]string{"MangaLib": page}, ExternalIDs: map[string]string{provider: x.SlugURL}, URL: page,
	}
	if len(x.ReleaseDate) >= 4 {
		out.Year, _ = strconv.Atoi(x.ReleaseDate[:4])
	}
	out.Format, out.Country = format(x.Type.ID)
	for _, g := range x.Genres {
		if g.ID == eroticaGenre {
			out.Adult = true
		}
		if genres.Known(g.Name) { // the others have no English name
			out.Genres = append(out.Genres, genres.Name(g.Name))
		}
	}
	if score, err := strconv.ParseFloat(strings.TrimSpace(x.Rating.Average), 64); err == nil && score > 0 {
		out.Rating = &model.Rating{Score: score, Max: 10, Votes: x.Rating.Votes}
	}
	return out
}

func status(id int) string {
	switch id {
	case 1, 3: // 3: announced
		return "ongoing"
	case 2:
		return "completed"
	case 4:
		return "hiatus"
	case 5:
		return "cancelled"
	}
	return "unknown"
}

func format(typeID int) (string, string) {
	switch typeID {
	case 1:
		return "manga", "JP"
	case 5:
		return "manhwa", "KR"
	case 6:
		return "manhua", "CN"
	case 4, 8, 9: // western manga, Russian manga, comics
		return "comic", ""
	}
	return "", ""
}

// text reads a description, sent as a plain string or a rich-text document.
func text(raw json.RawMessage) string {
	var s string
	if json.Unmarshal(raw, &s) == nil {
		return strings.TrimSpace(s)
	}
	var doc node
	if json.Unmarshal(raw, &doc) != nil {
		return ""
	}
	var paragraphs []string
	for _, p := range doc.Content {
		if t := strings.TrimSpace(p.text()); t != "" {
			paragraphs = append(paragraphs, t)
		}
	}
	return strings.Join(paragraphs, "\n\n")
}

type node struct {
	Type    string `json:"type"`
	Text    string `json:"text"`
	Content []node `json:"content"`
}

func (n node) text() string {
	if n.Type == "hardBreak" {
		return "\n"
	}
	var b strings.Builder
	b.WriteString(n.Text)
	for _, c := range n.Content {
		b.WriteString(c.text())
	}
	return b.String()
}

func firstNonEmpty(xs ...string) string {
	for _, x := range xs {
		if x = strings.TrimSpace(x); x != "" {
			return x
		}
	}
	return ""
}

func dedupeExcept(values []string, except string) []string {
	seen := map[string]bool{strings.ToLower(except): true}
	out := []string{}
	for _, v := range values {
		v = strings.TrimSpace(v)
		if key := strings.ToLower(v); key != "" && !seen[key] {
			seen[key] = true
			out = append(out, v)
		}
	}
	return out
}

var (
	_ metadata.ExternalLookup   = (*Module)(nil)
	_ metadata.LanguageSearcher = (*Module)(nil)
	_ metadata.LanguageGetter   = (*Module)(nil)
	_ metadata.SourceLinked     = (*Module)(nil)
)
