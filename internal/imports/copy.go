package imports

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"sync"
	"time"

	"github.com/uptrace/bun"

	"github.com/Asion001/mangarr/internal/backupimport"
	"github.com/Asion001/mangarr/internal/library"
	"github.com/Asion001/mangarr/internal/model"
	"github.com/Asion001/mangarr/internal/readstate"
)

const (
	// copyAtOnce is how many files are copied at the same time.
	copyAtOnce = 3
	// copyAttempts is how often one file is tried before its chapter is
	// downloaded from the title's sources instead.
	copyAttempts = 3
)

// CopyCommand is the job that copies chapter files (see CopyFiles).
const CopyCommand = "CopyImportFiles"

// CopyProgress is how far the copying of an import's chapter files is.
type CopyProgress struct {
	Waiting int `json:"waiting"`
	Done    int `json:"done"`
	// Failed chapters are downloaded from the title's sources instead.
	Failed int `json:"failed"`
	// Skipped chapters got a file here before theirs was copied.
	Skipped   int   `json:"skipped"`
	DoneBytes int64 `json:"doneBytes"`
	AllBytes  int64 `json:"allBytes"`
	Paused    bool  `json:"paused"`
	// Connected is whether the other server's API key is still known.
	Connected bool `json:"connected"`
}

// Copying sums up the chapter files of an import; nil when it has none.
func (s *Service) Copying(ctx context.Context, imp *model.Import) (*CopyProgress, error) {
	var rows []struct {
		State string `bun:"state"`
		N     int    `bun:"n"`
		Bytes int64  `bun:"bytes"`
	}
	if err := s.DB.NewSelect().Model((*model.ImportFile)(nil)).Column("state").ColumnExpr("COUNT(*) AS n").ColumnExpr("CAST(SUM(size) AS BIGINT) AS bytes").
		Where("import_id = ?", imp.ID).Group("state").Scan(ctx, &rows); err != nil {
		return nil, err
	}
	if len(rows) == 0 {
		return nil, nil
	}
	p := &CopyProgress{Paused: imp.CopyPaused, Connected: imp.RemoteKey != ""}
	for _, r := range rows {
		switch r.State {
		case model.CopyWaiting:
			p.Waiting, p.AllBytes = r.N, p.AllBytes+r.Bytes
		case model.CopyDone:
			p.Done, p.DoneBytes, p.AllBytes = r.N, r.Bytes, p.AllBytes+r.Bytes
		case model.CopyFailed:
			p.Failed = r.N
		case model.CopySkipped:
			p.Skipped = r.N
		}
	}
	return p, nil
}

// TitleCopy is how far the copying of one title's chapter files is.
type TitleCopy struct {
	Waiting int `json:"waiting"`
	Done    int `json:"done"`
	Failed  int `json:"failed"`
}

// TitleCopies counts an import's chapter files per series.
func (s *Service) TitleCopies(ctx context.Context, id int64) (map[int64]*TitleCopy, error) {
	var rows []struct {
		SeriesID int64  `bun:"series_id"`
		State    string `bun:"state"`
		N        int    `bun:"n"`
	}
	if err := s.DB.NewSelect().Model((*model.ImportFile)(nil)).Column("series_id", "state").ColumnExpr("COUNT(*) AS n").
		Where("import_id = ?", id).Group("series_id", "state").Scan(ctx, &rows); err != nil {
		return nil, err
	}
	out := map[int64]*TitleCopy{}
	for _, r := range rows {
		c := out[r.SeriesID]
		if c == nil {
			c = &TitleCopy{}
			out[r.SeriesID] = c
		}
		switch r.State {
		case model.CopyWaiting:
			c.Waiting = r.N
		case model.CopyDone:
			c.Done = r.N
		case model.CopyFailed:
			c.Failed = r.N
		}
	}
	return out, nil
}

// startCopy queues the copying of an import's files, if it has any.
func (s *Service) startCopy(ctx context.Context, id int64) {
	if n, err := s.waiting(ctx, id); err != nil || n == 0 {
		s.forgetKey(ctx, id)
		return
	}
	if s.Push != nil {
		if err := s.Push(ctx, CopyCommand, nil); err != nil {
			s.Log.Warn("queue the copying of chapter files", "import", id, "err", err)
		}
	}
}

