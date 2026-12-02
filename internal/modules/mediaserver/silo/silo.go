// Package silo matches adaptations using Silo's native catalog API (/api/v2;
// Silo 1.0 answers every /api/v1 route with 410 Gone).
package silo

import (
	"context"
	"errors"
	"net/http"
	"net/url"
	"strconv"
	"sync"

	"github.com/Asion001/mangarr/internal/model"
	"github.com/Asion001/mangarr/internal/modules"
	"github.com/Asion001/mangarr/internal/modules/httpx"
	"github.com/Asion001/mangarr/internal/modules/mediaserver"
)

func init() {
	modules.Register(&modules.Implementation{
		Kind: modules.KindMediaServer, Name: "silo", DisplayName: "Silo",
		Description: "Links anime adaptations to your Silo catalog (title and year matching). Needs Silo 1.0 or later.",
		Settings:    func() any { return &mediaserver.Settings{} },
		New: func(deps modules.Deps, s any) (modules.Instance, error) {
			return &Module{s: *s.(*mediaserver.Settings), http: mediaserver.Client(deps.HTTP)}, nil
		},
	})
}

type Module struct {
	s       mediaserver.Settings
	http    *http.Client
	matches mediaserver.Cache[string]

	mu      sync.Mutex
	profile string // X-Profile-Id for an account key; empty for a profile key
}

type catalogPage struct {
	Items *[]struct {
		ID    string `json:"content_id"`
		Title string `json:"title"`
		Type  string `json:"type"`
		Year  int    `json:"year"`
	} `json:"items"`
	Page *struct {
		NextCursor string `json:"next_cursor"`
		HasMore    bool   `json:"has_more"`
	} `json:"page"`
}

func (m *Module) get(ctx context.Context, path string, q url.Values, profile string, out any) error {
	address := httpx.Join(m.s.URL, path)
	if len(q) > 0 {
		address += "?" + q.Encode()
	}
	headers := map[string]string{"Authorization": "Bearer " + m.s.APIKey}
	if profile != "" {
		headers["X-Profile-Id"] = profile
	}
	return mediaserver.Get(ctx, m.http, address, headers, out)
}

// primaryProfile picks the profile an account key browses as: catalog reads
// are profile scoped, and an account key (unlike a profile key) names one.
func (m *Module) primaryProfile(ctx context.Context) (string, error) {
	var list struct {
		Items []struct {
			ID        string `json:"id"`
			IsPrimary bool   `json:"is_primary"`
		} `json:"items"`
	}
	if err := m.get(ctx, "api/v2/profiles", nil, "", &list); err != nil {
		return "", err
	}
	for _, p := range list.Items {
		if p.IsPrimary {
			return p.ID, nil
		}
	}
	if len(list.Items) > 0 {
		return list.Items[0].ID, nil
	}
	return "", errors.New("Silo account has no profile")
}

func (m *Module) catalog(ctx context.Context, q url.Values) (catalogPage, error) {
	m.mu.Lock()
	profile := m.profile
	m.mu.Unlock()
	var page catalogPage
	err := m.get(ctx, "api/v2/catalog", q, profile, &page)
	var status *mediaserver.StatusError
	if profile == "" && errors.As(err, &status) && status.Code == http.StatusUnprocessableEntity {
		// an account key without X-Profile-Id
		if profile, err = m.primaryProfile(ctx); err != nil {
			return page, err
		}
		m.mu.Lock()
		m.profile = profile
		m.mu.Unlock()
		page = catalogPage{}
		err = m.get(ctx, "api/v2/catalog", q, profile, &page)
	}
	if err == nil && page.Items == nil {
		err = errors.New("invalid Silo catalog response")
	}
	return page, err
}

func (m *Module) Test(ctx context.Context) error {
	_, err := m.catalog(ctx, url.Values{"source": {"query"}, "type": {"movie"}, "limit": {"1"}, "skip_total": {"true"}})
	return err
}

func (m *Module) Find(ctx context.Context, a model.Adaptation) (string, error) {
	return m.matches.Get(ctx, mediaserver.AdaptationKey(a), func(ctx context.Context) (string, error) {
		// Silo's native catalog currently exposes no AniList or MAL provider IDs.
		if a.Year <= 0 || mediaserver.NormalizeTitle(a.Title) == "" {
			return "", nil
		}
		kinds := []string{"movie", "series"}
		switch a.Format {
		case "movie":
			kinds = []string{"movie"}
		case "tv", "tv_short":
			kinds = []string{"series"}
		case "ova", "ona", "special":
		default:
			return "", nil
		}
		var items []mediaserver.Item
		for _, kind := range kinds {
			q := url.Values{"source": {"query"}, "type": {kind}, "q": {a.Title}, "limit": {"100"}, "skip_total": {"true"},
				"year_min": {strconv.Itoa(a.Year)}, "year_max": {strconv.Itoa(a.Year)}}
			for seen := 0; ; {
				if seen >= 10000 {
					return "", errors.New("Silo search exceeds 10000 items")
				}
				page, err := m.catalog(ctx, q)
				if err != nil {
					return "", err
				}
				for _, item := range *page.Items {
					items = append(items, mediaserver.Item{ID: item.ID, Title: item.Title, Year: item.Year, Type: item.Type,
						URL: httpx.Join(m.s.URL, "item/"+url.PathEscape(item.ID))})
				}
				if page.Page == nil || !page.Page.HasMore {
					break
				}
				if len(*page.Items) == 0 || page.Page.NextCursor == "" {
					return "", errors.New("incomplete Silo catalog")
				}
				seen += len(*page.Items)
				q.Set("cursor", page.Page.NextCursor)
			}
		}
		return mediaserver.Match(a, items), nil
	})
}
