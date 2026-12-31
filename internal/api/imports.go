package api

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/danielgtaylor/huma/v2"

	"github.com/Asion001/mangarr/internal/backupimport"
	"github.com/Asion001/mangarr/internal/imports"
	"github.com/Asion001/mangarr/internal/model"
	"github.com/Asion001/mangarr/internal/modules"
	"github.com/Asion001/mangarr/internal/modules/source"
	"github.com/Asion001/mangarr/internal/netguard"
)

// backupCovers fetches cover links found in uploaded backups (public
// addresses only).
var backupCovers = netguard.Client(30 * time.Second)

func init() { register((*Server).registerImports) }

// ImportResource is an import with its entry counts.
type ImportResource struct {
	model.Import
	// Counts are entries per state, plus "all", "selected" and "selected:<state>".
	Counts map[string]int `json:"counts"`
	// Busy is true while the import is being matched or run.
	Busy bool `json:"busy"`
	// RequestedByName names the user who asked for it (RequestedBy).
	RequestedByName string `json:"requestedByName,omitempty"`
	// Connected is whether the other Mangarr server's API key is known, so
	// its chapter files can be copied. The key itself is never returned.
	Connected bool `json:"connected,omitempty"`
	// Copy is how far the copying of chapter files is.
	Copy *imports.CopyProgress `json:"copy,omitempty"`
}

// ImportEntryView is an entry without its chapter list (see the counts).
type ImportEntryView struct {
	model.ImportEntry
	ChapterCount int `json:"chapterCount"`
	ReadCount    int `json:"readCount"`
	// LastReadAt is when a chapter was last read, when the backup says.
	LastReadAt *time.Time `json:"lastReadAt,omitempty"`
	// Files are the title's chapter files on the other Mangarr server.
	Files     int   `json:"files,omitempty"`
	FilesSize int64 `json:"filesSize,omitempty"`
	// Copy is how many of them were copied here.
	Copy *imports.TitleCopy `json:"copy,omitempty"`
}

type ImportEntriesPage struct {
	Items    []ImportEntryView `json:"items"`
	Total    int               `json:"total"`
	Page     int               `json:"page"`
	PageSize int               `json:"pageSize"`
	// Lists counts all entries per list (category), Sources per matched
	// source name ("-": none).
	Lists   map[string]int `json:"lists"`
	Sources map[string]int `json:"sources"`
}

// ImportEntryFilter selects entries for bulk changes.
type ImportEntryFilter struct {
	State    string `json:"state,omitempty" enum:",pending,ready,review,extension,library,imported,failed"`
	Selected *bool  `json:"selected,omitempty"`
	Query    string `json:"q,omitempty"`
	List     string `json:"list,omitempty"`
	Source   string `json:"source,omitempty" doc:"Matched source name; - for entries without one"`
	Progress string `json:"progress,omitempty" enum:",started,none"`
}

func (f *ImportEntryFilter) filter() imports.EntryFilter {
	return imports.EntryFilter{State: f.State, Selected: f.Selected, Query: f.Query, List: f.List, Source: f.Source, Progress: f.Progress}
}

type ImportEntriesPatch struct {
	IDs    []int64            `json:"ids,omitempty"`
	Filter *ImportEntryFilter `json:"filter,omitempty" doc:"Change every entry matching this filter instead of ids"`
	imports.EntryPatch
}

// accountReadInput names the site account to read. Its fields are checked
// here, not by the schema, so a rejected request never echoes the token.
type accountReadInput struct {
	Body struct {
		ModuleID int64  `json:"moduleId,omitempty"`
		SourceID string `json:"sourceId,omitempty"`
		Token    string `json:"token,omitempty" doc:"The account's sign-in token; used for this read only and not kept"`
	}
}

func (in *accountReadInput) check() error {
	if in.Body.ModuleID <= 0 || strings.TrimSpace(in.Body.SourceID) == "" {
		return huma.Error400BadRequest("choose the site")
	}
	if strings.TrimSpace(in.Body.Token) == "" {
		return huma.Error400BadRequest("paste the account's sign-in token")
	}
	return nil
}