func (s *Service) waiting(ctx context.Context, id int64) (int, error) {
	n, err := s.DB.NewSelect().Model((*model.ImportFile)(nil)).Where("import_id = ? AND state = ?", id, model.CopyWaiting).Count(ctx)
	return int(n), err
}

// forgetKey drops the other server's API key of a finished import that has
// nothing left to copy.
func (s *Service) forgetKey(ctx context.Context, id int64) {
	_, err := s.DB.NewUpdate().Model((*model.Import)(nil)).Set("remote_key = ''").
		Where("id = ? AND status = ? AND remote_key <> ''", id, model.ImportDone).
		Where("NOT EXISTS (SELECT 1 FROM import_files AS f WHERE f.import_id = ? AND f.state = ?)", id, model.CopyWaiting).Exec(ctx)
	if err != nil {
		s.Log.Warn("drop the other server's API key", "import", id, "err", err)
	}
}

// PauseCopy holds or continues the copying of an import's chapter files.
func (s *Service) PauseCopy(ctx context.Context, id int64, paused bool) error {
	if _, err := s.Get(ctx, id); err != nil {
		return err
	}
	if _, err := s.DB.NewUpdate().Model((*model.Import)(nil)).Set("copy_paused = ?", paused).Where("id = ?", id).Exec(ctx); err != nil {
		return err
	}
	s.Bus.Changed("import", "updated", id)
	if !paused {
		s.startCopy(ctx, id)
	}
	return nil
}

// Reconnect sets how to reach the other server again: it moved, its key
// changed, or the key was dropped after the import finished.
func (s *Service) Reconnect(ctx context.Context, id int64, address, key string) error {
	imp, err := s.Get(ctx, id)
	if err != nil {
		return err
	}
	r, err := newRemote(address, key)
	if err != nil {
		return err
	}
	// the library is read again: chapter ids only mean something there, so
	// it has to be the same server
	b, err := s.remoteLibrary(ctx, r)
	if err != nil {
		return err
	}
	if same, err := s.sameServer(ctx, imp.ID, b.Entries); err != nil {
		return err
	} else if !same {
		return stopped("%s has another library than this import; import it anew instead", r.host())
	}
	if _, err := s.DB.NewUpdate().Model((*model.Import)(nil)).Set("remote_url = ?", r.base.String()).Set("remote_key = ?", r.key).Set("error = ''").
		Where("id = ?", id).Exec(ctx); err != nil {
		return err
	}
	s.Bus.Changed("import", "updated", id)
	if n, err := s.waiting(ctx, id); err == nil && n > 0 {
		s.startCopy(ctx, id)
	}
	return nil
}

// sameServer reports whether entries come from the server an import was read
// from: most of its chapters have the same ids there.
func (s *Service) sameServer(ctx context.Context, id int64, entries []backupimport.BackupManga) (bool, error) {
	keys := map[int64]string{}
	for _, e := range entries {
		for _, c := range e.Chapters {
			if c.Mangarr != nil {
				keys[c.Mangarr.ID] = c.Mangarr.Key
			}
		}
	}
	var mine []model.ImportEntry
	if err := s.DB.NewSelect().Model(&mine).Column("data").Where("import_id = ?", id).Scan(ctx); err != nil {
		return false, err
	}
	same, all := 0, 0
	for _, e := range mine {
		for _, c := range e.Data.Chapters {
			if c.Mangarr != nil {
				all++
				if keys[c.Mangarr.ID] == c.Mangarr.Key {
					same++
				}
			}
		}
	}
	return same*2 > all, nil
}

// CopyFiles copies the chapter files imports wait for from the other
// servers. It stops when nothing is left, an import is paused or its server
// can't be reached; the rest is tried again later.
func (s *Service) CopyFiles(ctx context.Context, progress func(string)) error {
	var ids []int64
	if err := s.DB.NewSelect().Model((*model.Import)(nil)).Column("id").Where("copy_paused = ? AND remote_key <> ''", false).
		Where("EXISTS (SELECT 1 FROM import_files AS f WHERE f.import_id = import.id AND f.state = ?)", model.CopyWaiting).
		Order("id").Scan(ctx, &ids); err != nil {
		return err
	}
	var errs []error
	for _, id := range ids {
		if err := s.copyImport(ctx, id, progress); err != nil {
			errs = append(errs, err)
		}
	}
	return errors.Join(errs...)
}

