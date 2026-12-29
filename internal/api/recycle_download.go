package api

import (
	"archive/zip"
	"context"
	"database/sql"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"mime"
	"net/http"
	"os"
	"path"
	"path/filepath"
	"strconv"
	"strings"

	"github.com/Asion001/mangarr/internal/libfs"
	"github.com/Asion001/mangarr/internal/model"
	"github.com/Asion001/mangarr/internal/naming"
	"github.com/danielgtaylor/huma/v2"
	"github.com/uptrace/bun"
)

const (
	versionRecycled = "recycled"
	versionCurrent  = "current"
	versionBoth     = "both"
)

type recycleDownload struct {
	IDs     []int64 `query:"ids" maxItems:"500" doc:"Recycled files to download. Leave out to download a title's files"`
	Series  int64   `query:"series" minimum:"0" doc:"Without ids: the title's series, 0 when its files aren't linked to one"`
	Title   string  `query:"title" maxLength:"1000" doc:"Without ids: the title as the list groups it (seriesTitle)"`
	Reason  string  `query:"reason" enum:",upgraded,reprocessed,cleaned,deleted,series_deleted,restored_over,unknown"`
	Q       string  `query:"q" maxLength:"300"`
	Version string  `query:"version" enum:"recycled,current,both" default:"recycled" doc:"The files in the recycle bin, the library files the same chapters have now, or both"`
}

// recycleMatch narrows recycled files the way the list's filters do.
func recycleMatch(q *bun.SelectQuery, reason, search string) *bun.SelectQuery {
	if reason != "" {
		q = q.Where("reason = ?", reason)
	}
	if search != "" {
		term := "%" + strings.ToLower(strings.TrimSpace(search)) + "%"
		q = q.Where("(LOWER(series_title) LIKE ? OR LOWER(original_relative_path) LIKE ?)", term, term)
	}
	return q
}

// recycleItem is one thing to download: an archive, or a deleted title's
// folder. find runs when its turn comes, so a long download doesn't hold up
// the recycle bin and doesn't look up every file before the first byte.
type recycleItem struct {
	folder string // in the zip
	name   string
	dir    bool
	find   func(ctx context.Context, use func(path string) error) error
}

func (s *Server) recycleItems(ctx context.Context, in *recycleDownload) ([]recycleItem, error) {
	q := s.app.DB.NewSelect().Model((*model.RecycledFile)(nil))
	if len(in.IDs) > 0 {
		q = q.Where("id IN (?)", bun.List(in.IDs))
	} else {
		q = recycleMatch(q.Where("series_title = ?", in.Title), in.Reason, in.Q)
		if in.Series > 0 {
			q = q.Where("series_id = ?", in.Series)
		} else {
			q = q.Where("series_id IS NULL")
		}
	}
	var rows []model.RecycledFile
	if err := q.Order("series_title", "original_relative_path", "recycled_at DESC", "id DESC").Scan(ctx, &rows); err != nil {
		return nil, err
	}
	folder := func(title, version string) string {
		title = naming.Sanitize(title)
		if title == "" {
			title = "Unknown series"
		}
		if in.Version != versionBoth {
			return title
		}
		return path.Join(title, map[string]string{versionRecycled: "Recycle bin", versionCurrent: "Library"}[version])
	}
	out := []recycleItem{}
	if in.Version != versionCurrent {
		for _, r := range rows {
			out = append(out, recycleItem{
				folder: folder(r.SeriesTitle, versionRecycled), name: filepath.Base(r.OriginalRelativePath), dir: r.Kind == "folder",
				find: func(ctx context.Context, use func(string) error) error {
					return s.app.Library.WithRecycled(ctx, r.ID, func(_ *model.RecycledFile, path string) error { return use(path) })
				},
			})
		}
	}
	if in.Version != versionRecycled {
		titles := map[int64]string{} // by chapter; several versions share one library file
		chapters := []int64{}
		for _, r := range rows {
			if r.ChapterID == nil {
				continue
			}
			if _, ok := titles[*r.ChapterID]; !ok {
				titles[*r.ChapterID] = r.SeriesTitle
				chapters = append(chapters, *r.ChapterID)
			}
		}
		var files []model.ChapterFile
		if len(chapters) > 0 {
			if err := s.app.DB.NewSelect().Model(&files).Where("chapter_id IN (?)", bun.List(chapters)).Order("series_id", "relative_path").Scan(ctx); err != nil {
				return nil, err
			}
		}
		for _, f := range files {
			out = append(out, recycleItem{
				folder: folder(titles[f.ChapterID], versionCurrent), name: filepath.Base(f.RelativePath),
				find: func(ctx context.Context, use func(string) error) error {
					series, err := s.app.Series.Get(ctx, f.SeriesID)
					if err != nil {
						return err
					}
					dir, err := s.app.Library.SeriesDir(ctx, series)
					if err != nil {
						return err
					}
					return use(filepath.Join(dir, f.RelativePath))
				},
			})
		}
	}
	return out, nil
}