// readAccount reads a site account for the caller, with its lists' kinds.
func (s *Server) readAccount(ctx context.Context, in *accountReadInput) (*backupimport.Backup, map[string]string, error) {
	if err := in.check(); err != nil {
		return nil, nil, err
	}
	b, lists, _, err := s.app.Imports.ReadAccount(ctx, in.Body.ModuleID, in.Body.SourceID, in.Body.Token)
	if err != nil {
		return nil, nil, importError(err)
	}
	return b, lists, nil
}

func importError(err error) error {
	switch {
	case errors.Is(err, imports.ErrNotFound):
		return huma.Error404NotFound(err.Error())
	case errors.Is(err, imports.ErrBusy):
		return huma.Error409Conflict(err.Error())
	case errors.Is(err, imports.ErrUnauthorized), errors.Is(err, source.ErrAccount):
		return huma.Error422UnprocessableEntity(err.Error())
	case errors.Is(err, source.ErrUnsupported):
		return huma.Error400BadRequest(err.Error())
	}
	if errors.Is(err, imports.ErrDisconnected) {
		return huma.Error400BadRequest(err.Error())
	}
	var re *imports.RemoteError
	if errors.As(err, &re) {
		return huma.Error422UnprocessableEntity(re.Message)
	}
	var pe *imports.ParseError
	if errors.As(err, &pe) {
		return huma.Error400BadRequest(err.Error())
	}
	return toHTTPError(err)
}

func (s *Server) importResource(ctx context.Context, imp *model.Import) (*ImportResource, error) {
	counts, err := s.app.Imports.Counts(ctx, imp.ID)
	if err != nil {
		return nil, err
	}
	res := &ImportResource{Import: *imp, Counts: counts, Busy: s.app.Imports.Busy(imp.ID), Connected: imp.RemoteKey != ""}
	if res.Copy, err = s.app.Imports.Copying(ctx, imp); err != nil {
		return nil, err
	}
	if imp.RequestedBy != nil {
		var u model.User
		if err := s.app.DB.NewSelect().Model(&u).Column("username", "display_name").Where("id = ?", *imp.RequestedBy).Scan(ctx); err == nil {
			res.RequestedByName = u.Username
			if u.DisplayName != "" {
				res.RequestedByName = u.DisplayName
			}
		}
	}
	return res, nil
}