func (s *Service) copyImport(ctx context.Context, id int64, progress func(string)) error {
	touched := map[int64]bool{}
	defer func() {
		for seriesID := range touched {
			s.copiedInto(context.WithoutCancel(ctx), id, seriesID)
		}
	}()
	copied := 0
	var told time.Time
	// titles whose folder doesn't take files now: the others go on, unless
	// it is no title's folder in particular (a full disk)
	stuck, failing := []int64{}, 0
	var lastErr error
	for {
		if err := ctx.Err(); err != nil {
			return err
		}
		if s.Held != nil && s.Held() {
			return nil
		}
		imp, err := s.Get(ctx, id)
		if errors.Is(err, ErrNotFound) {
			return nil // deleted meanwhile
		}
		if err != nil {
			return err
		}
		if imp.CopyPaused || imp.RemoteKey == "" {
			return nil
		}
		var files []model.ImportFile
		q := s.DB.NewSelect().Model(&files).Where("import_id = ? AND state = ?", id, model.CopyWaiting)
		if len(stuck) > 0 {
			q = q.Where("series_id NOT IN (?)", bun.List(stuck))
		}
		if err := q.Order("attempts", "id").Limit(copyAtOnce).Scan(ctx); err != nil {
			return err
		}
		if len(files) == 0 && lastErr != nil {
			return s.copyStopped(ctx, imp, lastErr)
		}
		if len(files) == 0 {
			s.forgetKey(ctx, id)
			s.Bus.Changed("import", "updated", id)
			return nil
		}
		r, err := newRemote(imp.RemoteURL, imp.RemoteKey)
		if err != nil {
			return s.copyStopped(ctx, imp, err)
		}
		errs := make([]error, len(files))
		var wg sync.WaitGroup
		for i := range files {
			wg.Add(1)
			go func() {
				defer wg.Done()
				errs[i] = s.copyFile(ctx, r, &files[i])
			}()
		}
		wg.Wait()
		if err := ctx.Err(); err != nil {
			return err
		}
		for i := range files {
			if files[i].State != model.CopyWaiting {
				touched[files[i].SeriesID] = true
				copied++
			}
		}
		placed := false
		for i, err := range errs {
			var pe placeError
			switch {
			case err == nil:
				placed = placed || files[i].State == model.CopyDone
			case errors.As(err, &pe):
				lastErr = err
				if !slices.Contains(stuck, files[i].SeriesID) {
					stuck = append(stuck, files[i].SeriesID)
					failing++
				}
			default:
				return s.copyStopped(ctx, imp, err)
			}
		}
		if placed {
			failing = 0
		}
		if failing >= copyAtOnce {
			return s.copyStopped(ctx, imp, lastErr)
		}
		if imp.Error != "" {
			s.setError(ctx, imp, "")
		}
		if progress != nil {
			if left, err := s.waiting(ctx, id); err == nil {
				progress(fmt.Sprintf("copied %d chapters, %d left", copied, left))
			}
		}
		if time.Since(told) > 3*time.Second { // open pages read the whole import again
			told = time.Now()
			s.Bus.Changed("import", "updated", id)
		}
	}
}

// placeError is a file that arrived but couldn't be put into the library.
type placeError struct{ error }

func (e placeError) Unwrap() error { return e.error }

// copyStopped notes why an import's copying stopped for now.
func (s *Service) copyStopped(ctx context.Context, imp *model.Import, err error) error {
	s.setError(ctx, imp, "Copying chapters stopped and is tried again every 10 minutes: "+err.Error())
	return err
}

func (s *Service) setError(ctx context.Context, imp *model.Import, msg string) {
	if _, err := s.DB.NewUpdate().Model((*model.Import)(nil)).Set("error = ?", msg).Where("id = ?", imp.ID).Exec(ctx); err != nil {
		s.Log.Warn("save import error", "err", err)
	}
	s.Bus.Changed("import", "updated", imp.ID)
}

