package api

import (
	"context"
	"errors"
	"net/http"
	"strings"

	"github.com/danielgtaylor/huma/v2"

	"github.com/Asion001/mangarr/internal/access"
	"github.com/Asion001/mangarr/internal/metadataagg"
	"github.com/Asion001/mangarr/internal/model"
	"github.com/Asion001/mangarr/internal/series"
	"github.com/Asion001/mangarr/internal/sourcesearch"
)

// TitlePreviewInput opens a title without adding it: either an exact source
// link, or a title (with its metadata) that is matched at the sources.
type TitlePreviewInput struct {
	Metadata *metadataagg.Ref `json:"metadata,omitempty"`
	Title    string           `json:"title,omitempty" maxLength:"500"`
	// Titles are other names to match at the sources.
	Titles []string `json:"titles,omitempty" maxItems:"20"`
	// Language opens the title in that language only.
	Language string `json:"language,omitempty" maxLength:"20"`
	// PreferredLanguage is looked for first; the other search languages
	// follow when no source has the title in it.
	PreferredLanguage string             `json:"preferredLanguage,omitempty" maxLength:"20"`
	Source            *series.SourceLink `json:"source,omitempty"`
	// DiscoverToken is a popular title's previewToken: it names the source
	// link and the title, so the other fields are ignored.
	DiscoverToken string `json:"discoverToken,omitempty" maxLength:"8192"`
}

type TitlePreview struct {
	SeriesID int64 `json:"seriesId"`
	// InLibrary: the title is already in the library; SeriesID is that series.
	InLibrary bool `json:"inLibrary"`
	Created   bool `json:"created"`
}

func init() { register((*Server).registerPreviews) }

func (s *Server) registerPreviews() {
	huma.Register(s.api, huma.Operation{OperationID: "previews-open", Method: http.MethodPost, Path: "/api/v1/previews", Tags: []string{"Series"},
		Summary: "Open a title without adding it to the library (its chapters stream from the source)"},
		func(ctx context.Context, in *struct{ Body TitlePreviewInput }) (*struct{ Body TitlePreview }, error) {
			b := in.Body
			b.Title = strings.TrimSpace(b.Title)
			link := b.Source
			var info *model.TitleInfo
			if b.DiscoverToken != "" {
				payload, err := s.verifyDiscoverToken(ctx, b.DiscoverToken)
				if err != nil || payload.Purpose != discoverPreviewPurpose {
					return nil, huma.Error410Gone("this list is out of date; reload it")
				}
				if err := s.allowedCatalog(ctx, payload.ModuleID, payload.SourceID); err != nil {
					return nil, err
				}
				link = &series.SourceLink{ModuleID: payload.ModuleID, SourceID: payload.SourceID, URL: payload.URL,
					EngineRef: payload.EngineRef, Title: payload.Title, SourceName: payload.SourceName, Lang: payload.Lang}
				info = s.previewInfo(ctx, payload)
				b.Title, b.Metadata, b.Language = payload.Title, nil, ""
				if info != nil {
					if scope := access.From(ctx).ContentScope(); scope != nil && !scope.AllowsContent(info.AllGenres()) {
						return nil, huma.Error403Forbidden("this title has a genre your group doesn't show")
					}
					b.Metadata = &metadataagg.Ref{ModuleID: info.ModuleID, Provider: info.Provider, ID: info.ID}
				}
			} else if link != nil && !access.From(ctx).Can(access.LibraryAdd) && !access.From(ctx).Can(access.RequestsManage) {
				return nil, huma.Error403Forbidden("only library managers can pick a source")
			}
			if link == nil {
				if b.Title == "" {
					return nil, huma.Error400BadRequest("a title or a source is required")
				}
				m, err := s.findTitle(ctx, b)
				if err != nil {
					return nil, toHTTPError(err)
				}
				if m == nil {
					return nil, huma.Error404NotFound("none of your sources has this title")
				}
				link = &series.SourceLink{ModuleID: m.ModuleID, SourceID: m.SourceID, URL: m.Manga.URL, EngineRef: m.Manga.EngineRef,
					Title: m.Manga.Title, SourceName: m.SourceName, Lang: m.Lang}
			}
			req := series.AddRequest{Metadata: b.Metadata, Title: b.Title, Language: b.Language, Sources: []series.SourceLink{*link}}
			ser, created, err := s.app.Series.Preview(ctx, req)
			var exists series.ExistsError
			if err != nil && info != nil && !errors.As(err, &exists) && ctx.Err() == nil {
				// the provider doesn't answer: open it with what the source has
				req.Metadata = nil
				ser, created, err = s.app.Series.Preview(ctx, req)
			}
			if errors.As(err, &exists) {
				return &struct{ Body TitlePreview }{TitlePreview{SeriesID: exists.SeriesID, InLibrary: true}}, nil
			}
			if err != nil {
				return nil, seriesError(err)
			}
			// fetch the chapter list (again, for a preview opened before)
			if _, err := s.app.Queue.Push(ctx, "RefreshSeries", map[string]any{"seriesId": ser.ID}, "preview"); err != nil {
				return nil, toHTTPError(err)
			}
			return &struct{ Body TitlePreview }{TitlePreview{SeriesID: ser.ID, Created: created}}, nil
		})
}

// findTitle looks for a title at the sources, in its language when one was
// asked for. Nil when none has it.
func (s *Server) findTitle(ctx context.Context, b TitlePreviewInput) (*sourcesearch.QuickCandidate, error) {
	if b.Language == "" {
		return s.app.Search.Find(ctx, b.Title, b.Titles, b.PreferredLanguage)
	}
	res, err := s.app.Search.Quick(ctx, sourcesearch.QuickSearchInput{Query: b.Title, Titles: b.Titles, Lang: b.Language}, sourcesearch.QuickOptions{})
	if err != nil {
		return nil, err
	}
	return res.Match, nil
}
