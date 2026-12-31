package api

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net/http"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/danielgtaylor/huma/v2"
	"github.com/uptrace/bun"

	"github.com/Asion001/mangarr/internal/catalogs"
	"github.com/Asion001/mangarr/internal/model"
	"github.com/Asion001/mangarr/internal/modules"
	"github.com/Asion001/mangarr/internal/modules/source"
	"github.com/Asion001/mangarr/internal/reading"
	"github.com/Asion001/mangarr/internal/sourcecache"
	"github.com/Asion001/mangarr/internal/titleinfo"
)

func init() { register((*Server).registerDiscover) }

// DiscoverLibraryItem is a local series suggested to the current reader or
// shown because it recently changed.
type DiscoverLibraryItem struct {
	SeriesID       int64     `json:"seriesId"`
	Title          string    `json:"title"`
	Description    string    `json:"description,omitempty"`
	CoverURL       string    `json:"coverUrl"`
	Status         string    `json:"status"`
	Language       string    `json:"language"`
	Genres         []string  `json:"genres"`
	Unread         int       `json:"unread"`
	Books          int       `json:"books"`
	LatestChapter  string    `json:"latestChapter,omitempty"`
	ChangedAt      time.Time `json:"changedAt"`
	Reason         string    `json:"reason,omitempty" enum:"matches-genres,followed,recently-added,recent-update"`
	MatchingGenres []string  `json:"matchingGenres,omitempty"`
	Format         string    `json:"format,omitempty"`
	Year           int       `json:"year,omitempty"`
	AddedAt        time.Time `json:"addedAt"`
	// Score is out of 10; left out when the library shows no scores.
	Score *float64 `json:"score,omitempty"`
}

// DiscoverSourceItem is a popular title from one of the active, prioritized
// catalogs. ThumbnailURL is a signed Mangarr URL, safe for ordinary readers.
type DiscoverSourceItem struct {
	ModuleID         int64  `json:"moduleId"`
	ModuleName       string `json:"moduleName"`
	SourceID         string `json:"sourceId"`
	SourceName       string `json:"sourceName"`
	Language         string `json:"language"`
	Title            string `json:"title"`
	URL              string `json:"url"`
	EngineRef        string `json:"engineRef,omitempty"`
	ThumbnailURL     string `json:"thumbnailUrl,omitempty"`
	ChapterCount     *int   `json:"chapterCount,omitempty"`
	ExistingSeriesID int64  `json:"existingSeriesId,omitempty"`
	// PreviewToken opens this title as a preview (previews-open), also for
	// people who can't pick sources themselves.
	PreviewToken string `json:"previewToken,omitempty"`
	// Info is what a metadata provider says about the title, once known.
	Info *DiscoverTitleInfo `json:"info,omitempty"`
	// InfoPending: the title is being looked up; ask discover-info later.
	InfoPending bool `json:"infoPending,omitempty"`
}

type DiscoverSourceError struct {
	Source string `json:"source"`
	Name   string `json:"name"`
	Error  string `json:"error"`
}

// DiscoverResponse is intentionally useful even when one source is offline.
type DiscoverResponse struct {
	Recommendations []DiscoverLibraryItem `json:"recommendations"`
	Updates         []DiscoverLibraryItem `json:"updates"`
	Popular         []DiscoverSourceItem  `json:"popular"`
	SourceErrors    []DiscoverSourceError `json:"sourceErrors"`
	PopularCached   bool                  `json:"popularCached"`
	GeneratedAt     time.Time             `json:"generatedAt"`
}

type discoverThumbToken struct {
	// Purpose keeps preview tokens apart from thumbnail ones (empty).
	Purpose    string `json:"p,omitempty"`
	Title      string `json:"t,omitempty"`
	SourceName string `json:"n,omitempty"`
	Lang       string `json:"l,omitempty"`
	ModuleID   int64  `json:"m"`
	SourceID   string `json:"s"`
	URL        string `json:"u"`
	EngineRef  string `json:"r,omitempty"`
	Generation int64  `json:"g"`
	Expires    int64  `json:"e"`
}

