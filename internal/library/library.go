// Package library manages the on-disk library: series folders, chapter file
// names, cover.jpg / series.json sidecars, the recycle bin and disk scans.
package library

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/Asion001/mangarr/internal/comicinfo"
	"github.com/Asion001/mangarr/internal/db"
	"github.com/Asion001/mangarr/internal/fsutil"
	"github.com/Asion001/mangarr/internal/libfs"
	"github.com/Asion001/mangarr/internal/model"
	"github.com/Asion001/mangarr/internal/naming"
	"github.com/Asion001/mangarr/internal/netguard"
	"github.com/Asion001/mangarr/internal/settings"
	"github.com/Asion001/mangarr/internal/thumbs"
)

type Library struct {
	db        *db.DB
	settings  *settings.Store
	http      *http.Client
	dataDir   string
	log       *slog.Logger
	recycleMu sync.Mutex
	// Mount puts a root folder on its storage (see storage.Service); nil
	// keeps every folder on the default storage.
	Mount func(ctx context.Context, rf *model.RootFolder) error
	// MountRecycle (optional) puts the recycle bin on a storage.
	MountRecycle func(ctx context.Context, dir string)
}

func New(d *db.DB, s *settings.Store, hc *http.Client, dataDir string, log *slog.Logger) *Library {
	return &Library{db: d, settings: s, http: hc, dataDir: dataDir, log: log}
}

// RootFolder loads a root folder.
func (l *Library) RootFolder(ctx context.Context, id int64) (*model.RootFolder, error) {
	var rf model.RootFolder
	if err := l.db.NewSelect().Model(&rf).Where("id = ?", id).Scan(ctx); err != nil {
		return nil, fmt.Errorf("root folder %d: %w", id, err)
	}
	if rf.StorageID == nil {
		// on the primary, until the server gives it a storage
		if l.Mount != nil {
			_ = l.Mount(ctx, &rf)
		} else {
			libfs.Mount(rf.Path)
		}
	}
	return &rf, nil
}

// MountAll puts each root folder on its storage, and the recycle bin on
// the default one (see libfs).
func (l *Library) MountAll(ctx context.Context) error {
	var roots []model.RootFolder
	if err := l.db.NewSelect().Model(&roots).Scan(ctx); err != nil {
		return err
	}
	for i := range roots {
		if l.Mount == nil {
			libfs.Mount(roots[i].Path)
			continue
		}
		if err := l.Mount(ctx, &roots[i]); err != nil {
			l.log.Warn("a root folder's storage can't be used; its files can't be read until it can", "path", roots[i].Path, "err", err)
		}
	}
	l.RecycleDir(ctx)
	return nil
}

// SeriesDir returns the absolute folder of a series.
func (l *Library) SeriesDir(ctx context.Context, s *model.Series) (string, error) {
	rf, err := l.RootFolder(ctx, s.RootFolderID)
	if err != nil {
		return "", err
	}
	return filepath.Join(rf.Path, s.Path), nil
}

// FolderName renders the folder name for a new series.
func (l *Library) FolderName(ctx context.Context, title string, year int) string {
	mm, _ := l.settings.MediaManagement(ctx)
	return naming.Render(mm.SeriesFolderFormat, naming.Values{SeriesTitle: title, SeriesYear: year})
}

// UniqueFolder picks a folder name not used by another series in the root folder.
func (l *Library) UniqueFolder(ctx context.Context, rootID int64, name string) (string, error) {
	candidate := name
	for i := 2; i < 100; i++ {
		n, err := l.db.NewSelect().Model((*model.Series)(nil)).Where("root_folder_id = ? AND path = ?", rootID, candidate).Count(ctx)
		if err != nil {
			return "", err
		}
		if n == 0 {
			return candidate, nil
		}
		candidate = fmt.Sprintf("%s (%d)", name, i)
	}
	return "", errors.New("could not find a free folder name")
}

// ChapterFileName renders the CBZ file name (without directory) for a chapter.
func (l *Library) ChapterFileName(ctx context.Context, s *model.Series, ch *model.Chapter, rel *model.ChapterRelease, sourceName string) string {
	mm, _ := l.settings.MediaManagement(ctx)
	v := naming.Values{SeriesTitle: s.Title, SeriesYear: s.Metadata.Year, Chapter: ch.NumberSort, HasChapter: true,
		Volume: ch.Volume, ChapterTitle: ch.Title, Language: s.Language, Source: sourceName}
	if rel != nil {
		v.Scanlator = rel.Scanlator
	}
	return naming.Render(mm.ChapterFormat, v) + ".cbz"
}

