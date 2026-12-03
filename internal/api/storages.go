package api

import (
	"context"
	"errors"
	"net/http"
	"sync"
	"time"

	"github.com/danielgtaylor/huma/v2"

	"github.com/Asion001/mangarr/internal/model"
	"github.com/Asion001/mangarr/internal/storage"
)

// StorageResource is a storage: a folder on this server or a bucket. The
// secret key is never sent back.
type StorageResource struct {
	ID   int64  `json:"id"`
	Name string `json:"name"`
	// Kind is "local" or "s3".
	Kind string `json:"kind"`
	// Root is a local storage's folder (for a bucket: where its keys start).
	Root string `json:"root"`
	// Primary: new root folders go here unless another storage is picked.
	Primary bool `json:"primary"`
	// ManagedBy is "file" for a storage from storage.json.
	ManagedBy string `json:"managedBy,omitempty"`
	// Locked: it can't be changed here (storage.json or MANGARR_STORAGE_LOCKED).
	Locked         bool   `json:"locked"`
	Endpoint       string `json:"endpoint"`
	PublicEndpoint string `json:"publicEndpoint"`
	Region         string `json:"region"`
	Bucket         string `json:"bucket"`
	Prefix         string `json:"prefix"`
	AccessKey      string `json:"accessKey"`
	PathStyle      bool   `json:"pathStyle"`
	RootFolders    int    `json:"rootFolders"`
	// OK is whether the bucket could be listed, written and read just now;
	// Error says why not.
	OK    bool   `json:"ok"`
	Error string `json:"error,omitempty"`
}

// StorageTest is the outcome of trying a storage.
type StorageTest struct {
	OK    bool   `json:"ok"`
	Error string `json:"error,omitempty"`
}

// StorageSettings says how storages are set.
type StorageSettings struct {
	// Locked: storages, the primary and root folders' storages come only
	// from storage.json and the environment (MANGARR_STORAGE_LOCKED).
	Locked bool `json:"locked"`
	// File is where storage.json is read from.
	File string `json:"file"`
}

func (s *Server) storageResource(st model.Storage) StorageResource {
	return StorageResource{ID: st.ID, Name: st.Name, Kind: st.Kind, Root: st.Root, Primary: st.Primary, ManagedBy: st.ManagedBy,
		Locked: s.app.Storages.Locked || st.ManagedBy != "", Endpoint: st.Endpoint, PublicEndpoint: st.PublicEndpoint,
		Region: st.Region, Bucket: st.Bucket, Prefix: st.Prefix, AccessKey: st.AccessKey, PathStyle: st.PathStyle}
}

func storageError(err error) error {
	switch {
	case errors.Is(err, storage.ErrNotFound):
		return huma.Error404NotFound(err.Error())
	case errors.Is(err, storage.ErrInUse), errors.Is(err, storage.ErrPrimary):
		return huma.Error409Conflict(err.Error())
	case errors.Is(err, storage.ErrLocked):
		return huma.Error403Forbidden(err.Error())
	}
	return huma.Error400BadRequest(err.Error())
}

func testResult(err error) StorageTest {
	if err != nil {
		return StorageTest{Error: err.Error()}
	}
	return StorageTest{OK: true}
}

