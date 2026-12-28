// Package anilist implements a metadata module backed by the public AniList
// GraphQL API (no API key required).
package anilist

import (
	"bytes"
	"cmp"
	"context"
	"encoding/json"
	"fmt"
	"html"
	"io"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/Asion001/mangarr/internal/model"
	"github.com/Asion001/mangarr/internal/modules"
	"github.com/Asion001/mangarr/internal/modules/metadata"
)

const defaultEndpoint = "https://graphql.anilist.co"

type Settings struct {
	MinTagRank     int    `json:"minTagRank" label:"Minimum tag rank" order:"1" help:"Only AniList tags with at least this relevance (0-100) are imported." advanced:"true"`
	IncludeSpoiler bool   `json:"includeSpoilerTags" label:"Include spoiler tags" order:"2" advanced:"true"`
	Endpoint       string `json:"endpoint" label:"API endpoint" type:"url" order:"3" advanced:"true"`
}

func init() {
	modules.Register(&modules.Implementation{
		Kind:        modules.KindMetadata,
		Name:        "anilist",
		DisplayName: "AniList",
		Description: "Series metadata from AniList: titles, synonyms, synopsis, staff, genres, tags, cover and status.",
		InfoURL:     "https://anilist.co",
		Settings: func() any {
			return &Settings{MinTagRank: 60, Endpoint: defaultEndpoint}
		},
		New: func(deps modules.Deps, s any) (modules.Instance, error) {
			hc := deps.HTTP
			if hc == nil {
				hc = &http.Client{Timeout: 30 * time.Second}
			}
			st := s.(*Settings)
			if st.Endpoint == "" {
				st.Endpoint = defaultEndpoint
			}
			return &Module{s: st, http: hc}, nil
		},
	})
}

type Module struct {
	s    *Settings
	http *http.Client

	mu      sync.Mutex
	lastReq time.Time
	// limit is AniList's requests a minute, from its X-RateLimit-Limit header.
	limit int
	// resume holds every call back after a 429 until AniList's Retry-After.
	resume time.Time
	// backoff pauses calls while AniList is down.
	backoff metadata.Backoff
}

// searchFields is what a search asks for; lookups by id add the relations,
// which would make a whole page of search results far costlier.
const searchFields = `id idMal title { romaji english native userPreferred } synonyms status format countryOfOrigin isAdult
chapters startDate { year } genres tags { name rank isMediaSpoiler } coverImage { extraLarge large }
siteUrl description(asHtml: false) staff(perPage: 8) { edges { role node { name { full } } } }
externalLinks { site url type } averageScore meanScore stats { scoreDistribution { amount } }`

const mediaFields = searchFields + `
relations { edges { relationType node { id idMal type format title { romaji english native userPreferred }
startDate { year } coverImage { extraLarge large } siteUrl } } }`

type media struct {
	Type string `json:"type"`
	// Relations is nil when the query didn't ask for them.
	Relations *struct {
		Edges []struct {
			RelationType string `json:"relationType"`
			Node         *media `json:"node"`
		} `json:"edges"`
	} `json:"relations"`
	// Recommendations is nil when the query didn't ask for them.
	Recommendations *struct {
		Nodes []struct {
			Rating              int    `json:"rating"`
			MediaRecommendation *media `json:"mediaRecommendation"`
		} `json:"nodes"`
	} `json:"recommendations"`
	ID    int `json:"id"`
	IDMal int `json:"idMal"`
	Title struct {
		Romaji        string `json:"romaji"`
		English       string `json:"english"`
		Native        string `json:"native"`
		UserPreferred string `json:"userPreferred"`
	} `json:"title"`
	Synonyms        []string `json:"synonyms"`
	Status          string   `json:"status"`
	Format          string   `json:"format"`
	CountryOfOrigin string   `json:"countryOfOrigin"`
	IsAdult         bool     `json:"isAdult"`
	Chapters        int      `json:"chapters"`
	StartDate       struct {
		Year int `json:"year"`
	} `json:"startDate"`
	Genres []string `json:"genres"`
	Tags   []struct {
		Name      string `json:"name"`
		Rank      int    `json:"rank"`
		IsSpoiler bool   `json:"isMediaSpoiler"`
	} `json:"tags"`
	CoverImage struct {
		ExtraLarge string `json:"extraLarge"`
		Large      string `json:"large"`
	} `json:"coverImage"`
	SiteURL     string `json:"siteUrl"`
	Description string `json:"description"`
	// AverageScore is weighted, and null for titles few people rated;
	// MeanScore is the plain average, which those have too.
	AverageScore int `json:"averageScore"`
	MeanScore    int `json:"meanScore"`
	Stats        struct {
		ScoreDistribution []struct {
			Amount int `json:"amount"`
		} `json:"scoreDistribution"`
	} `json:"stats"`
	Staff struct {
		Edges []struct {
			Role string `json:"role"`
			Node struct {
				Name struct {
					Full string `json:"full"`
				} `json:"name"`
			} `json:"node"`
		} `json:"edges"`
	} `json:"staff"`
	ExternalLinks []struct {
		Site string `json:"site"`
		URL  string `json:"url"`
		Type string `json:"type"`
	} `json:"externalLinks"`
}

