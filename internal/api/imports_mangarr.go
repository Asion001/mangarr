package api

import (
	"context"
	"errors"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strconv"

	"github.com/danielgtaylor/huma/v2"

	"github.com/Asion001/mangarr/internal/backup"
	"github.com/Asion001/mangarr/internal/backupimport"
	"github.com/Asion001/mangarr/internal/fsutil"
	"github.com/Asion001/mangarr/internal/imports"
	"github.com/Asion001/mangarr/internal/libfs"
	"github.com/Asion001/mangarr/internal/libraryexport"
	"github.com/Asion001/mangarr/internal/model"
)

func init() { register((*Server).registerMangarrImports) }

// remoteInput is how to reach another Mangarr server. Its fields are checked
// by the handler, not by the schema, so a rejected request never echoes the key.
type remoteInput struct {
	URL    string `json:"url,omitempty" doc:"The other server's address"`
	APIKey string `json:"apiKey,omitempty" doc:"Its API key; kept only until its chapters are copied, and never returned"`
}

// registerMangarrImports serves moving a library between Mangarr servers:
// giving this one's to another, and importing another one's.
func (s *Server) registerMangarrImports() {
	tags := []string{"Import"}
	type importOut = struct{ Body *ImportResource }

	created := func(ctx context.Context, imp *model.Import, err error) (*importOut, error) {
		if err != nil {
			return nil, importError(err)
		}
		if _, err := s.app.Queue.Push(ctx, "MapImport", map[string]any{"importId": imp.ID}, "mangarr"); err != nil {
			return nil, toHTTPError(err)
		}
		res, err := s.importResource(ctx, imp)
		return &importOut{res}, toHTTPError(err)
	}

	huma.Register(s.api, huma.Operation{OperationID: "library-export", Method: http.MethodGet, Path: imports.ExportPath, Tags: tags,
		Summary: "This server's library file: titles, sources and everyone's reading progress, for another Mangarr server to import"},
		func(ctx context.Context, _ *struct{}) (*huma.StreamResponse, error) {
			b, err := libraryexport.Build(ctx, s.app.DB)
			if err != nil {
				return nil, toHTTPError(err)
			}
			return &huma.StreamResponse{Body: func(hctx huma.Context) {
				hctx.SetHeader("Content-Type", "application/zip")
				hctx.SetHeader("Cache-Control", "private, no-store")
				hctx.SetHeader("Content-Disposition", `attachment; filename="mangarr_library.zip"`)
				_ = backupimport.WriteLibrary(hctx.BodyWriter(), b)
			}}, nil
		})

	huma.Register(s.api, huma.Operation{OperationID: "library-export-file", Method: http.MethodGet, Path: imports.ExportPath + "/chapters/{id}/file", Tags: tags,
		Summary: "A downloaded chapter's CBZ with its checksum, for another Mangarr server that imports this library"},
		func(ctx context.Context, in *IDPath) (*huma.StreamResponse, error) {
			var file model.ChapterFile
			var ser model.Series
			err := s.app.DB.NewSelect().Model(&file).Where("chapter_id = ?", in.ID).Limit(1).Scan(ctx)
			if err == nil {
				err = s.app.DB.NewSelect().Model(&ser).Where("id = ?", file.SeriesID).Scan(ctx)
			}
			if err != nil {
				return nil, toHTTPError(err) // 404 when there is no file
			}
			dir, err := s.app.Library.SeriesDir(ctx, &ser)
			if err != nil {
				return nil, toHTTPError(err)
			}
			f, err := libfs.Open(filepath.Join(dir, file.RelativePath))
			if errors.Is(err, os.ErrNotExist) {
				return nil, huma.Error404NotFound("the chapter's file is gone")
			}
			if err != nil {
				return nil, toHTTPError(err)
			}
			st, err := f.Stat()
			if err != nil {
				f.Close()
				return nil, toHTTPError(err)
			}
			return &huma.StreamResponse{Body: func(hctx huma.Context) {
				defer f.Close()
				hctx.SetHeader("Content-Type", "application/zip")
				hctx.SetHeader("Cache-Control", "private, no-store")
				hctx.SetHeader("Content-Length", strconv.FormatInt(st.Size(), 10))
				if file.SHA256 != "" && file.Size == st.Size() { // else it was changed by hand
					hctx.SetHeader(imports.ChecksumHeader, file.SHA256)
				}
				_, _ = io.Copy(hctx.BodyWriter(), f)
			}}, nil
		})

	huma.Register(s.api, huma.Operation{OperationID: "imports-mangarr-create", Method: http.MethodPost, Path: "/api/v1/imports/mangarr", Tags: tags,
		Summary: "Read another Mangarr server's library into a new import; its titles are matched in the background", DefaultStatus: http.StatusCreated},
		func(ctx context.Context, in *struct{ Body remoteInput }) (*importOut, error) {
			imp, err := s.app.Imports.CreateFromMangarr(ctx, in.Body.URL, in.Body.APIKey)
			return created(ctx, imp, err)
		})

	huma.Register(s.api, huma.Operation{OperationID: "imports-mangarr-connect", Method: http.MethodPut, Path: "/api/v1/imports/{id}/connection", Tags: tags,
		Summary: "Connect an import to its Mangarr server again, to copy chapter files"},
		func(ctx context.Context, in *struct {
			ID   int64 `path:"id"`
			Body remoteInput
		}) (*importOut, error) {
			if err := s.app.Imports.Reconnect(ctx, in.ID, in.Body.URL, in.Body.APIKey); err != nil {
				return nil, importError(err)
			}
			return s.importOut(ctx, in.ID)
		})

	huma.Register(s.api, huma.Operation{OperationID: "imports-mangarr-copy", Method: http.MethodPut, Path: "/api/v1/imports/{id}/copy", Tags: tags,
		Summary: "Pause or continue copying an import's chapter files"},
		func(ctx context.Context, in *struct {
			ID   int64 `path:"id"`
			Body struct {
				Paused bool `json:"paused"`
			}
		}) (*importOut, error) {
			if err := s.app.Imports.PauseCopy(ctx, in.ID, in.Body.Paused); err != nil {
				return nil, importError(err)
			}
			return s.importOut(ctx, in.ID)
		})

	// a full backup can be gigabytes: it goes to disk as it arrives
	errBody := &huma.Response{Description: "Error", Content: map[string]*huma.MediaType{"application/problem+json": {Schema: &huma.Schema{Ref: "#/components/schemas/ErrorModel"}}}}
	uploadOp := huma.Operation{OperationID: "imports-mangarr-upload", Method: http.MethodPost, Path: "/api/v1/imports/mangarr/file", Tags: tags,
		Summary: "Import another Mangarr server's library from its library file or a full backup (only the library is read)", MaxBodyBytes: -1,
		Parameters:  []*huma.Param{{Name: "fileName", In: "query", Schema: &huma.Schema{Type: "string"}}},
		RequestBody: &huma.RequestBody{Required: true, Content: map[string]*huma.MediaType{"application/zip": {Schema: &huma.Schema{Type: "string", Format: "binary"}}}},
		Responses: map[string]*huma.Response{
			"201":     {Description: "The new import", Content: map[string]*huma.MediaType{"application/json": {Schema: &huma.Schema{Ref: "#/components/schemas/ImportResource"}}}},
			"default": errBody,
		}}
	s.api.OpenAPI().AddOperation(&uploadOp)
	s.api.Adapter().Handle(&uploadOp, s.api.Middlewares().Handler(func(hctx huma.Context) {
		ctx := hctx.Context()
		path, err := s.saveUpload(hctx.BodyReader())
		if err != nil {
			writeBackupAPIError(hctx, http.StatusBadRequest, err)
			return
		}
		defer os.Remove(path)
		imp, err := s.app.Imports.CreateFromLibraryFile(ctx, hctx.Query("fileName"), path)
		out, err := created(ctx, imp, err)
		if err != nil {
			status := http.StatusInternalServerError
			var se huma.StatusError
			if errors.As(err, &se) {
				status = se.GetStatus()
			}
			writeBackupAPIError(hctx, status, err)
			return
		}
		writeBackupAPIJSON(hctx, http.StatusCreated, out.Body)
	}))
}

