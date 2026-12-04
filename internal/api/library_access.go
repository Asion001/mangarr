package api

import (
	"context"
	"fmt"
	"net/http"
	"slices"
	"time"

	"github.com/danielgtaylor/huma/v2"
	"github.com/uptrace/bun"

	"github.com/Asion001/mangarr/internal/library"
	"github.com/Asion001/mangarr/internal/model"
)

func init() {
	register((*Server).registerLibraryAccess)
	register((*Server).registerLibraryAccessOverview)
}

// LibraryAccessEntry lets a group or a user (one of the two) see a library.
type LibraryAccessEntry struct {
	GroupID int64 `json:"groupId,omitempty"`
	UserID  int64 `json:"userId,omitempty"`
	// Languages are the edition languages seen there (empty: all of them).
	Languages []string `json:"languages"`
}

// LibraryAccess is who sees a library: everyone, or with Restricted only
// the groups and users listed. Entries also narrow the languages people
// see in a library everyone sees. A user's entry replaces their group's.
// Admins and people who edit the library see everything.
type LibraryAccess struct {
	Restricted bool                 `json:"restricted"`
	Entries    []LibraryAccessEntry `json:"entries"`
}

func (s *Server) registerLibraryAccess() {
	tags := []string{"Root folders"}
	huma.Register(s.api, huma.Operation{OperationID: "rootfolders-access", Method: http.MethodGet, Path: "/api/v1/rootfolders/{id}/access", Tags: tags,
		Summary: "Who sees a library"},
		func(ctx context.Context, in *IDPath) (*struct{ Body LibraryAccess }, error) {
			out, err := s.libraryAccess(ctx, in.ID)
			if err != nil {
				return nil, err
			}
			return &struct{ Body LibraryAccess }{*out}, nil
		})
	huma.Register(s.api, huma.Operation{OperationID: "rootfolders-access-set", Method: http.MethodPut, Path: "/api/v1/rootfolders/{id}/access", Tags: tags,
		Summary: "Set who sees a library", Description: "Replaces the library's access list."},
		func(ctx context.Context, in *struct {
			ID   int64 `path:"id"`
			Body LibraryAccess
		}) (*struct{ Body LibraryAccess }, error) {
			if _, err := s.app.Library.RootFolder(ctx, in.ID); err != nil {
				return nil, huma.Error404NotFound("root folder not found")
			}
			rows, err := s.accessRows(ctx, in.ID, in.Body.Entries)
			if err != nil {
				return nil, err
			}
			err = s.app.DB.RunInTx(ctx, nil, func(ctx context.Context, tx bun.Tx) error {
				if _, err := tx.NewUpdate().Model((*model.RootFolder)(nil)).Set("restricted = ?", in.Body.Restricted).Where("id = ?", in.ID).Exec(ctx); err != nil {
					return err
				}
				if _, err := tx.NewDelete().Model((*model.LibraryAccess)(nil)).Where("root_folder_id = ?", in.ID).Exec(ctx); err != nil {
					return err
				}
				if len(rows) == 0 {
					return nil
				}
				_, err := tx.NewInsert().Model(&rows).Exec(ctx)
				return err
			})
			if err != nil {
				return nil, toHTTPError(err)
			}
			s.app.Auth.Invalidate()
			s.app.Bus.Changed("rootfolder", "updated", in.ID)
			out, err := s.libraryAccess(ctx, in.ID)
			if err != nil {
				return nil, err
			}
			return &struct{ Body LibraryAccess }{*out}, nil
		})
}

// LibraryAccessOverview is every library's access at once, for the group
// and user editors.
type LibraryAccessOverview struct {
	Libraries []LibraryAccessLibrary `json:"libraries"`
	Entries   []LibraryAccessRow     `json:"entries"`
}

// LibraryAccessLibrary is a library with the languages its titles are in.
type LibraryAccessLibrary struct {
	ID         int64           `json:"id"`
	Path       string          `json:"path"`
	Language   string          `json:"language"`
	Restricted bool            `json:"restricted"`
	Languages  []LanguageCount `json:"languages"`
}

// LanguageCount is how many titles a library holds in a language.
type LanguageCount struct {
	Language string `json:"language"`
	Titles   int    `json:"titles"`
}

// LibraryAccessRow is one entry of a library's access list.
type LibraryAccessRow struct {
	RootFolderID int64 `json:"rootFolderId"`
	LibraryAccessEntry
}

