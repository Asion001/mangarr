package library

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"time"

	"github.com/uptrace/bun"

	"github.com/Asion001/mangarr/internal/cbz"
	"github.com/Asion001/mangarr/internal/fsutil"
	"github.com/Asion001/mangarr/internal/history"
	"github.com/Asion001/mangarr/internal/libfs"
	"github.com/Asion001/mangarr/internal/model"
)

var (
	// ErrHasFile is returned by PlaceFile when the chapter got a file meanwhile.
	ErrHasFile = errors.New("the chapter already has a file")
	// ErrBadArchive is returned by PlaceFile for a file that isn't a readable chapter.
	ErrBadArchive = errors.New("the chapter file can't be read")
)

// PlaceFile puts a finished chapter archive from another server at src (a
// local file) into the library as the file of a chapter that has none.
// about describes the file; what it leaves out is measured. from is where it
// came from, for the history. It returns the file's path.
func (l *Library) PlaceFile(ctx context.Context, chapterID int64, src string, about model.ChapterFile, from string) (string, error) {
	var ch model.Chapter
	if err := l.db.NewSelect().Model(&ch).Where("id = ?", chapterID).Scan(ctx); err != nil {
		return "", err
	}
	defer RLockSeries(ch.SeriesID)()
	// read again under the lock: a rename or a download may just have ended
	if err := l.db.NewSelect().Model(&ch).Where("id = ?", chapterID).Scan(ctx); err != nil {
		return "", err
	}
	if ch.FileID != nil {
		return "", ErrHasFile
	}
	var series model.Series
	if err := l.db.NewSelect().Model(&series).Where("id = ?", ch.SeriesID).Scan(ctx); err != nil {
		return "", err
	}
	now := time.Now().UTC()
	f := about
	f.ID, f.ChapterID, f.SeriesID, f.ReleaseID, f.ImportedAt = 0, ch.ID, series.ID, nil, now
	pages, err := cbz.List(src)
	if err != nil || len(pages) == 0 {
		return "", ErrBadArchive
	}
	if f.SHA256 == "" || f.PageCount != len(pages) || f.AvgWidth == 0 || f.Format == "" {
		if err := measureFile(src, &f); err != nil {
			return "", fmt.Errorf("%w: %v", ErrBadArchive, err)
		}
	}
	if f.SizeOriginal == 0 {
		f.SizeOriginal = f.Size
	}
	if f.ProcessParams != "" {
		f.ProcessState, f.ProcessedAt = model.ProcessDone, &now
	}

	dir, err := l.EnsureSeriesDir(ctx, &series)
	if err != nil {
		return "", err
	}
	mm, _ := l.settings.MediaManagement(ctx)
	if mm.MinFreeSpaceMB > 0 && libfs.IsLocal(dir) {
		if free, err := fsutil.FreeSpace(dir); err == nil && free < uint64(mm.MinFreeSpaceMB)<<20+uint64(f.Size) {
			return "", fmt.Errorf("not enough free space in %s (%d MB free, %d MB must stay free)", dir, free>>20, mm.MinFreeSpaceMB)
		}
	}
	if f.RelativePath, err = l.FreeChapterFileName(ctx, &series, &ch, &model.ChapterRelease{Scanlator: f.Scanlator}, f.SourceName); err != nil {
		return "", err
	}
	target := filepath.Join(dir, f.RelativePath)
	replaced := ""
	if _, err := libfs.Stat(target); err == nil {
		// a file the library doesn't know is in the way
		if replaced, err = l.Recycle(ctx, target, series.Path, true, RecycleInfo{Series: &series, Reason: "upgraded"}); err != nil {
			return "", err
		}
	} else if !errors.Is(err, os.ErrNotExist) {
		return "", err
	}
	fmode, _ := l.Modes(ctx)
	if err := libfs.CopyFile(src, target, fmode); err != nil {
		return "", err
	}
	err = l.db.RunInTx(ctx, nil, func(ctx context.Context, tx bun.Tx) error {
		if _, err := tx.NewDelete().Model((*model.ChapterFile)(nil)).Where("chapter_id = ?", ch.ID).Exec(ctx); err != nil {
			return err
		}
		if _, err := tx.NewInsert().Model(&f).Exec(ctx); err != nil {
			return err
		}
		res, err := tx.NewUpdate().Model((*model.Chapter)(nil)).Set("file_id = ?", f.ID).Set("state = ?", model.ChapterImported).
			Set("cleaned_at = NULL").Set("updated_at = ?", now).Where("id = ? AND file_id IS NULL", ch.ID).Exec(ctx)
		if err != nil {
			return err
		}
		if n, err := res.RowsAffected(); err != nil {
			return err
		} else if n == 0 {
			return ErrHasFile
		}
		return history.Record(ctx, tx, series.ID, &ch.ID, model.HistoryImported, from, map[string]string{
			"path": f.RelativePath, "size": strconv.FormatInt(f.Size, 10), "pages": strconv.Itoa(f.PageCount),
			"source": f.SourceName, "scanlator": f.Scanlator})
	})
	if err != nil {
		// a download that finished at the same moment may own the path now
		n, cerr := l.db.NewSelect().Model((*model.ChapterFile)(nil)).Where("series_id = ? AND relative_path = ?", series.ID, f.RelativePath).Count(ctx)
		if cerr != nil {
			return "", errors.Join(err, cerr)
		}
		if n == 0 {
			_ = libfs.Remove(target)
			if replaced != "" {
				err = errors.Join(err, fsutil.LinkOrCopy(replaced, target))
			}
		}
		return "", err
	}
	return target, nil
}