// FreeChapterFileName is ChapterFileName, numbered when another chapter of
// the series already has a file of that name: files keep their name when
// their chapter's number changes, so a name can be taken.
func (l *Library) FreeChapterFileName(ctx context.Context, s *model.Series, ch *model.Chapter, rel *model.ChapterRelease, sourceName string) (string, error) {
	return l.freeFileName(ctx, s.ID, ch.ID, l.ChapterFileName(ctx, s, ch, rel, sourceName))
}

func (l *Library) freeFileName(ctx context.Context, seriesID, chapterID int64, name string) (string, error) {
	ext := filepath.Ext(name)
	candidate := name
	for i := 2; i < 100; i++ {
		taken, err := l.db.NewSelect().Model((*model.ChapterFile)(nil)).
			Where("series_id = ? AND chapter_id <> ? AND relative_path = ?", seriesID, chapterID, candidate).Exists(ctx)
		if err != nil {
			return "", err
		}
		if !taken {
			return candidate, nil
		}
		candidate = fmt.Sprintf("%s (%d)%s", strings.TrimSuffix(name, ext), i, ext)
	}
	return "", errors.New("could not find a free file name")
}

// Modes returns the configured file and directory modes.
func (l *Library) Modes(ctx context.Context) (file, dir os.FileMode) {
	mm, _ := l.settings.MediaManagement(ctx)
	return fsutil.ParseMode(mm.FileMode, 0o664), fsutil.ParseMode(mm.DirMode, 0o775)
}

// EnsureSeriesDir creates the series folder.
func (l *Library) EnsureSeriesDir(ctx context.Context, s *model.Series) (string, error) {
	dir, err := l.SeriesDir(ctx, s)
	if err != nil {
		return "", err
	}
	_, dmode := l.Modes(ctx)
	if err := libfs.MkdirAll(dir, dmode); err != nil {
		return "", err
	}
	return dir, nil
}

// WriteSidecars writes series.json and cover.jpg according to settings.
func (l *Library) WriteSidecars(ctx context.Context, s *model.Series, fallbackCover func(ctx context.Context) (io.ReadCloser, error)) error {
	mm, err := l.settings.MediaManagement(ctx)
	if err != nil {
		return err
	}
	dir, err := l.EnsureSeriesDir(ctx, s)
	if err != nil {
		return err
	}
	fmode, _ := l.Modes(ctx)
	if mm.WriteSeriesJSON {
		id := "mangarr:" + fmt.Sprint(s.ID)
		if v := s.Metadata.ExternalIDs["anilist"]; v != "" {
			id = "anilist:" + v
		}
		b, err := comicinfo.BuildSeriesJSON(comicinfo.SeriesInput{
			Title: s.Title, ID: id, Publisher: s.Metadata.Publisher, Year: s.Metadata.Year, Description: s.Metadata.Description,
			CoverURL: s.Metadata.CoverURL, TotalCount: s.Metadata.TotalChapters,
			Ended: s.Status == model.StatusCompleted || s.Status == model.StatusCancelled,
		})
		if err == nil {
			err = writeAtomic(filepath.Join(dir, "series.json"), b, fmode)
		}
		if err != nil {
			l.log.Warn("write series.json", "series", s.Title, "err", err)
		}
	}
	if mm.WriteCover {
		coverPath := filepath.Join(dir, "cover.jpg")
		if _, err := libfs.Stat(coverPath); errors.Is(err, os.ErrNotExist) {
			if err := l.downloadCover(ctx, s, coverPath, fmode, fallbackCover); err != nil {
				l.log.Warn("write cover", "series", s.Title, "err", err)
			}
		}
	}
	return nil
}

// RefreshCover replaces cover.jpg (e.g. after a metadata change).
func (l *Library) RefreshCover(ctx context.Context, s *model.Series, fallback func(ctx context.Context) (io.ReadCloser, error)) error {
	dir, err := l.SeriesDir(ctx, s)
	if err != nil {
		return err
	}
	fmode, _ := l.Modes(ctx)
	return l.downloadCover(ctx, s, filepath.Join(dir, "cover.jpg"), fmode, fallback)
}