func (s *Server) registerStorages() {
	tags := []string{"Storage"}
	huma.Register(s.api, huma.Operation{OperationID: "storages-list", Method: http.MethodGet, Path: "/api/v1/storages", Tags: tags,
		Summary: "Storages root folders can be kept on", Description: "Each is tried (a folder written; a bucket listed, written and read) to report whether it works."},
		func(ctx context.Context, _ *struct{}) (*struct{ Body []StorageResource }, error) {
			svc := s.app.Storages
			rows, err := svc.List(ctx)
			if err != nil {
				return nil, toHTTPError(err)
			}
			used, _ := svc.UsedBy(ctx)
			out := make([]StorageResource, 0, len(rows))
			for _, st := range rows {
				r := s.storageResource(st)
				r.RootFolders = used[st.ID]
				out = append(out, r)
			}
			ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
			defer cancel()
			var wg sync.WaitGroup
			for i := range out {
				wg.Add(1)
				go func(r *StorageResource) {
					defer wg.Done()
					t := testResult(svc.Check(ctx, r.ID))
					r.OK, r.Error = t.OK, t.Error
				}(&out[i])
			}
			wg.Wait()
			return &struct{ Body []StorageResource }{out}, nil
		})
	huma.Register(s.api, huma.Operation{OperationID: "storages-create", Method: http.MethodPost, Path: "/api/v1/storages", Tags: tags,
		Summary: "Save a storage", Description: "A local folder or an S3 bucket; it is tried first. A bucket's secret key is stored encrypted. The first storage becomes the primary."},
		func(ctx context.Context, in *struct{ Body storage.Input }) (*struct{ Body StorageResource }, error) {
			st, err := s.app.Storages.Create(ctx, in.Body)
			if err != nil {
				return nil, storageError(err)
			}
			s.app.Bus.Changed("storage", "created", st.ID)
			r := s.storageResource(*st)
			r.OK = true
			return &struct{ Body StorageResource }{r}, nil
		})
	huma.Register(s.api, huma.Operation{OperationID: "storages-update", Method: http.MethodPut, Path: "/api/v1/storages/{id}", Tags: tags,
		Summary: "Change a storage", Description: "An empty secret key keeps the stored one. It is tried first; the kind can't change, nor a local folder that root folders use."},
		func(ctx context.Context, in *struct {
			ID   int64 `path:"id"`
			Body storage.Input
		}) (*struct{ Body StorageResource }, error) {
			st, err := s.app.Storages.Update(ctx, in.ID, in.Body)
			if err != nil {
				return nil, storageError(err)
			}
			s.app.Bus.Changed("storage", "updated", st.ID)
			r := s.storageResource(*st)
			r.OK = true
			return &struct{ Body StorageResource }{r}, nil
		})
	huma.Register(s.api, huma.Operation{OperationID: "storages-delete", Method: http.MethodDelete, Path: "/api/v1/storages/{id}", Tags: tags,
		Summary: "Remove a storage", Description: "Refused while root folders are kept on it, and for the primary. The folder or bucket itself is left alone."},
		func(ctx context.Context, in *IDPath) (*struct{}, error) {
			if err := s.app.Storages.Delete(ctx, in.ID); err != nil {
				return nil, storageError(err)
			}
			s.app.Bus.Changed("storage", "deleted", in.ID)
			return nil, nil
		})
	huma.Register(s.api, huma.Operation{OperationID: "storages-test", Method: http.MethodPost, Path: "/api/v1/storages/test", Tags: tags,
		Summary: "Try a storage before saving it", Description: "With id, an empty secret key means the stored one."},
		func(ctx context.Context, in *struct {
			ID   int64 `query:"id" doc:"The saved storage being edited, whose secret key fills an empty one"`
			Body storage.Input
		}) (*struct{ Body StorageTest }, error) {
			return &struct{ Body StorageTest }{testResult(s.app.Storages.Test(ctx, in.ID, in.Body))}, nil
		})
	huma.Register(s.api, huma.Operation{OperationID: "storages-check", Method: http.MethodPost, Path: "/api/v1/storages/{id}/test", Tags: tags,
		Summary: "Try a saved storage"},
		func(ctx context.Context, in *IDPath) (*struct{ Body StorageTest }, error) {
			return &struct{ Body StorageTest }{testResult(s.app.Storages.Check(ctx, in.ID))}, nil
		})
	huma.Register(s.api, huma.Operation{OperationID: "storages-primary", Method: http.MethodPost, Path: "/api/v1/storages/{id}/primary", Tags: tags,
		Summary: "Make a storage the primary", Description: "New root folders go on it unless another is picked; nothing moves.", DefaultStatus: http.StatusNoContent},
		func(ctx context.Context, in *IDPath) (*struct{}, error) {
			if err := s.app.Storages.SetPrimary(ctx, in.ID); err != nil {
				return nil, storageError(err)
			}
			s.app.Bus.Changed("storage", "updated", in.ID)
			return nil, nil
		})
	huma.Register(s.api, huma.Operation{OperationID: "storages-settings", Method: http.MethodGet, Path: "/api/v1/storages/settings", Tags: tags,
		Summary: "Whether storages can be changed here, and where storage.json is read from"},
		func(ctx context.Context, _ *struct{}) (*struct{ Body StorageSettings }, error) {
			return &struct{ Body StorageSettings }{StorageSettings{Locked: s.app.Storages.Locked, File: s.app.Cfg.StorageFile}}, nil
		})
}
