package api

import (
	"context"
	"math"
	"net/http"
	"time"

	"github.com/danielgtaylor/huma/v2"

	"github.com/Asion001/mangarr/internal/access"
	"github.com/Asion001/mangarr/internal/model"
	"github.com/Asion001/mangarr/internal/titleinfo"
)

func init() { register((*Server).registerDiscoverInfo) }

// discoverPreviewPurpose marks the tokens that open a title as a preview.
const discoverPreviewPurpose = "preview"

// previewLookupTime is how long opening a preview waits for the providers
// when nothing is known about the title yet.
const previewLookupTime = 8 * time.Second

// DiscoverTitleInfo is what a metadata provider says about a popular title.
type DiscoverTitleInfo struct {
	Format string   `json:"format,omitempty"`
	Year   int      `json:"year,omitempty"`
	Status string   `json:"status,omitempty"`
	Genres []string `json:"genres"`
	// Score is out of 10; left out when the library shows no scores.
	Score *float64 `json:"score,omitempty"`
}

type DiscoverInfoInput struct {
	Titles []string `json:"titles" maxItems:"100"`
}

type DiscoverInfo struct {
	// Items are the titles something is known about, by the name asked for.
	Items map[string]DiscoverTitleInfo `json:"items"`
	// Pending are the titles still being looked up.
	Pending []string `json:"pending"`
}

func (s *Server) registerDiscoverInfo() {
	huma.Register(s.api, huma.Operation{OperationID: "discover-info", Method: http.MethodPost, Path: "/api/v1/discover/info", Tags: []string{"Discover"},
		Summary:     "Scores and facts found so far for popular titles",
		Description: "Popular titles are looked up at the metadata providers in the background after Discover lists them. Ask again while pending isn't empty; asking doesn't start a lookup."},
		func(ctx context.Context, in *struct{ Body DiscoverInfoInput }) (*struct{ Body DiscoverInfo }, error) {
			// pending first: a title found in between is then in known
			pending := s.app.TitleInfo.Pending()
			known, err := s.app.TitleInfo.Known(ctx, in.Body.Titles)
			if err != nil {
				return nil, toHTTPError(err)
			}
			show := s.titleInfoView(ctx)
			out := DiscoverInfo{Items: map[string]DiscoverTitleInfo{}, Pending: []string{}}
			for _, name := range in.Body.Titles {
				key := discoverTitleKey(name)
				if view := show(known[key]); view != nil {
					out.Items[name] = *view
				} else if _, ok := known[key]; !ok && pending[key] {
					out.Pending = append(out.Pending, name)
				}
			}
			return &struct{ Body DiscoverInfo }{out}, nil
		})
}

// titleInfoView turns remembered facts into what the caller is shown: nil
// for adult titles while those are hidden.
func (s *Server) titleInfoView(ctx context.Context) func(*model.TitleInfo) *DiscoverTitleInfo {
	order, on := s.scoreOrder(ctx)
	hideAdult := s.app.Metadata.AdultHidden(ctx)
	return func(info *model.TitleInfo) *DiscoverTitleInfo {
		if info == nil || (info.Adult && hideAdult) {
			return nil
		}
		out := &DiscoverTitleInfo{Format: info.Format, Year: info.Year, Status: info.Status, Genres: append([]string{}, info.Genres...)}
		if on && info.Rating != nil {
			md := model.SeriesMetadata{Ratings: map[string]model.Rating{info.Provider: *info.Rating}}
			if score, ok := md.Score(order); ok {
				score = math.Round(score*10) / 10
				out.Score = &score
			}
		}
		return out
	}
}

// addTitleInfo adds what is known about the titles, queues the others, and
// leaves out titles with a genre the caller's group hides.
func (s *Server) addTitleInfo(ctx context.Context, items []DiscoverSourceItem) []DiscoverSourceItem {
	titles := make([]titleinfo.Title, len(items))
	for i, item := range items {
		titles[i] = titleinfo.Title{Name: item.Title, SourceID: item.SourceID, URL: item.URL}
	}
	names := make([]string, len(items))
	for i, item := range items {
		names[i] = item.Title
	}
	_, err := s.app.TitleInfo.Want(ctx, titles)
	// pending first: a title found in between is then in known
	pending := s.app.TitleInfo.Pending()
	var known map[string]*model.TitleInfo
	if err == nil {
		known, err = s.app.TitleInfo.Known(ctx, names)
	}
	if err != nil {
		s.app.Log.Warn("titles' info", "err", err)
		return items
	}
	show, scope := s.titleInfoView(ctx), access.From(ctx).ContentScope()
	out := make([]DiscoverSourceItem, 0, len(items))
	for _, item := range items {
		key := discoverTitleKey(item.Title)
		info, found := known[key]
		if info != nil && scope != nil && !scope.AllowsContent(info.AllGenres()) {
			continue
		}
		item.Info, item.InfoPending = show(info), !found && pending[key]
		out = append(out, item)
	}
	return out
}

// previewInfo is what the providers know about the title a token opens; it
// looks the title up when nobody has yet.
func (s *Server) previewInfo(ctx context.Context, t discoverThumbToken) *model.TitleInfo {
	ctx, cancel := context.WithTimeout(ctx, previewLookupTime)
	defer cancel()
	info, err := s.app.TitleInfo.Find(ctx, titleinfo.Title{Name: t.Title, SourceID: t.SourceID, URL: t.URL})
	if err != nil {
		s.app.Log.Debug("title lookup for a preview", "title", t.Title, "err", err)
		return nil
	}
	if info != nil && info.Adult && s.app.Metadata.AdultHidden(ctx) {
		return nil
	}
	return info
}