func (m *Module) query(ctx context.Context, q string, vars map[string]any, out any) error {
	if err := m.backoff.Check(); err != nil {
		return err
	}
	err := m.send(ctx, q, vars, out)
	m.backoff.Record(err)
	return err
}

// defaultLimit is AniList's rate limit until a response says otherwise. Its
// docs say 90 a minute, but it has long run in a degraded mode of 30.
const defaultLimit = 30

// wait spaces calls to AniList's rate limit and holds them back after a 429.
// Going over it gets every call refused, and calls made while refused stretch
// the wait to a minute.
func (m *Module) wait(ctx context.Context) error {
	for {
		m.mu.Lock()
		limit := m.limit
		if limit <= 0 {
			limit = defaultLimit
		}
		// A little under the limit, so clock skew doesn't tip a minute over it.
		next := m.lastReq.Add(time.Minute / time.Duration(limit) * 11 / 10)
		if m.resume.After(next) {
			next = m.resume
		}
		d := time.Until(next)
		if d <= 0 {
			m.lastReq = time.Now()
			m.mu.Unlock()
			return nil
		}
		m.mu.Unlock()
		// Check again after the wait: another call may have taken the slot,
		// or hit a 429 meanwhile.
		t := time.NewTimer(d)
		select {
		case <-ctx.Done():
			t.Stop()
			return ctx.Err()
		case <-t.C:
		}
	}
}

// observe notes AniList's rate limit headers.
func (m *Module) observe(resp *http.Response) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if n, err := strconv.Atoi(resp.Header.Get("X-RateLimit-Limit")); err == nil && n > 0 {
		m.limit = n
	}
	if resp.StatusCode == http.StatusTooManyRequests {
		retry, _ := strconv.Atoi(resp.Header.Get("Retry-After"))
		if retry <= 0 || retry > 120 {
			retry = 60
		}
		m.resume = time.Now().Add(time.Duration(retry) * time.Second)
	}
}

func (m *Module) send(ctx context.Context, q string, vars map[string]any, out any) error {
	body, _ := json.Marshal(map[string]any{"query": q, "variables": vars})
	for attempt := 0; ; attempt++ {
		if err := m.wait(ctx); err != nil {
			return err
		}
		req, err := http.NewRequestWithContext(ctx, http.MethodPost, m.s.Endpoint, bytes.NewReader(body))
		if err != nil {
			return err
		}
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Accept", "application/json")
		resp, err := m.http.Do(req)
		if err != nil {
			return fmt.Errorf("anilist: %w", err)
		}
		raw, _ := io.ReadAll(io.LimitReader(resp.Body, 8<<20))
		resp.Body.Close()
		m.observe(resp)
		if resp.StatusCode == http.StatusTooManyRequests && attempt < 2 {
			continue
		}
		if resp.StatusCode == http.StatusTooManyRequests || resp.StatusCode >= 500 {
			resp.Body = io.NopCloser(bytes.NewReader(raw))
			return metadata.StatusError("anilist", resp)
		}
		var env struct {
			Data   json.RawMessage `json:"data"`
			Errors []struct {
				Message string `json:"message"`
				Status  int    `json:"status"`
			} `json:"errors"`
		}
		if err := json.Unmarshal(raw, &env); err != nil {
			return fmt.Errorf("anilist: HTTP %d", resp.StatusCode)
		}
		if len(env.Errors) > 0 {
			if env.Errors[0].Status == http.StatusNotFound {
				return metadata.ErrNotFound
			}
			return fmt.Errorf("anilist: %s", env.Errors[0].Message)
		}
		return json.Unmarshal(env.Data, out)
	}
}