func discoverTitleKey(value string) string { return titleinfo.Key(value) }

func discoverLibraryItem(info reading.SeriesInfo, score func(model.SeriesMetadata) *float64) DiscoverLibraryItem {
	ser := info.Series
	genres := append([]string{}, ser.Metadata.Genres...)
	return DiscoverLibraryItem{SeriesID: ser.ID, Title: ser.Title, Description: ser.Metadata.Description,
		CoverURL: seriesCoverURL(ser), Status: ser.Status, Language: ser.Language, Genres: genres,
		Unread: info.Unread(), Books: info.Books, ChangedAt: info.LastModified(),
		Format: ser.Metadata.Format, Year: ser.Metadata.Year, AddedAt: ser.AddedAt, Score: score(ser.Metadata)}
}

func (s *Server) discoverLibrary(ctx context.Context, rootFolderID int64, lang string, limit int) ([]DiscoverLibraryItem, []DiscoverLibraryItem, map[string]int64, error) {
	userID, err := s.userOf(ctx)
	if err != nil {
		return nil, nil, nil, err
	}
	all, err := s.app.Reading.AllSeries(ctx, userID, 0)
	if err != nil {
		return nil, nil, nil, err
	}
	filtered := all[:0]
	for _, info := range all {
		if rootFolderID > 0 && info.Series.RootFolderID != rootFolderID {
			continue
		}
		if lang != "" && !strings.EqualFold(info.Series.Language, lang) {
			continue
		}
		filtered = append(filtered, info)
	}
	all = filtered

	existing := map[string]int64{}
	for _, info := range all {
		existing[discoverTitleKey(info.Series.Title)] = info.Series.ID
		for _, title := range info.Series.Metadata.AltTitles {
			if key := discoverTitleKey(title); key != "" {
				existing[key] = info.Series.ID
			}
		}
	}

	scores := s.libraryScores(ctx)
	candidates := discoverRecommendations(all, s.follows(ctx), scores)
	recommendations := make([]DiscoverLibraryItem, 0, min(limit, len(candidates)))
	for _, candidate := range candidates[:min(limit, len(candidates))] {
		recommendations = append(recommendations, candidate.item)
	}

	sort.SliceStable(all, func(i, j int) bool {
		if !all[i].LastModified().Equal(all[j].LastModified()) {
			return all[i].LastModified().After(all[j].LastModified())
		}
		return strings.ToLower(all[i].Series.Title) < strings.ToLower(all[j].Series.Title)
	})
	updates := []DiscoverLibraryItem{}
	for _, info := range all {
		if info.Books == 0 {
			continue
		}
		item := discoverLibraryItem(info, scores)
		item.Reason = "recent-update"
		updates = append(updates, item)
		if len(updates) == limit {
			break
		}
	}
	if err := s.discoverLatestChapters(ctx, updates); err != nil {
		return nil, nil, nil, err
	}
	return recommendations, updates, existing, nil
}

type discoverCandidate struct {
	item  DiscoverLibraryItem
	score int
	added time.Time
}

