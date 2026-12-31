package app

import (
	"context"
	"fmt"
	"net/url"
	"path/filepath"
	"strings"

	"github.com/Asion001/mangarr/internal/envcfg"
	"github.com/Asion001/mangarr/internal/libfs"
	"github.com/Asion001/mangarr/internal/model"
)

// setUpStorages brings the storages up to date at start: the local disk
// storage, the bucket from the old MANGARR_S3_* variables saved as a
// storage, storage.json applied, every root folder on a storage.
func (a *App) setUpStorages(ctx context.Context) error {
	if err := a.Storages.Ensure(ctx, a.Cfg.Storage, a.Log); err != nil {
		return fmt.Errorf("storages: %w", err)
	}
	if err := a.Storages.ApplyFile(ctx, a.Cfg.StorageFile, a.Log); err != nil {
		return fmt.Errorf("storages: %w", err)
	}
	resolve := func(ctx context.Context, name, path string) (string, int64, error) {
		st, err := a.Storages.ByName(ctx, name)
		if err != nil {
			return "", 0, err
		}
		abs, _, err := a.Storages.Resolve(ctx, &st.ID, path)
		return abs, st.ID, err
	}
	if err := envcfg.SyncRootFolders(ctx, a.DB, a.Cfg.Env, resolve); err != nil {
		return fmt.Errorf("environment: %w", err)
	}
	// folders from MANGARR_ROOT_FOLDERS without a storage go on the primary
	return a.Storages.Ensure(ctx, nil, a.Log)
}

// mountRecycle keeps the recycle bin on the primary storage: in a bucket
// when the primary is one, else on this server's disk.
func (a *App) mountRecycle(ctx context.Context, dir string) {
	fs, err := a.Storages.Backend(ctx, nil)
	if err != nil {
		a.Log.Warn("the recycle bin stays on this server's disk", "err", err)
		fs = nil
	}
	libfs.MountOn(dir, fs)
}

// checkStorage warns when the library on object storage looks empty while
// the database knows files: most likely the files were never copied over.
func (a *App) checkStorage(ctx context.Context) {
	var f model.ChapterFile
	if err := a.DB.NewSelect().Model(&f).Order("id DESC").Limit(1).Scan(ctx); err != nil {
		return
	}
	var s model.Series
	if err := a.DB.NewSelect().Model(&s).Where("id = ?", f.SeriesID).Scan(ctx); err != nil {
		return
	}
	dir, err := a.Library.SeriesDir(ctx, &s)
	if err != nil {
		return
	}
	if p := filepath.Join(dir, f.RelativePath); !libfs.Exists(p) {
		a.Log.Warn("a library file the database knows is not on its storage; if the library was moved to a bucket, copy it over with `mangarr storage migrate`", "path", p)
	}
}

// ReaderCORS reports whether the web reader on origin may read pages
// straight from the bucket that holds path. For the server's own address
// (General → public URL) it adds the bucket's CORS rule when that is
// missing, so nobody has to; other origins are only checked. An empty
// origin means the server's own; an empty path sets the rule on every
// bucket a root folder is on. It is false unless path is on object
// storage and downloads from the bucket are switched on.
func (a *App) ReaderCORS(ctx context.Context, origin, path string) bool {
	var buckets []*libfs.S3
	if path == "" {
		buckets = libfs.Buckets()
	} else if s3, ok := libfs.For(path).(*libfs.S3); ok {
		buckets = []*libfs.S3{s3}
	}
	if len(buckets) == 0 {
		return false
	}
	if rs, err := a.Settings.Reading(ctx); err != nil || !rs.DirectFromStorage {
		return false
	}
	g, _ := a.Settings.General(ctx)
	own := originOf(g.PublicURL)
	if origin == "" {
		origin = own
	}
	if origin == "" || originOf(origin) != origin {
		return false // not an origin a browser would send
	}
	allowed := true
	for _, s3 := range buckets {
		if origin != own {
			allowed = allowed && s3.CORSAllows(ctx, origin)
			continue
		}
		ok, err := s3.EnsureCORS(ctx, origin)
		if err != nil {
			a.Log.Warn("could not let the web reader read the bucket (CORS); its pages come through the server", "origin", origin, "storage", s3.Identity(), "err", err)
		}
		allowed = allowed && ok
	}
	return allowed
}

// originOf is scheme://host[:port] of an address ("" when it has none).
func originOf(raw string) string {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || u.Host == "" || (u.Scheme != "http" && u.Scheme != "https") {
		return ""
	}
	return u.Scheme + "://" + u.Host
}