func (s *Server) importOut(ctx context.Context, id int64) (*struct{ Body *ImportResource }, error) {
	imp, err := s.app.Imports.Get(ctx, id)
	if err != nil {
		return nil, importError(err)
	}
	res, err := s.importResource(ctx, imp)
	return &struct{ Body *ImportResource }{res}, toHTTPError(err)
}

// saveUpload writes an uploaded library file or backup to a temporary file.
func (s *Server) saveUpload(body io.Reader) (string, error) {
	dir := s.app.Imports.Dir
	if err := os.MkdirAll(dir, 0o750); err != nil {
		return "", err
	}
	limit := int64(backup.MaxUploadSize)
	if free, err := fsutil.FreeSpace(dir); err == nil {
		limit = min(limit, max(int64(free)-(1<<30), 0)) // leave the disk some room
	}
	tmp, err := os.CreateTemp(dir, imports.TempPattern)
	if err != nil {
		return "", err
	}
	n, err := io.Copy(tmp, io.LimitReader(body, limit+1))
	if err == nil && n > limit {
		err = errors.New("the file is too big, or there is too little free space for it")
	}
	if err = errors.Join(err, tmp.Close()); err != nil {
		_ = os.Remove(tmp.Name())
		return "", err
	}
	return tmp.Name(), nil
}