func discoverRecommendations(all []reading.SeriesInfo, following map[int64]bool, scores func(model.SeriesMetadata) *float64) []discoverCandidate {
	genreWeight := map[string]int{}
	genreDisplay := map[string]string{}
	for _, info := range all {
		if info.Read+info.InProgress == 0 && !following[info.Series.ID] {
			continue
		}
		weight := 1 + min(info.Read+info.InProgress, 5)
		if following[info.Series.ID] {
			weight += 3
		}
		for _, genre := range info.Series.Metadata.Genres {
			key := strings.ToLower(strings.TrimSpace(genre))
			if key != "" {
				genreWeight[key] += weight
				genreDisplay[key] = genre
			}
		}
	}

	candidates := []discoverCandidate{}
	for _, info := range all {
		if info.Books == 0 || info.Read+info.InProgress > 0 {
			continue
		}
		item := discoverLibraryItem(info, scores)
		matches := []string{}
		score := 0
		for _, genre := range info.Series.Metadata.Genres {
			key := strings.ToLower(strings.TrimSpace(genre))
			if genreWeight[key] > 0 {
				score += genreWeight[key]
				matches = append(matches, genreDisplay[key])
			}
		}
		switch {
		case following[info.Series.ID]:
			item.Reason = "followed"
			score += 100
		case score > 0:
			item.Reason = "matches-genres"
			item.MatchingGenres = matches[:min(2, len(matches))]
		default:
			item.Reason = "recently-added"
		}
		candidates = append(candidates, discoverCandidate{item: item, score: score, added: info.Series.AddedAt})
	}
	sort.SliceStable(candidates, func(i, j int) bool {
		if candidates[i].score != candidates[j].score {
			return candidates[i].score > candidates[j].score
		}
		if !candidates[i].added.Equal(candidates[j].added) {
			return candidates[i].added.After(candidates[j].added)
		}
		return strings.ToLower(candidates[i].item.Title) < strings.ToLower(candidates[j].item.Title)
	})
	return candidates
}

func (s *Server) discoverLatestChapters(ctx context.Context, items []DiscoverLibraryItem) error {
	if len(items) == 0 {
		return nil
	}
	ids := make([]int64, 0, len(items))
	for _, item := range items {
		ids = append(ids, item.SeriesID)
	}
	var chapters []model.Chapter
	if err := s.app.DB.NewSelect().Model(&chapters).Column("series_id", "number_key").Where("series_id IN (?)", bun.List(ids)).
		OrderExpr("COALESCE(release_date, updated_at) DESC").OrderExpr("number_sort DESC").Scan(ctx); err != nil {
		return err
	}
	latest := map[int64]string{}
	for _, chapter := range chapters {
		if _, ok := latest[chapter.SeriesID]; !ok {
			latest[chapter.SeriesID] = chapter.NumberKey
		}
	}
	for i := range items {
		items[i].LatestChapter = latest[items[i].SeriesID]
	}
	return nil
}

// discoverStaleFor is how long Discover keeps showing a source's popular
// list after it is due for a refresh.
const discoverStaleFor = 24 * time.Hour

type discoverCatalogResult struct {
	items  []source.Manga
	cached bool
	err    error
}

func (s *Server) discoverPopular(ctx context.Context, rootFolderID int64, lang string, limit int, existing map[string]int64) ([]DiscoverSourceItem, []DiscoverSourceError, bool) {
	targets, catalogErrors := s.app.Catalogs.Select(ctx, catalogs.Filter{RootFolderID: rootFolderID, Scope: catalogs.ScopeActive, Lang: lang})
	if len(targets) > 8 {
		targets = targets[:8]
	}
	results := make([]discoverCatalogResult, len(targets))
	var wg sync.WaitGroup
	sem := make(chan struct{}, 4)
	browseCtx, cancel := context.WithTimeout(ctx, 8*time.Second)
	defer cancel()
	for i, catalog := range targets {
		wg.Add(1)
		go func(index int, catalog catalogs.Catalog) {
			defer wg.Done()
			select {
			case sem <- struct{}{}:
			case <-browseCtx.Done():
				results[index].err = browseCtx.Err()
				return
			}
			defer func() { <-sem }()
			key := sourcecache.BrowseKey(s.app.Catalogs.Generation(), catalog.ModuleID, catalog.ID, "popular", 1)
			// Discover is opened now and then: show the last lists at once
			// and refresh them behind the scenes rather than wait on every
			// source each time
			page, cached, err := sourcecache.DoStale(browseCtx, s.app.SourceCache, key, browseTTL, discoverStaleFor, func(ctx context.Context) (*source.MangaPage, error) {
				provider, _, err := modules.GetAs[source.Latest](s.app.Modules, catalog.ModuleID)
				if err != nil {
					return nil, err
				}
				return provider.Popular(ctx, catalog.ID, 1)
			})
			results[index].cached, results[index].err = cached, err
			if page != nil {
				results[index].items = page.Mangas
			}
		}(i, catalog)
	}
	wg.Wait()

	errs := make([]DiscoverSourceError, 0, len(catalogErrors))
	for _, err := range catalogErrors {
		errs = append(errs, DiscoverSourceError{Source: "catalogs", Name: "Catalogs", Error: err})
	}
	allCached := len(targets) > 0
	seen := map[string]bool{}
	out := []DiscoverSourceItem{}
	for i, catalog := range targets {
		result := results[i]
		allCached = allCached && result.cached
		if result.err != nil {
			errs = append(errs, DiscoverSourceError{Source: catalog.Key(), Name: catalog.DisplayName, Error: result.err.Error()})
			continue
		}
		for _, manga := range result.items {
			key := discoverTitleKey(manga.Title)
			if key == "" || seen[key] {
				continue
			}
			seen[key] = true
			item := s.discoverSourceItem(ctx, catalog, manga, existing[key])
			out = append(out, item)
			if len(out) == limit {
				return out, errs, allCached
			}
		}
	}
	return out, errs, allCached
}