func (s *Server) registerImports() {
	tags := []string{"Import"}
	huma.Register(s.api, huma.Operation{OperationID: "imports-create", Method: http.MethodPost, Path: "/api/v1/imports", Tags: tags,
		Summary:      "Upload a Mihon/Tachiyomi/Suwayomi (.tachibk, .proto.gz) or Aidoku (.aib) backup; its manga are matched in the background",
		MaxBodyBytes: 128 << 20, BodyReadTimeout: uploadTimeout, DefaultStatus: http.StatusCreated},
		func(ctx context.Context, in *struct {
			FileName string `query:"fileName"`
			RawBody  []byte `contentType:"application/octet-stream"`
		}) (*struct{ Body *ImportResource }, error) {
			imp, err := s.app.Imports.Create(ctx, in.FileName, in.RawBody)
			if err != nil {
				return nil, importError(err)
			}
			if _, err := s.app.Queue.Push(ctx, "MapImport", map[string]any{"importId": imp.ID}, "upload"); err != nil {
				return nil, toHTTPError(err)
			}
			res, err := s.importResource(ctx, imp)
			return &struct{ Body *ImportResource }{res}, toHTTPError(err)
		})

	huma.Register(s.api, huma.Operation{OperationID: "imports-account-sources", Method: http.MethodGet, Path: "/api/v1/imports/accounts", Tags: tags,
		Summary: "Sites whose accounts (lists and reading progress) can be imported"},
		func(ctx context.Context, in *struct{}) (*struct{ Body []imports.AccountSource }, error) {
			list, err := s.app.Imports.AccountSources(ctx)
			return &struct{ Body []imports.AccountSource }{list}, toHTTPError(err)
		})

	huma.Register(s.api, huma.Operation{OperationID: "imports-account-create", Method: http.MethodPost, Path: "/api/v1/imports/accounts", Tags: tags,
		Summary:       "Read a site account's manga lists and progress into a new import; its manga are matched in the background. The token is not kept.",
		DefaultStatus: http.StatusCreated},
		func(ctx context.Context, in *accountReadInput) (*struct{ Body *ImportResource }, error) {
			if err := in.check(); err != nil {
				return nil, err
			}
			imp, err := s.app.Imports.CreateFromAccount(ctx, in.Body.ModuleID, in.Body.SourceID, in.Body.Token)
			if err != nil {
				return nil, importError(err)
			}
			if _, err := s.app.Queue.Push(ctx, "MapImport", map[string]any{"importId": imp.ID}, "account"); err != nil {
				return nil, toHTTPError(err)
			}
			res, err := s.importResource(ctx, imp)
			return &struct{ Body *ImportResource }{res}, toHTTPError(err)
		})

	huma.Register(s.api, huma.Operation{OperationID: "imports-list", Method: http.MethodGet, Path: "/api/v1/imports", Tags: tags},
		func(ctx context.Context, in *struct{}) (*struct{ Body []ImportResource }, error) {
			list, err := s.app.Imports.List(ctx)
			if err != nil {
				return nil, toHTTPError(err)
			}
			out := []ImportResource{}
			for i := range list {
				r, err := s.importResource(ctx, &list[i])
				if err != nil {
					return nil, toHTTPError(err)
				}
				out = append(out, *r)
			}
			return &struct{ Body []ImportResource }{out}, nil
		})

	huma.Register(s.api, huma.Operation{OperationID: "imports-get", Method: http.MethodGet, Path: "/api/v1/imports/{id}", Tags: tags},
		func(ctx context.Context, in *IDPath) (*struct{ Body *ImportResource }, error) {
			imp, err := s.app.Imports.Get(ctx, in.ID)
			if err != nil {
				return nil, importError(err)
			}
			res, err := s.importResource(ctx, imp)
			return &struct{ Body *ImportResource }{res}, toHTTPError(err)
		})

	huma.Register(s.api, huma.Operation{OperationID: "imports-entries", Method: http.MethodGet, Path: "/api/v1/imports/{id}/entries", Tags: tags},
		func(ctx context.Context, in *struct {
			ID       int64  `path:"id"`
			State    string `query:"state" enum:",pending,ready,review,extension,library,imported,failed"`
			Selected string `query:"selected" enum:",true,false"`
			Query    string `query:"q"`
			List     string `query:"list"`
			Source   string `query:"source" doc:"Matched source name; - for entries without one"`
			Progress string `query:"progress" enum:",started,none"`
			Sort     string `query:"sort" enum:",title,read,recent,chapters" doc:"Empty: the order in the file"`
			Page     int    `query:"page" default:"1"`
			PageSize int    `query:"pageSize" default:"100"`
		}) (*struct{ Body ImportEntriesPage }, error) {
			f := imports.EntryFilter{State: in.State, Query: in.Query, List: in.List, Source: in.Source, Progress: in.Progress, Sort: in.Sort}
			if in.Selected != "" {
				sel := in.Selected == "true"
				f.Selected = &sel
			}
			// the review page takes a whole import at once, to search and sort it in the browser
			pageSize := min(max(in.PageSize, 1), 20000)
			items, total, err := s.app.Imports.Entries(ctx, in.ID, f, in.Page, pageSize)
			if err != nil {
				return nil, importError(err)
			}
			copies, err := s.app.Imports.TitleCopies(ctx, in.ID)
			if err != nil {
				return nil, importError(err)
			}
			views := make([]ImportEntryView, 0, len(items))
			for _, e := range items {
				v := ImportEntryView{ImportEntry: e, ChapterCount: len(e.Data.Chapters), ReadCount: e.Data.ReadCount()}
				if at := imports.LastRead(e.Data); !at.IsZero() {
					v.LastReadAt = &at
				}
				if e.Data.Mangarr != nil {
					v.Files, v.FilesSize = e.Data.Files()
					if e.SeriesID != nil {
						v.Copy = copies[*e.SeriesID]
					}
				}
				v.Data.Chapters = nil // can be thousands per manga
				views = append(views, v)
			}
			lists, sources, err := s.app.Imports.Facets(ctx, in.ID)
			if err != nil {
				return nil, importError(err)
			}
			return &struct{ Body ImportEntriesPage }{ImportEntriesPage{Items: views, Total: total, Page: max(in.Page, 1), PageSize: pageSize,
				Lists: lists, Sources: sources}}, nil
		})

	huma.Register(s.api, huma.Operation{OperationID: "imports-entry-cover", Method: http.MethodGet, Path: "/api/v1/imports/{id}/entries/{entryId}/cover", Tags: tags,
		Summary: "An entry's cover: the matched manga's thumbnail, else the backup's cover link (resized and cached)"},
		func(ctx context.Context, in *struct {
			ID      int64  `path:"id"`
			EntryID int64  `path:"entryId"`
			V       string `query:"v" doc:"Cache buster"`
		}) (*imageOutput, error) {
			var e model.ImportEntry
			if err := s.app.DB.NewSelect().Model(&e).Where("id = ? AND import_id = ?", in.EntryID, in.ID).Scan(ctx); err != nil {
				return nil, huma.Error404NotFound("entry not found")
			}
			if src := e.Source; src != nil && e.State != model.EntryExtension {
				if th, _, err := modules.GetAs[source.Thumbnails](s.app.Modules, src.ModuleID); err == nil {
					// same cache entry as the catalog thumbnail endpoint
					key := strconv.FormatInt(src.ModuleID, 10) + "|" + src.SourceID + "|" + src.URL
					data, ct, err := s.cachedImage(ctx, "thumbs", key, 7*24*time.Hour, func(ctx context.Context) (io.ReadCloser, string, error) {
						return th.Thumbnail(ctx, source.MangaRef{SourceID: src.SourceID, URL: src.URL, TitleHint: src.Title})
					})
					if err == nil {
						return imageReply(ctx, data, ct, cachePrivate(24*time.Hour)), nil
					}
				}
			}
			u, err := url.Parse(e.Data.ThumbnailURL)
			if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
				return nil, huma.Error404NotFound("no cover")
			}
			data, ct, err := s.cachedImage(ctx, "thumbs", "url|"+u.String(), 30*24*time.Hour, func(ctx context.Context) (io.ReadCloser, string, error) {
				req, _ := http.NewRequestWithContext(ctx, http.MethodGet, u.String(), nil)
				req.Header.Set("Referer", u.Scheme+"://"+u.Host+"/") // sites refuse foreign referers
				req.Header.Set("User-Agent", "Mozilla/5.0 (compatible; mangarr)")
				resp, err := backupCovers.Do(req)
				if err != nil {
					return nil, "", err
				}
				if resp.StatusCode != http.StatusOK {
					resp.Body.Close()
					return nil, "", errors.New(resp.Status)
				}
				return resp.Body, resp.Header.Get("Content-Type"), nil
			})
			if err != nil {
				return nil, huma.Error404NotFound("no cover: " + err.Error())
			}
			return imageReply(ctx, data, ct, cachePrivate(24*time.Hour)), nil
		})

	huma.Register(s.api, huma.Operation{OperationID: "imports-entries-update", Method: http.MethodPatch, Path: "/api/v1/imports/{id}/entries", Tags: tags,
		Summary: "Select, accept or re-map entries (by ids or filter)"},
		func(ctx context.Context, in *struct {
			ID   int64 `path:"id"`
			Body ImportEntriesPatch
		}) (*struct {
			Body struct {
				Changed int `json:"changed"`
			}
		}, error) {
			f := imports.EntryFilter{IDs: in.Body.IDs}
			if in.Body.Filter != nil {
				f = in.Body.Filter.filter()
			} else if len(in.Body.IDs) == 0 {
				return nil, huma.Error400BadRequest("ids or filter required")
			}
			n, err := s.app.Imports.UpdateEntries(ctx, in.ID, f, in.Body.EntryPatch)
			if err != nil {
				return nil, importError(err)
			}
			out := &struct {
				Body struct {
					Changed int `json:"changed"`
				}
			}{}
			out.Body.Changed = n
			return out, nil
		})

	huma.Register(s.api, huma.Operation{OperationID: "imports-options", Method: http.MethodPut, Path: "/api/v1/imports/{id}/options", Tags: tags},
		func(ctx context.Context, in *struct {
			ID   int64 `path:"id"`
			Body model.ImportOptions
		}) (*struct{ Body *ImportResource }, error) {
			imp, err := s.app.Imports.SetOptions(ctx, in.ID, in.Body)
			if err != nil {
				return nil, importError(err)
			}
			res, err := s.importResource(ctx, imp)
			return &struct{ Body *ImportResource }{res}, toHTTPError(err)
		})

	command := func(name string) func(ctx context.Context, id int64, body map[string]any) (*struct{ Body *model.Command }, error) {
		return func(ctx context.Context, id int64, body map[string]any) (*struct{ Body *model.Command }, error) {
			if _, err := s.app.Imports.Get(ctx, id); err != nil {
				return nil, importError(err)
			}
			if s.app.Imports.Busy(id) {
				return nil, importError(imports.ErrBusy)
			}
			body["importId"] = id
			c, err := s.app.Queue.Push(ctx, name, body, "manual")
			return &struct{ Body *model.Command }{c}, toHTTPError(err)
		}
	}
	mapCmd, installCmd, runCmd := command("MapImport"), command("InstallImportExtensions"), command("RunImport")

	huma.Register(s.api, huma.Operation{OperationID: "imports-remap", Method: http.MethodPost, Path: "/api/v1/imports/{id}/remap", Tags: tags,
		Summary: "Match entries again (all that aren't imported when no ids are given)"},
		func(ctx context.Context, in *struct {
			ID   int64 `path:"id"`
			Body struct {
				IDs []int64 `json:"ids,omitempty"`
			}
		}) (*struct{ Body *model.Command }, error) {
			ids := in.Body.IDs
			if len(ids) == 0 {
				all, _, err := s.app.Imports.Entries(ctx, in.ID, imports.EntryFilter{}, 0, 0)
				if err != nil {
					return nil, importError(err)
				}
				for _, e := range all {
					if e.State != model.EntryImported {
						ids = append(ids, e.ID)
					}
				}
			}
			return mapCmd(ctx, in.ID, map[string]any{"entryIds": ids})
		})

	huma.Register(s.api, huma.Operation{OperationID: "imports-install-extensions", Method: http.MethodPost, Path: "/api/v1/imports/{id}/install-extensions", Tags: tags,
		Summary: "Install the extensions entries need, then match those entries again"},
		func(ctx context.Context, in *IDPath) (*struct{ Body *model.Command }, error) {
			return installCmd(ctx, in.ID, map[string]any{})
		})

	huma.Register(s.api, huma.Operation{OperationID: "imports-run", Method: http.MethodPost, Path: "/api/v1/imports/{id}/run", Tags: tags,
		Summary: "Add the selected entries to the library"},
		func(ctx context.Context, in *IDPath) (*struct{ Body *model.Command }, error) {
			imp, err := s.app.Imports.Get(ctx, in.ID)
			if err != nil {
				return nil, importError(err)
			}
			if imp.Options.RootFolderID == 0 {
				return nil, huma.Error400BadRequest("choose a library first")
			}
			if imp.Format == backupimport.FormatMangarr && imp.Options.Chapters == model.ChaptersCopy && imp.RemoteKey == "" {
				return nil, importError(imports.ErrDisconnected)
			}
			return runCmd(ctx, in.ID, map[string]any{})
		})

	huma.Register(s.api, huma.Operation{OperationID: "imports-delete", Method: http.MethodDelete, Path: "/api/v1/imports/{id}", Tags: tags,
		Summary: "Delete an import (series it added stay)"},
		func(ctx context.Context, in *IDPath) (*struct{}, error) {
			return nil, importError(s.app.Imports.Delete(ctx, in.ID))
		})
}