// coverClient fetches cover links. They come from metadata providers and
// could name anything, so it only reaches public addresses.
var coverClient = netguard.Client(time.Minute)

func (l *Library) downloadCover(ctx context.Context, s *model.Series, dst string, mode os.FileMode, fallback func(ctx context.Context) (io.ReadCloser, error)) error {
	var body io.ReadCloser
	if s.Metadata.CoverURL != "" && strings.HasPrefix(s.Metadata.CoverURL, "http") {
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, s.Metadata.CoverURL, nil)
		if err == nil {
			if resp, err := coverClient.Do(req); err == nil {
				if resp.StatusCode == 200 {
					body = resp.Body
				} else {
					resp.Body.Close()
				}
			}
		}
	}
	if body == nil && fallback != nil {
		b, err := fallback(ctx)
		if err != nil {
			return err
		}
		body = b
	}
	if body == nil {
		return errors.New("no cover available")
	}
	defer body.Close()
	data, err := io.ReadAll(io.LimitReader(body, 20<<20))
	if err != nil {
		return err
	}
	if thumbs.SafeType(data) == "" {
		return errors.New("the cover is not an image")
	}
	// Komga/Kavita only look at the name; the content may be PNG/WebP too,
	// but convert nothing here: both servers sniff the real format.
	return writeAtomic(dst, data, mode)
}

// CoverPath returns the cover file of a series if it exists.
func (l *Library) CoverPath(ctx context.Context, s *model.Series) string {
	dir, err := l.SeriesDir(ctx, s)
	if err != nil {
		return ""
	}
	p := filepath.Join(dir, "cover.jpg")
	if _, err := libfs.Stat(p); err == nil {
		return p
	}
	return ""
}

func writeAtomic(dst string, data []byte, mode os.FileMode) error {
	return libfs.WriteFile(dst, data, mode)
}

// ---- recycle bin -----------------------------------------------------------------

// RecycleDir returns the recycle bin path.
func (l *Library) RecycleDir(ctx context.Context) string {
	mm, _ := l.settings.MediaManagement(ctx)
	dir := mm.RecycleBinPath
	if dir == "" {
		dir = filepath.Join(l.dataDir, "recycle")
	}
	if l.MountRecycle != nil {
		l.MountRecycle(ctx, dir)
	} else {
		libfs.Mount(dir)
	}
	return dir
}

func removeEmptyDirs(root string) { libfs.RemoveEmptyDirs(root) }

// seriesLocks serialize changes to a series folder: imports, sidecars and
// cleanup take a read lock; moves and renames take the write lock.
var seriesLocks sync.Map // series id -> *sync.RWMutex

func seriesLock(id int64) *sync.RWMutex {
	v, _ := seriesLocks.LoadOrStore(id, &sync.RWMutex{})
	return v.(*sync.RWMutex)
}

// RLockSeries is held while writing files into a series folder.
func RLockSeries(id int64) (unlock func()) {
	l := seriesLock(id)
	l.RLock()
	return l.RUnlock
}

// LockSeries is held while moving or renaming a series folder.
func LockSeries(id int64) (unlock func()) {
	l := seriesLock(id)
	l.Lock()
	return l.Unlock
}

// CopyCover gives series to the cover file of series from (editions of one
// title share a cover). It reports whether to's cover changed; without a
// cover file to copy it does nothing.
func (l *Library) CopyCover(ctx context.Context, from, to *model.Series) (bool, error) {
	src := l.CoverPath(ctx, from)
	if src == "" {
		return false, nil
	}
	data, err := libfs.ReadFile(src)
	if err != nil {
		return false, err
	}
	dir, err := l.SeriesDir(ctx, to)
	if err != nil {
		return false, err
	}
	if _, err := libfs.Stat(dir); err != nil {
		return false, nil // no folder yet: its first sidecars bring the cover
	}
	dst := filepath.Join(dir, "cover.jpg")
	if cur, err := libfs.ReadFile(dst); err == nil && bytes.Equal(cur, data) {
		return false, nil
	}
	fmode, _ := l.Modes(ctx)
	return true, writeAtomic(dst, data, fmode)
}