// discoverSourceItem is a catalog's title as a Discover card.
func (s *Server) discoverSourceItem(ctx context.Context, catalog catalogs.Catalog, manga source.Manga, existing int64) DiscoverSourceItem {
	item := DiscoverSourceItem{ModuleID: catalog.ModuleID, ModuleName: catalog.ModuleName, SourceID: catalog.ID,
		SourceName: catalog.DisplayName, Language: catalog.Lang, Title: manga.Title, URL: manga.URL,
		EngineRef: manga.EngineRef, ChapterCount: manga.ChapterCount, ExistingSeriesID: existing}
	token := discoverThumbToken{ModuleID: catalog.ModuleID, SourceID: catalog.ID,
		URL: manga.URL, EngineRef: manga.EngineRef, Generation: s.app.Catalogs.Generation(), Expires: discoverThumbExpiry(time.Now())}
	if manga.ThumbnailURL != "" {
		item.ThumbnailURL = s.signDiscoverThumbnail(ctx, token)
	}
	token.Purpose, token.Title, token.SourceName, token.Lang = discoverPreviewPurpose, manga.Title, catalog.DisplayName, catalog.Lang
	item.PreviewToken = s.signDiscoverToken(ctx, token)
	return item
}

func (s *Server) discoverTokenSecret(ctx context.Context) []byte {
	general, err := s.app.Settings.General(ctx)
	if err != nil {
		return nil
	}
	return []byte(general.APIKey)
}

// discoverThumbExpiry is when a thumbnail link made at now stops working:
// the end of the next UTC day. Every feed load on the same day hands out
// the same link, so a browser or CDN that has the image keeps using it.
func discoverThumbExpiry(now time.Time) int64 {
	const day = 24 * 60 * 60
	return (now.Unix()/day + 2) * day
}

func (s *Server) signDiscoverThumbnail(ctx context.Context, payload discoverThumbToken) string {
	token := s.signDiscoverToken(ctx, payload)
	if token == "" {
		return ""
	}
	return "/api/v1/discover/thumbnail?token=" + token
}

func (s *Server) signDiscoverToken(ctx context.Context, payload discoverThumbToken) string {
	secret := s.discoverTokenSecret(ctx)
	data, err := json.Marshal(payload)
	if err != nil || len(secret) == 0 {
		return ""
	}
	encoded := base64.RawURLEncoding.EncodeToString(data)
	mac := hmac.New(sha256.New, secret)
	_, _ = mac.Write([]byte(encoded))
	signature := base64.RawURLEncoding.EncodeToString(mac.Sum(nil))
	return encoded + "." + signature
}

