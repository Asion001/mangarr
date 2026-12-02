package app

import (
	"context"
	"fmt"
	"net/url"
	"path/filepath"
	"strings"
	"time"

	"github.com/Asion001/mangarr/internal/libfs"
	"github.com/Asion001/mangarr/internal/model"
)

// useStorage connects to the object storage configured for the library,
// if any, and refuses to start when it can't be read and written.
func (a *App) useStorage(ctx context.Context) error {
	if a.Cfg.Storage == nil {
		libfs.Use(nil)
		return nil
	}
	s3, err := libfs.NewS3(*a.Cfg.Storage)
	if err != nil {
		return fmt.Errorf("object storage: %w", err)
	}
	pctx, cancel := context.WithTimeout(ctx, time.Minute)
	defer cancel()
	if err := s3.Probe(pctx); err != nil {
		return fmt.Errorf("object storage %s: %w", s3.Identity(), err)
	}
	libfs.Use(s3)
	a.Log.Info("the library is kept on object storage", "storage", s3.Identity())
	return nil
}

// checkStorage warns when the library on object storage looks empty while
// the database knows files: most likely the files were never copied over.
func (a *App) checkStorage(ctx context.Context) {
	if libfs.Remote() == nil {
		return
	}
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
		a.Log.Warn("a library file the database knows is not on the object storage; copy the library over with `mangarr storage migrate` if it isn't yet", "path", p)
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
	if origin == "" {
		return false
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