// Test always asks AniList, even while calls are paused, so a health check
// or the settings test sees the real state (and a success ends the pause).
func (m *Module) Test(ctx context.Context) error {
	var out json.RawMessage
	err := m.send(ctx, `query ($s: String) { Page(perPage: 1) { media(search: $s, type: MANGA) { id } } }`, map[string]any{"s": "One Piece"}, &out)
	m.backoff.Record(err)
	return err
}

func (m *Module) Search(ctx context.Context, q string, limit int) ([]metadata.SeriesMetadata, error) {
	if limit <= 0 || limit > 25 {
		limit = 10
	}
	var out struct {
		Page struct {
			Media []media `json:"media"`
		} `json:"Page"`
	}
	// isAdult: null (the default) finds both
	vars := map[string]any{"s": q, "n": limit}
	if metadata.AdultHidden(ctx) {
		vars["adult"] = false
	}
	err := m.query(ctx, `query ($s: String, $n: Int, $adult: Boolean) { Page(perPage: $n) { media(search: $s, type: MANGA, sort: SEARCH_MATCH, isAdult: $adult) { `+searchFields+` } } }`,
		vars, &out)
	if err != nil {
		return nil, err
	}
	res := make([]metadata.SeriesMetadata, 0, len(out.Page.Media))
	for _, md := range out.Page.Media {
		res = append(res, m.convert(md))
	}
	return res, nil
}

func (m *Module) Get(ctx context.Context, id string) (*metadata.SeriesMetadata, error) {
	n, err := strconv.Atoi(id)
	if err != nil {
		return nil, fmt.Errorf("invalid AniList id %q", id)
	}
	var out struct {
		Media media `json:"Media"`
	}
	if err := m.query(ctx, `query ($id: Int) { Media(id: $id, type: MANGA) { `+mediaFields+` } }`, map[string]any{"id": n}, &out); err != nil {
		return nil, err
	}
	md := m.convert(out.Media)
	return &md, nil
}

func (m *Module) LookupExternal(ctx context.Context, provider, id string) (*metadata.SeriesMetadata, error) {
	if provider == "anilist" {
		return m.Get(ctx, id)
	}
	if provider != "mal" {
		return nil, metadata.ErrNotFound
	}
	n, err := strconv.Atoi(id)
	if err != nil {
		return nil, metadata.ErrNotFound
	}
	var out struct {
		Media media `json:"Media"`
	}
	if err := m.query(ctx, `query ($id: Int) { Media(idMal: $id, type: MANGA) { `+mediaFields+` } }`, map[string]any{"id": n}, &out); err != nil {
		return nil, err
	}
	md := m.convert(out.Media)
	return &md, nil
}

var (
	htmlTags   = regexp.MustCompile(`(?i)<br\s*/?>`)
	anyTag     = regexp.MustCompile(`<[^>]+>`)
	blankLines = regexp.MustCompile(`\n{3,}`)
)

func cleanDescription(s string) string {
	s = htmlTags.ReplaceAllString(s, "\n")
	s = anyTag.ReplaceAllString(s, "")
	s = html.UnescapeString(s)
	return strings.TrimSpace(blankLines.ReplaceAllString(s, "\n\n"))
}

// title is the English name, else the romaji one; the others go to titles.
func (m *Module) title(md media) string {
	return firstNonEmpty(md.Title.English, md.Title.Romaji, md.Title.UserPreferred)
}

// titles are a media's names by language.
func titles(md media) map[string]string {
	out := map[string]string{}
	for k, v := range map[string]string{"en": md.Title.English, model.TitleRomanized: md.Title.Romaji, model.TitleNative: md.Title.Native} {
		if v = strings.TrimSpace(v); v != "" {
			out[k] = v
		}
	}
	return out
}