func (s *Server) verifyDiscoverThumbnail(ctx context.Context, token string) (discoverThumbToken, error) {
	payload, err := s.verifyDiscoverToken(ctx, token)
	if err == nil && payload.Purpose != "" {
		return discoverThumbToken{}, fmt.Errorf("invalid thumbnail token")
	}
	return payload, err
}

func (s *Server) verifyDiscoverToken(ctx context.Context, token string) (discoverThumbToken, error) {
	var payload discoverThumbToken
	encoded, signature, ok := strings.Cut(token, ".")
	if !ok {
		return payload, fmt.Errorf("invalid thumbnail token")
	}
	secret := s.discoverTokenSecret(ctx)
	want, err := base64.RawURLEncoding.DecodeString(signature)
	if err != nil || len(secret) == 0 {
		return payload, fmt.Errorf("invalid thumbnail token")
	}
	mac := hmac.New(sha256.New, secret)
	_, _ = mac.Write([]byte(encoded))
	if !hmac.Equal(want, mac.Sum(nil)) {
		return payload, fmt.Errorf("invalid thumbnail token")
	}
	data, err := base64.RawURLEncoding.DecodeString(encoded)
	if err != nil || json.Unmarshal(data, &payload) != nil || payload.Expires < time.Now().Unix() || payload.Generation != s.app.Catalogs.Generation() {
		return discoverThumbToken{}, fmt.Errorf("expired thumbnail token")
	}
	return payload, nil
}

func (s *Server) registerDiscover() {
	tags := []string{"Discover"}
	huma.Register(s.api, huma.Operation{OperationID: "discover", Method: http.MethodGet, Path: "/api/v1/discover", Tags: tags,
		Summary: "Personal recommendations, recent library updates and popular titles from prioritized sources"},
		func(ctx context.Context, in *struct {
			RootFolderID int64  `query:"rootFolderId"`
			Lang         string `query:"lang"`
			Limit        int    `query:"limit" default:"18" minimum:"1" maximum:"50"`
		}) (*struct{ Body DiscoverResponse }, error) {
			recommendations, updates, existing, err := s.discoverLibrary(ctx, in.RootFolderID, strings.TrimSpace(strings.ToLower(in.Lang)), in.Limit)
			if err != nil {
				return nil, toHTTPError(err)
			}
			popular, sourceErrors, cached := s.discoverPopular(ctx, in.RootFolderID, strings.TrimSpace(strings.ToLower(in.Lang)), in.Limit, existing)
			popular = s.addTitleInfo(ctx, popular)
			return &struct{ Body DiscoverResponse }{DiscoverResponse{Recommendations: recommendations, Updates: updates,
				Popular: popular, SourceErrors: sourceErrors, PopularCached: cached, GeneratedAt: time.Now().UTC()}}, nil
		})

	huma.Register(s.api, huma.Operation{OperationID: "discover-thumbnail", Method: http.MethodGet, Path: "/api/v1/discover/thumbnail", Tags: tags,
		Summary: "A signed thumbnail returned by the discover feed (the token is the permission: no login, and a CDN may cache it)"},
		func(ctx context.Context, in *struct {
			Token string `query:"token" minLength:"1"`
		}) (*imageOutput, error) {
			payload, err := s.verifyDiscoverThumbnail(ctx, in.Token)
			if err != nil {
				return nil, huma.Error404NotFound(err.Error())
			}
			if err := s.allowedCatalog(ctx, payload.ModuleID, payload.SourceID); err != nil {
				return nil, err
			}
			// a catalog's own picture behind a link that expires: anyone may
			// keep it, until the link does
			left := time.Until(time.Unix(payload.Expires, 0))
			return s.sourceThumbnail(ctx, payload.ModuleID, source.MangaRef{SourceID: payload.SourceID, URL: payload.URL, EngineRef: payload.EngineRef},
				func(d time.Duration) string { return cachePublic(min(d, left)) })
		})
}
