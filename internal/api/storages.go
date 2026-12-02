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

// StorageResource is a saved S3 storage, or (ID 0, Env) the bucket set with
// the MANGARR_S3_* variables. The secret key is never sent back.
type StorageResource struct {
	ID             int64  `json:"id"`
	Name           string `json:"name"`
	Endpoint       string `json:"endpoint"`
	PublicEndpoint string `json:"publicEndpoint"`
	Region         string `json:"region"`
	Bucket         string `json:"bucket"`
	Prefix         string `json:"prefix"`
	AccessKey      string `json:"accessKey"`
	PathStyle      bool   `json:"pathStyle"`
	// Env marks the storage from the environment, which can't be changed here.
	Env         bool `json:"env"`
	RootFolders int  `json:"rootFolders"`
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

func storageResource(st model.Storage) StorageResource {
	return StorageResource{ID: st.ID, Name: st.Name, Endpoint: st.Endpoint, PublicEndpoint: st.PublicEndpoint,
		Region: st.Region, Bucket: st.Bucket, Prefix: st.Prefix, AccessKey: st.AccessKey, PathStyle: st.PathStyle}
}

func storageError(err error) error {
	switch {
	case errors.Is(err, storage.ErrNotFound):
		return huma.Error404NotFound(err.Error())
	case errors.Is(err, storage.ErrInUse):
		return huma.Error409Conflict(err.Error())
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
		Summary: "S3 storages root folders can be kept on", Description: "Each is tried (list, write, read) to report whether it works."},
		func(ctx context.Context, _ *struct{}) (*struct{ Body []StorageResource }, error) {
			svc := s.app.Storages
			rows, err := svc.List(ctx)
			if err != nil {
				return nil, toHTTPError(err)
			}
			used, _ := svc.UsedBy(ctx)
			out := make([]StorageResource, 0, len(rows)+1)
			if cfg := s.app.Cfg.Storage; cfg != nil && svc.Default != nil {
				n, _ := s.app.DB.NewSelect().Model((*model.RootFolder)(nil)).Where("storage_id IS NULL").Count(ctx)
				out = append(out, StorageResource{Env: true, Endpoint: cfg.Endpoint, PublicEndpoint: cfg.PublicEndpoint,
					Region: cfg.Region, Bucket: cfg.Bucket, Prefix: cfg.Prefix, PathStyle: cfg.PathStyle, RootFolders: int(n)})
			}
			for _, st := range rows {
				r := storageResource(st)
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
		Summary: "Save an S3 storage", Description: "The bucket is tried first; the secret key is stored encrypted."},
		func(ctx context.Context, in *struct{ Body storage.Input }) (*struct{ Body StorageResource }, error) {
			st, err := s.app.Storages.Create(ctx, in.Body)
			if err != nil {
				return nil, storageError(err)
			}
			s.app.Bus.Changed("storage", "created", st.ID)
			r := storageResource(*st)
			r.OK = true
			return &struct{ Body StorageResource }{r}, nil
		})
	huma.Register(s.api, huma.Operation{OperationID: "storages-update", Method: http.MethodPut, Path: "/api/v1/storages/{id}", Tags: tags,
		Summary: "Change an S3 storage", Description: "An empty secret key keeps the stored one. The bucket is tried first."},
		func(ctx context.Context, in *struct {
			ID   int64 `path:"id"`
			Body storage.Input
		}) (*struct{ Body StorageResource }, error) {
			st, err := s.app.Storages.Update(ctx, in.ID, in.Body)
			if err != nil {
				return nil, storageError(err)
			}
			s.app.Bus.Changed("storage", "updated", st.ID)
			r := storageResource(*st)
			r.OK = true
			return &struct{ Body StorageResource }{r}, nil
		})
	huma.Register(s.api, huma.Operation{OperationID: "storages-delete", Method: http.MethodDelete, Path: "/api/v1/storages/{id}", Tags: tags,
		Summary: "Remove an S3 storage", Description: "Refused while root folders are kept on it. The bucket itself is left alone."},
		func(ctx context.Context, in *IDPath) (*struct{}, error) {
			if err := s.app.Storages.Delete(ctx, in.ID); err != nil {
				return nil, storageError(err)
			}
			s.app.Bus.Changed("storage", "deleted", in.ID)
			return nil, nil
		})
	huma.Register(s.api, huma.Operation{OperationID: "storages-test", Method: http.MethodPost, Path: "/api/v1/storages/test", Tags: tags,
		Summary: "Try an S3 storage before saving it", Description: "With id, an empty secret key means the stored one."},
		func(ctx context.Context, in *struct {
			ID   int64 `query:"id" doc:"The saved storage being edited, whose secret key fills an empty one"`
			Body storage.Input
		}) (*struct{ Body StorageTest }, error) {
			return &struct{ Body StorageTest }{testResult(s.app.Storages.Test(ctx, in.ID, in.Body))}, nil
		})
	huma.Register(s.api, huma.Operation{OperationID: "storages-check", Method: http.MethodPost, Path: "/api/v1/storages/{id}/test", Tags: tags,
		Summary: "Try a saved S3 storage", Description: "0 is the storage from the environment."},
		func(ctx context.Context, in *IDPath) (*struct{ Body StorageTest }, error) {
			return &struct{ Body StorageTest }{testResult(s.app.Storages.Check(ctx, in.ID))}, nil
		})
}