// copyFile copies one chapter file. It returns an error only when the others
// can't be copied now either; a problem with this file is kept in its row.
func (s *Service) copyFile(ctx context.Context, r *remote, f *model.ImportFile) error {
	var ch model.Chapter
	err := s.DB.NewSelect().Model(&ch).Column("id", "file_id").Where("id = ?", f.ChapterID).Scan(ctx)
	if errors.Is(err, sql.ErrNoRows) || (err == nil && ch.FileID != nil) {
		return s.finishCopy(ctx, f, model.CopySkipped, "")
	}
	if err != nil {
		return err
	}
	path, size, sum, err := s.chapterFile(ctx, r, f.RemoteID)
	if err == nil {
		defer os.Remove(path)
		about := model.ChapterFile{Size: size, SHA256: sum, Scanlator: f.File.Scanlator, SourceName: f.File.SourceName}
		if sum == f.File.SHA256 { // else it changed there since: measured again
			about.PageCount, about.AvgWidth, about.Format, about.SourcePages = f.File.Pages, f.File.AvgWidth, f.File.Format, f.File.SourcePages
			about.Upscaled, about.UpscaleModel, about.ProcessParams = f.File.Upscaled, f.File.UpscaleModel, f.File.ProcessParams
			about.SizeBefore, about.SizeOriginal = f.File.SizeBefore, f.File.SizeOriginal
		}
		var target string
		target, err = s.Place(ctx, f.ChapterID, path, about, "copied from "+r.host())
		switch {
		case err == nil:
			if s.Placed != nil {
				s.Placed(f.SeriesID, target)
			}
			return s.finishCopy(ctx, f, model.CopyDone, "")
		case errors.Is(err, library.ErrHasFile), errors.Is(err, sql.ErrNoRows):
			return s.finishCopy(ctx, f, model.CopySkipped, "")
		case !errors.Is(err, library.ErrBadArchive):
			return placeError{err}
		}
	}
	if ctx.Err() != nil {
		return nil
	}
	var re *RemoteError
	var local localError
	if (errors.As(err, &re) && re.Stop) || errors.As(err, &local) {
		return err
	}
	f.Attempts++
	if gone := re != nil && re.Gone; !gone && f.Attempts < copyAttempts {
		return s.finishCopy(ctx, f, model.CopyWaiting, err.Error())
	}
	s.Log.Warn("a chapter file couldn't be copied; its sources are asked for it", "series", f.SeriesID, "chapter", f.ChapterID, "err", err)
	if err := s.finishCopy(ctx, f, model.CopyFailed, err.Error()); err != nil {
		return err
	}
	if s.Grab != nil {
		if err := s.Grab(ctx, f.SeriesID, []int64{f.ChapterID}); err != nil {
			s.Log.Warn("download a chapter that couldn't be copied", "chapter", f.ChapterID, "err", err)
		}
	}
	return nil
}

func (s *Service) finishCopy(ctx context.Context, f *model.ImportFile, state, msg string) error {
	f.State, f.Error, f.UpdatedAt = state, msg, time.Now().UTC()
	_, err := s.DB.NewUpdate().Model(f).Column("state", "attempts", "error", "updated_at").WherePK().Exec(ctx)
	return err
}

// copiedInto finishes a title some chapters were copied into: progress that
// stopped on a chapter's last page counts as read now its pages are known,
// and reader servers get the imported progress.
func (s *Service) copiedInto(ctx context.Context, importID, seriesID int64) {
	if _, err := readstate.FinishLastPages(ctx, s.DB, seriesID, time.Now().UTC()); err != nil {
		s.Log.Warn("finish imported last pages", "series", seriesID, "err", err)
	}
	if imp, err := s.Get(ctx, importID); err == nil && imp.Options.PushProgress && s.Push != nil {
		if n, err := s.DB.NewSelect().Model((*model.ChapterReadState)(nil)).Where("series_id = ? AND origin = ?", seriesID, model.ReadOriginBackup).Count(ctx); err == nil && n > 0 {
			_ = s.Push(ctx, "RestoreProgress", map[string]any{"seriesId": seriesID})
		}
	}
	s.Bus.Changed("series", "updated", seriesID)
}

// cleanCopies removes files left by a copy a restart interrupted.
func (s *Service) cleanCopies() {
	left, _ := filepath.Glob(filepath.Join(s.Dir, TempPattern))
	for _, p := range left {
		_ = os.Remove(p)
	}
}

// PendingCopies reports whether any import still waits for chapter files.
func (s *Service) PendingCopies(ctx context.Context) bool {
	ok, err := s.DB.NewSelect().Model((*model.ImportFile)(nil)).Where("state = ?", model.CopyWaiting).Exists(ctx)
	return err == nil && ok
}