func (s *Server) registerRecycleDownload(tags []string) {
	huma.Register(s.api, huma.Operation{OperationID: "recycle-download", Method: http.MethodGet, Path: "/api/v1/recycle-bin/download", Tags: tags,
		Summary:     "Download recycled files, or the library files that replaced them",
		Description: "One chapter comes as its CBZ. Several, or a deleted title's folder, come as a zip with a folder per title."},
		func(ctx context.Context, in *recycleDownload) (*huma.StreamResponse, error) {
			items, err := s.recycleItems(ctx, in)
			if err != nil {
				return nil, toHTTPError(err)
			}
			if len(items) == 0 {
				return nil, huma.Error404NotFound("there are no files to download")
			}
			if len(items) == 1 && !items[0].dir {
				return s.downloadArchive(ctx, items[0])
			}
			name := "Recycle bin"
			if title, _, _ := strings.Cut(items[0].folder, "/"); sameTitle(items) {
				name = title
			}
			return &huma.StreamResponse{Body: func(hctx huma.Context) {
				hctx.SetHeader("Content-Type", "application/zip")
				hctx.SetHeader("Content-Disposition", mime.FormatMediaType("attachment", map[string]string{"filename": name + ".zip"}))
				hctx.SetHeader("Cache-Control", "private, no-store")
				if err := writeRecycleZip(hctx.Context(), hctx.BodyWriter(), items); err != nil {
					if hctx.Context().Err() == nil {
						s.app.Log.Warn("could not finish a recycle bin download", "err", err)
					}
					// the status is sent already: drop the connection, so the
					// browser reports a failed download and not a short zip
					panic(http.ErrAbortHandler)
				}
			}}, nil
		})
}

func sameTitle(items []recycleItem) bool {
	first, _, _ := strings.Cut(items[0].folder, "/")
	for _, it := range items {
		if title, _, _ := strings.Cut(it.folder, "/"); title != first {
			return false
		}
	}
	return true
}

// downloadArchive sends one CBZ as it is, straight from the bucket when the
// library is on object storage and that is switched on.
func (s *Server) downloadArchive(ctx context.Context, it recycleItem) (*huma.StreamResponse, error) {
	var f libfs.File
	var st fs.FileInfo
	link := ""
	rs, _ := s.app.Settings.Reading(ctx)
	err := it.find(ctx, func(p string) error {
		if url, ok := libfs.DownloadURL(p, downloadLinkTTL, it.name); ok && rs.DirectFromStorage && libfs.Exists(p) {
			link = url
			return nil
		}
		var err error
		f, st, err = openWithStat(p)
		return err
	})
	if err != nil {
		return nil, recycleError(err)
	}
	return &huma.StreamResponse{Body: func(hctx huma.Context) {
		hctx.SetHeader("Cache-Control", "private, no-store")
		if link != "" {
			hctx.SetHeader("Location", link)
			hctx.SetStatus(http.StatusFound)
			return
		}
		defer f.Close()
		hctx.SetHeader("Content-Type", "application/zip")
		hctx.SetHeader("Content-Disposition", mime.FormatMediaType("attachment", map[string]string{"filename": it.name}))
		hctx.SetHeader("Content-Length", strconv.FormatInt(st.Size(), 10))
		_, _ = io.Copy(hctx.BodyWriter(), f)
	}}, nil
}

func openWithStat(p string) (libfs.File, fs.FileInfo, error) {
	f, err := libfs.Open(p)
	if err != nil {
		return nil, nil, err
	}
	st, err := f.Stat()
	if err != nil {
		f.Close()
		return nil, nil, err
	}
	return f, st, nil
}

// writeRecycleZip packs the items without compressing them again. A file
// that is gone from the disk is named in Missing files.txt, so one lost
// chapter doesn't cost the rest of the title.
func writeRecycleZip(ctx context.Context, w io.Writer, items []recycleItem) error {
	zw := zip.NewWriter(w)
	used := map[string]bool{}
	missing := []string{}
	unique := func(name string) string {
		out, ext := name, path.Ext(name)
		for n := 2; used[strings.ToLower(out)]; n++ {
			out = fmt.Sprintf("%s (%d)%s", strings.TrimSuffix(name, ext), n, ext)
		}
		used[strings.ToLower(out)] = true
		return out
	}
	gone := func(err error) bool { return errors.Is(err, os.ErrNotExist) || errors.Is(err, sql.ErrNoRows) }
	// open keeps the file readable after the recycle bin lets go of it
	add := func(name string, open func() (libfs.File, fs.FileInfo, error)) error {
		if err := ctx.Err(); err != nil {
			return err
		}
		f, st, err := open()
		if gone(err) {
			missing = append(missing, name)
			return nil
		}
		if err != nil {
			return err
		}
		defer f.Close()
		dst, err := zw.CreateHeader(&zip.FileHeader{Name: unique(name), Method: zip.Store, Modified: st.ModTime()})
		if err != nil {
			return err
		}
		_, err = io.Copy(dst, f)
		return err
	}
	for _, it := range items {
		name := path.Join(it.folder, it.name)
		if !it.dir {
			err := add(name, func() (f libfs.File, st fs.FileInfo, err error) {
				err = it.find(ctx, func(p string) error {
					var err error
					f, st, err = openWithStat(p)
					return err
				})
				return f, st, err
			})
			if err != nil {
				return err
			}
			continue
		}
		root, files := "", []string{}
		err := it.find(ctx, func(p string) error {
			root = p
			return libfs.WalkDir(p, func(p string, d fs.DirEntry, err error) error {
				if err == nil && d.Type().IsRegular() {
					files = append(files, p)
				}
				return err
			})
		})
		if gone(err) {
			missing = append(missing, name)
			continue
		}
		if err != nil {
			return err
		}
		for _, p := range files {
			rel, err := filepath.Rel(root, p)
			if err != nil {
				return err
			}
			if err := add(path.Join(it.folder, filepath.ToSlash(rel)), func() (libfs.File, fs.FileInfo, error) { return openWithStat(p) }); err != nil {
				return err
			}
		}
	}
	if len(missing) > 0 {
		dst, err := zw.Create(unique("Missing files.txt"))
		if err != nil {
			return err
		}
		if _, err := io.WriteString(dst, "These files are no longer on the disk:\n"+strings.Join(missing, "\n")+"\n"); err != nil {
			return err
		}
	}
	return zw.Close()
}