func (s *Server) registerLibraryAccessOverview() {
	tags := []string{"Root folders"}
	huma.Register(s.api, huma.Operation{OperationID: "library-access", Method: http.MethodGet, Path: "/api/v1/library-access", Tags: tags,
		Summary: "Who sees each library"},
		func(ctx context.Context, _ *struct{}) (*struct{ Body LibraryAccessOverview }, error) {
			var folders []model.RootFolder
			if err := s.app.DB.NewSelect().Model(&folders).Order("path").Scan(ctx); err != nil {
				return nil, toHTTPError(err)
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
			var rows []model.LibraryAccess
			if err := s.app.DB.NewSelect().Model(&rows).Order("id").Scan(ctx); err != nil {
				return nil, toHTTPError(err)
			}
			out := LibraryAccessOverview{Libraries: make([]LibraryAccessLibrary, 0, len(folders)), Entries: make([]LibraryAccessRow, 0, len(rows))}
			for _, rf := range folders {
				lib := LibraryAccessLibrary{ID: rf.ID, Path: rf.Path, Language: rf.Language, Restricted: rf.Restricted, Languages: []LanguageCount{}}
				for _, c := range counts {
					if c.RootFolderID == rf.ID && c.Language != "" {
						lib.Languages = append(lib.Languages, LanguageCount{Language: c.Language, Titles: c.N})
					}
				}
				out.Libraries = append(out.Libraries, lib)
			}
			for _, r := range rows {
				out.Entries = append(out.Entries, LibraryAccessRow{RootFolderID: r.RootFolderID, LibraryAccessEntry: LibraryAccessEntry{GroupID: r.GroupID, UserID: r.UserID, Languages: r.Languages}})
			}
			return &struct{ Body LibraryAccessOverview }{out}, nil
		})
	huma.Register(s.api, huma.Operation{OperationID: "library-access-entry-set", Method: http.MethodPut, Path: "/api/v1/library-access/entry", Tags: tags,
		Summary: "Add or change one library access entry"},
		func(ctx context.Context, in *struct{ Body LibraryAccessRow }) (*struct{}, error) {
			if _, err := s.app.Library.RootFolder(ctx, in.Body.RootFolderID); err != nil {
				return nil, huma.Error404NotFound("root folder not found")
			}
			rows, err := s.accessRows(ctx, in.Body.RootFolderID, []LibraryAccessEntry{in.Body.LibraryAccessEntry})
			if err != nil {
				return nil, err
			}
			err = s.app.DB.RunInTx(ctx, nil, func(ctx context.Context, tx bun.Tx) error {
				if err := deleteAccessEntry(ctx, tx, in.Body); err != nil {
					return err
				}
				_, err := tx.NewInsert().Model(&rows).Exec(ctx)
				return err
			})
			if err != nil {
				return nil, toHTTPError(err)
			}
			s.app.Auth.Invalidate()
			s.app.Bus.Changed("rootfolder", "updated", in.Body.RootFolderID)
			return nil, nil
		})
	huma.Register(s.api, huma.Operation{OperationID: "library-access-entry-delete", Method: http.MethodDelete, Path: "/api/v1/library-access/entry", Tags: tags,
		Summary: "Remove one library access entry"},
		func(ctx context.Context, in *struct {
			RootFolderID int64 `query:"rootFolderId" required:"true"`
			GroupID      int64 `query:"groupId"`
			UserID       int64 `query:"userId"`
		}) (*struct{}, error) {
			row := LibraryAccessRow{RootFolderID: in.RootFolderID, LibraryAccessEntry: LibraryAccessEntry{GroupID: in.GroupID, UserID: in.UserID}}
			if (in.GroupID == 0) == (in.UserID == 0) {
				return nil, huma.Error400BadRequest("give a group or a user")
			}
			if err := deleteAccessEntry(ctx, s.app.DB, row); err != nil {
				return nil, toHTTPError(err)
			}
			s.app.Auth.Invalidate()
			s.app.Bus.Changed("rootfolder", "updated", in.RootFolderID)
			return nil, nil
		})
}

func deleteAccessEntry(ctx context.Context, db bun.IDB, r LibraryAccessRow) error {
	q := db.NewDelete().Model((*model.LibraryAccess)(nil)).Where("root_folder_id = ?", r.RootFolderID)
	if r.GroupID != 0 {
		q = q.Where("group_id = ?", r.GroupID)
	} else {
		q = q.Where("user_id = ?", r.UserID)
	}
	_, err := q.Exec(ctx)
	return err
}

func (s *Server) libraryAccess(ctx context.Context, id int64) (*LibraryAccess, error) {
	rf, err := s.app.Library.RootFolder(ctx, id)
	if err != nil {
		return nil, huma.Error404NotFound("root folder not found")
	}
	var rows []model.LibraryAccess
	if err := s.app.DB.NewSelect().Model(&rows).Where("root_folder_id = ?", id).Order("id").Scan(ctx); err != nil {
		return nil, toHTTPError(err)
	}
	out := &LibraryAccess{Restricted: rf.Restricted, Entries: make([]LibraryAccessEntry, 0, len(rows))}
	for _, r := range rows {
		out.Entries = append(out.Entries, LibraryAccessEntry{GroupID: r.GroupID, UserID: r.UserID, Languages: r.Languages})
	}
	return out, nil
}

// accessRows checks a library's entries: one group or user each, each
// listed once, all of them existing.
func (s *Server) accessRows(ctx context.Context, folderID int64, entries []LibraryAccessEntry) ([]model.LibraryAccess, error) {
	now := time.Now().UTC()
	rows := make([]model.LibraryAccess, 0, len(entries))
	seen := map[string]bool{}
	for _, e := range entries {
		var key string
		var m any
		var id int64
		switch {
		case e.GroupID != 0 && e.UserID == 0:
			key, m, id = fmt.Sprint("g", e.GroupID), (*model.Group)(nil), e.GroupID
		case e.UserID != 0 && e.GroupID == 0:
			key, m, id = fmt.Sprint("u", e.UserID), (*model.User)(nil), e.UserID
		default:
			return nil, huma.Error400BadRequest("each entry is for one group or one user")
		}
		if seen[key] {
			return nil, huma.Error400BadRequest("a group or user is listed twice")
		}
		seen[key] = true
		if ok, err := s.app.DB.NewSelect().Model(m).Where("id = ?", id).Exists(ctx); err != nil || !ok {
			return nil, huma.Error400BadRequest("no such group or user")
		}
		langs := []string{}
		for _, l := range e.Languages {
			if l = library.NormalizeLanguage(l); l != "" && !slices.Contains(langs, l) {
				langs = append(langs, l)
			}
		}
		rows = append(rows, model.LibraryAccess{RootFolderID: folderID, GroupID: e.GroupID, UserID: e.UserID, Languages: langs, CreatedAt: now})
	}
	return rows, nil
}
