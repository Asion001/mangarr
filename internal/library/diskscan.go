package library

import (
	"context"
	"database/sql"
	"errors"
	"os"
	"path/filepath"
	"time"

	"github.com/uptrace/bun"

	"github.com/Asion001/mangarr/internal/history"
	"github.com/Asion001/mangarr/internal/libfs"
	"github.com/Asion001/mangarr/internal/model"
)

type ScanResult struct {
	Series  int `json:"series"`
	Checked int `json:"checked"`
	Missing int `json:"missing"`
}

// DiskScan verifies that every tracked chapter file still exists. Missing
// files are untracked and their chapters become missing again (and will be
// re-downloaded if monitored); cleaned chapters are left alone.
func (l *Library) DiskScan(ctx context.Context, seriesID int64) (ScanResult, error) {
	var res ScanResult
	var list []model.Series
	q := l.db.NewSelect().Model(&list).Where("preview = ?", false) // previews have no files
	if seriesID > 0 {
		q = q.Where("id = ?", seriesID)
	}
	if err := q.Scan(ctx); err != nil {
		return res, err
	}
	empty := map[string]bool{} // which root folders have nothing in them
	for i := range list {
		if err := l.scanSeries(ctx, &list[i], empty, &res); err != nil {
			return res, err
		}
	}
	return res, nil
}

func (l *Library) scanSeries(ctx context.Context, s *model.Series, empty map[string]bool, res *ScanResult) error {
	// a move or rename would look like missing files; the series may have
	// moved while the scan got here
	defer RLockSeries(s.ID)()
	if err := l.db.NewSelect().Model(s).Column("root_folder_id", "path").WherePK().Scan(ctx); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil // deleted meanwhile
		}
		return err
	}
	dir, err := l.SeriesDir(ctx, s)
	if err != nil {
		return nil
	}
	// An unreachable root (unmounted share) must not untrack everything.
	rf, err := l.RootFolder(ctx, s.RootFolderID)
	if err != nil {
		return nil
	}
	if _, err := libfs.Stat(rf.Path); err != nil {
		l.log.Warn("disk scan: root folder not accessible, skipping", "root", rf.Path, "err", err)
		return nil
	}
	// nor the empty folder a share is usually mounted on
	if _, ok := empty[rf.Path]; !ok {
		entries, err := libfs.ReadDir(rf.Path)
		empty[rf.Path] = err != nil || len(entries) == 0
		if empty[rf.Path] {
			l.log.Warn("disk scan: root folder is empty, skipping (is the disk mounted?)", "root", rf.Path, "err", err)
		}
	}
	if empty[rf.Path] {
		return nil
	}
	res.Series++
	var files []model.ChapterFile
	if err := l.db.NewSelect().Model(&files).Where("series_id = ?", s.ID).Scan(ctx); err != nil {
		return err
	}
	for _, f := range files {
		res.Checked++
		if _, err := libfs.Stat(filepath.Join(dir, f.RelativePath)); !errors.Is(err, os.ErrNotExist) {
			continue
		}
		res.Missing++
		err := l.db.RunInTx(ctx, nil, func(ctx context.Context, tx bun.Tx) error {
			if _, err := tx.NewDelete().Model((*model.ChapterFile)(nil)).Where("id = ?", f.ID).Exec(ctx); err != nil {
				return err
			}
			if _, err := tx.NewUpdate().Model((*model.Chapter)(nil)).Set("file_id = NULL").
				Set("state = CASE WHEN state = ? THEN state ELSE ? END", model.ChapterCleaned, model.ChapterMissing).
				Set("updated_at = ?", time.Now().UTC()).Where("id = ?", f.ChapterID).Exec(ctx); err != nil {
				return err
			}
			chID := f.ChapterID
			return history.Record(ctx, tx, s.ID, &chID, model.HistoryDeleted, f.RelativePath, map[string]string{"reason": "file missing on disk"})
		})
		if err != nil {
			return err
		}
	}
	return nil
}
