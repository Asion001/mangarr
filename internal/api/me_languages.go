package api

import (
	"context"
	"net/http"
	"slices"

	"github.com/danielgtaylor/huma/v2"

	"github.com/Asion001/mangarr/internal/access"
	"github.com/Asion001/mangarr/internal/library"
	"github.com/Asion001/mangarr/internal/model"
)

func init() { register((*Server).registerMyLanguages) }

// MyLanguages are the edition languages someone reads: one list for every
// library, or one per library. Other languages are hidden for them.
type MyLanguages struct {
	PerLibrary bool `json:"perLibrary"`
	// Languages in order, most wanted first (empty: all of them).
	Languages []string `json:"languages"`
	// Libraries are the ones they see, with their own picks there.
	Libraries []MyLibraryLanguages `json:"libraries"`
	// SeesAll is set for admins and people who edit the library: they see
	// every language whatever they pick; the order still serves reading apps.
	SeesAll bool `json:"seesAll,omitempty" readOnly:"true"`
}

// MyLibraryLanguages is one library someone sees.
type MyLibraryLanguages struct {
	ID   int64  `json:"id"`
	Name string `json:"name,omitempty" readOnly:"true"`
	// Available are the languages its titles are in that they may see.
	Available []LanguageCount `json:"available,omitempty" readOnly:"true"`
	// Languages are their picks in it (empty: all of them).
	Languages []string `json:"languages"`
}

func (s *Server) registerMyLanguages() {
	tags := []string{"Account"}
	huma.Register(s.api, huma.Operation{OperationID: "me-languages", Method: http.MethodGet, Path: "/api/v1/me/languages", Tags: tags,
		Summary: "The languages you read"},
		func(ctx context.Context, _ *struct{}) (*struct{ Body MyLanguages }, error) {
			out, err := s.myLanguages(ctx)
			if err != nil {
				return nil, err
			}
			return &struct{ Body MyLanguages }{*out}, nil
		})
	huma.Register(s.api, huma.Operation{OperationID: "me-languages-save", Method: http.MethodPut, Path: "/api/v1/me/languages", Tags: tags,
		Summary: "Set the languages you read"},
		func(ctx context.Context, in *struct{ Body MyLanguages }) (*struct{ Body MyLanguages }, error) {
			userID, err := s.userOf(ctx)
			if err != nil {
				return nil, toHTTPError(err)
			}
			byLib := map[int64][]string{}
			for _, l := range in.Body.Libraries {
				if langs := cleanLanguages(l.Languages); len(langs) > 0 {
					byLib[l.ID] = langs
				}
			}
			u := &model.User{ID: userID, Languages: cleanLanguages(in.Body.Languages), LibraryLanguages: byLib, LanguagesPerLibrary: in.Body.PerLibrary}
			if _, err := s.app.DB.NewUpdate().Model(u).Column("languages", "library_languages", "languages_per_library").WherePK().Exec(ctx); err != nil {
				return nil, toHTTPError(err)
			}
			s.app.Auth.Invalidate()
			out, err := s.myLanguages(ctx)
			if err != nil {
				return nil, err
			}
			return &struct{ Body MyLanguages }{*out}, nil
		})
}

func cleanLanguages(in []string) []string {
	out := []string{}
	for _, l := range in {
		if l = library.NormalizeLanguage(l); l != "" && !slices.Contains(out, l) {
			out = append(out, l)
		}
	}
	return out
}

func (s *Server) myLanguages(ctx context.Context) (*MyLanguages, error) {
	userID, err := s.userOf(ctx)
	if err != nil {
		return nil, toHTTPError(err)
	}
	var u model.User
	if err := s.app.DB.NewSelect().Model(&u).Where("id = ?", userID).Scan(ctx); err != nil {
		return nil, toHTTPError(err)
	}
	p := access.From(ctx)
	seesAll := p == nil || p.IsAdmin() || p.Can(access.LibraryEdit)
	var folders []model.RootFolder
	if err := s.app.DB.NewSelect().Model(&folders).Order("name").Scan(ctx); err != nil {
		return nil, toHTTPError(err)
	}
	// what the libraries' access lets them see, before their own picks
	var scope access.Scope
	if !seesAll {
		var entries []model.LibraryAccess
		if err := s.app.DB.NewSelect().Model(&entries).Where("user_id = ? OR group_id = ?", u.ID, u.GroupID).Scan(ctx); err != nil {
			return nil, toHTTPError(err)
		}
		scope.LibraryScope(folders, entries, u.ID, u.GroupID)
	}
	var counts []struct {
		RootFolderID int64  `bun:"root_folder_id"`
		Language     string `bun:"language"`
		N            int    `bun:"n"`
	}
	if err := s.app.DB.NewSelect().Model((*model.Series)(nil)).ColumnExpr("root_folder_id, LOWER(language) AS language, COUNT(*) AS n").
		Where("preview = ?", false).GroupExpr("root_folder_id, LOWER(language)").OrderExpr("n DESC, language").Scan(ctx, &counts); err != nil {
		return nil, toHTTPError(err)
	}
	out := &MyLanguages{PerLibrary: u.LanguagesPerLibrary, Languages: u.Languages, Libraries: []MyLibraryLanguages{}, SeesAll: seesAll}
	if out.Languages == nil {
		out.Languages = []string{}
	}
	for _, rf := range folders {
		if !scope.SeesLibrary(rf.ID) {
			continue
		}
		allowed := scope.LibraryLanguages[rf.ID]
		lib := MyLibraryLanguages{ID: rf.ID, Name: rf.Name, Available: []LanguageCount{}, Languages: u.LibraryLanguages[rf.ID]}
		if lib.Languages == nil {
			lib.Languages = []string{}
		}
		for _, c := range counts {
			if c.RootFolderID == rf.ID && c.Language != "" && (len(allowed) == 0 || slices.Contains(lowered(allowed), c.Language)) {
				lib.Available = append(lib.Available, LanguageCount{Language: c.Language, Titles: c.N})
			}
		}
		out.Libraries = append(out.Libraries, lib)
	}
	return out, nil
}