func (m *Module) convert(md media) metadata.SeriesMetadata {
	title := m.title(md)
	alt := []string{}
	for _, t := range append([]string{md.Title.English, md.Title.Romaji, md.Title.Native}, md.Synonyms...) {
		if t != "" && t != title {
			alt = append(alt, t)
		}
	}
	out := metadata.SeriesMetadata{
		Provider: "anilist", ID: strconv.Itoa(md.ID), Title: title, AltTitles: dedupe(alt), Titles: titles(md),
		Description: cleanDescription(md.Description), Year: md.StartDate.Year, Genres: md.Genres,
		CoverURL: firstNonEmpty(md.CoverImage.ExtraLarge, md.CoverImage.Large), URL: md.SiteURL,
		Adult: md.IsAdult, TotalChapters: md.Chapters, Country: md.CountryOfOrigin,
		Links:       map[string]string{"AniList": md.SiteURL},
		ExternalIDs: map[string]string{"anilist": strconv.Itoa(md.ID)},
	}
	if score := cmp.Or(md.AverageScore, md.MeanScore); score > 0 {
		votes := 0
		for _, d := range md.Stats.ScoreDistribution {
			votes += d.Amount
		}
		out.Rating = &model.Rating{Score: float64(score), Max: 100, Votes: votes}
	}
	if md.Relations != nil {
		out.Adaptations = adaptations(m, md)
	}
	if md.IDMal > 0 {
		out.ExternalIDs["mal"] = strconv.Itoa(md.IDMal)
		out.Links["MyAnimeList"] = "https://myanimelist.net/manga/" + strconv.Itoa(md.IDMal)
	}
	for _, l := range md.ExternalLinks {
		if l.Type == "INFO" || l.Type == "STREAMING" {
			out.Links[l.Site] = l.URL
		}
	}
	switch md.Status {
	case "RELEASING", "NOT_YET_RELEASED":
		out.Status = "ongoing"
	case "FINISHED":
		out.Status = "completed"
	case "HIATUS":
		out.Status = "hiatus"
	case "CANCELLED":
		out.Status = "cancelled"
	default:
		out.Status = "unknown"
	}
	switch {
	case md.Format == "ONE_SHOT":
		out.Format = "oneshot"
	case md.Format == "NOVEL":
		out.Format = "novel"
	case md.CountryOfOrigin == "KR":
		out.Format = "manhwa"
	case md.CountryOfOrigin == "CN" || md.CountryOfOrigin == "TW":
		out.Format = "manhua"
	default:
		out.Format = "manga"
	}
	for _, t := range md.Tags {
		if t.Rank >= m.s.MinTagRank && (m.s.IncludeSpoiler || !t.IsSpoiler) {
			out.Tags = append(out.Tags, t.Name)
		}
	}
	for _, e := range md.Staff.Edges {
		role := strings.ToLower(e.Role)
		name := e.Node.Name.Full
		if strings.Contains(role, "story") || strings.Contains(role, "original creator") {
			out.Authors = append(out.Authors, name)
		}
		if strings.Contains(role, "art") {
			out.Artists = append(out.Artists, name)
		}
	}
	out.Authors, out.Artists = dedupe(out.Authors), dedupe(out.Artists)
	return out
}

func firstNonEmpty(xs ...string) string {
	for _, x := range xs {
		if strings.TrimSpace(x) != "" {
			return x
		}
	}
	return ""
}

func dedupe(xs []string) []string {
	seen := map[string]bool{}
	out := []string{}
	for _, x := range xs {
		k := strings.ToLower(strings.TrimSpace(x))
		if k != "" && !seen[k] {
			seen[k] = true
			out = append(out, x)
		}
	}
	return out
}

var _ metadata.ExternalLookup = (*Module)(nil)

// adaptations are md's anime adaptations, in AniList's order.
func adaptations(m *Module, md media) []model.Adaptation {
	out := []model.Adaptation{}
	seen := map[int]bool{}
	for _, edge := range md.Relations.Edges {
		anime := edge.Node
		if edge.RelationType != "ADAPTATION" || anime == nil || anime.Type != "ANIME" || anime.ID <= 0 || seen[anime.ID] {
			continue
		}
		switch anime.Format {
		case "TV", "TV_SHORT", "MOVIE", "OVA", "ONA", "SPECIAL":
		default:
			continue
		}
		seen[anime.ID] = true
		id := strconv.Itoa(anime.ID)
		adaptation := model.Adaptation{
			Title: m.title(*anime), Format: strings.ToLower(anime.Format), Year: anime.StartDate.Year,
			CoverURL:    firstNonEmpty(anime.CoverImage.ExtraLarge, anime.CoverImage.Large),
			ExternalIDs: map[string]string{"anilist": id},
			Links:       map[string]string{"AniList": firstNonEmpty(anime.SiteURL, "https://anilist.co/anime/"+id)},
		}
		if anime.IDMal > 0 {
			malID := strconv.Itoa(anime.IDMal)
			adaptation.ExternalIDs["mal"] = malID
			adaptation.Links["MyAnimeList"] = "https://myanimelist.net/anime/" + malID
		}
		out = append(out, adaptation)
	}
	return out
}
