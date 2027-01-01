package app

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"sync"
	"time"

	"github.com/uptrace/bun"

	"github.com/Asion001/mangarr/internal/config"
	"github.com/Asion001/mangarr/internal/downloads"
	"github.com/Asion001/mangarr/internal/events"
	"github.com/Asion001/mangarr/internal/health"
	"github.com/Asion001/mangarr/internal/imageenc"
	"github.com/Asion001/mangarr/internal/jobs"
	"github.com/Asion001/mangarr/internal/model"
	"github.com/Asion001/mangarr/internal/processing"
	"github.com/Asion001/mangarr/internal/upscaling"
)

// BacklogPriority queues background processing behind downloads.
const BacklogPriority = -100

// ProcessAheadPriority queues processing of the chapters a reader comes to
// next ahead of downloads, behind chapters being opened (PriorityReading).
const ProcessAheadPriority = 50

// wireProcess connects upscaling and re-encoding to the download manager
// and registers the background processing commands.
func (a *App) wireProcess(ctx context.Context) error {
	if a.Encoder == nil {
		a.Encoder = imageenc.Detect()
	}
	a.Processing = processing.New(upscaling.New(a.Modules), a.Encoder)
	a.Processing.Guard = processing.NewGuard(a.Settings, a.Modules, a.Bus, a.Log.With("component", "processing"))
	a.Processing.Up.Routes, a.Processing.Up.Pick = a.upscaleRoutes, a.pickUpscaler
	a.Downloads.Processor = a.Processing
	// with MANGARR_PROCESSING=workers, or this server's own work switched
	// off in System → Workers, the image work runs on a worker with the
	// encode role; this process only hands the pages over and imports what
	// comes back
	remote := &processing.Remote{Tasks: a.Tasks, Guard: a.Processing.Guard, Route: a.routeChapter}
	a.Downloads.Processor = &processing.Switch{Local: a.Processing, UseRemote: a.ProcessesOnWorkers, Remote: remote}
	// with no worker to hand them to, processing jobs wait in the queue,
	// which says so once (#89)
	a.Downloads.ProcessingWait = func(ctx context.Context) error {
		if !a.ProcessesOnWorkers(ctx) {
			return nil
		}
		return remote.Wait(ctx)
	}
	// a worker that packages a chapter itself (library on object storage)
	// may also process it, unless that needs an upscaler or encoding is
	// paused: those pages take the usual way
	a.Downloads.DirectProcess = func(ctx context.Context, cfg model.ProfileConfig, pages []downloads.PageFile) bool {
		if cfg.Upscale.Enabled {
			for _, p := range pages {
				if upscaling.NeedsUpscale(p, cfg.Upscale.MinWidth) {
					return false
				}
			}
		}
		if cfg.Encode.Format != "" && cfg.Encode.Format != "keep" {
			if blocked, _ := a.Processing.Guard.Blocked(); blocked {
				return false
			}
		}
		return true
	}
	if a.Cfg.Processing == config.ProcessingWorkers {
		a.Log.Info("processing runs on workers (MANGARR_PROCESSING=workers)")
	}
	if a.Cfg.Mode == config.ModeServer {
		// MANGARR_MODE=server upscales nowhere in this process, even when
		// the built-in upscaler was set up by an earlier integrated run
		a.Processing.Up.Online = func(def model.ProviderDefinition) bool { return def.Implementation != "local" }
	}
	a.Health.AddCheck(a.processingHealth)
	a.wireComparing()
	if err := a.wireUpscalers(ctx); err != nil {
		return err
	}
	if err := a.wireOrganize(ctx); err != nil {
		return err
	}
	if err := a.wireImports(ctx); err != nil {
		return err
	}
	if err := a.wireReading(ctx); err != nil {
		return err
	}

	existing := func(ctx context.Context, r *jobs.Run) error {
		var body struct {
			SeriesID   int64   `json:"seriesId"`
			ChapterIDs []int64 `json:"chapterIds"`
			ProfileID  int64   `json:"profileId"`
			// Force re-processes files already processed with the current settings.
			Force bool `json:"force"`
		}
		if err := r.Body(&body); err != nil {
			return err
		}
		q := a.DB.NewUpdate().Model((*model.ChapterFile)(nil)).Set("process_params = ?", model.ProcessForce).
			Set("process_attempts = 0").Set("process_retry_at = NULL")
		switch {
		case body.SeriesID > 0:
			q = q.Where("series_id = ?", body.SeriesID)
		case body.ProfileID > 0:
			q = q.Where("series_id IN (SELECT id FROM series WHERE profile_id = ?)", body.ProfileID)
		default: // the whole library (Run on the Tasks page): series whose profile processes pages
			var profiles []model.Profile
			if err := a.DB.NewSelect().Model(&profiles).Scan(ctx); err != nil {
				return err
			}
			var ids []int64
			for _, p := range profiles {
				if p.Config.ProcessParams() != "" {
					ids = append(ids, p.ID)
				}
			}
			if len(ids) == 0 {
				r.Progress("no profile upscales or re-encodes pages")
				return nil
			}
			q = q.Where("series_id IN (SELECT id FROM series WHERE profile_id IN (?))", bun.List(ids))
		}
		if len(body.ChapterIDs) > 0 {
			q = q.Where("chapter_id IN (?)", bun.List(body.ChapterIDs))
		}
		if !body.Force {
			q = q.Where("process_state <> ? OR process_params = ''", model.ProcessDone)
		}
		res, err := q.Exec(ctx)
		if err != nil {
			return err
		}
		n, _ := res.RowsAffected()
		r.Progress("marked %d chapters for processing", n)
		queued, err := a.processBacklog(ctx)
		if err == nil {
			r.Progress("marked %d chapters for processing, queued %d", n, queued)
		}
		return err
	}
	for _, name := range []string{"ProcessExisting", "UpscaleExisting"} {
		a.Queue.Register(jobs.Definition{Name: name, Description: "Process already downloaded chapters (of a series, or the whole library) with their profile's upscaling and re-encoding settings",
			Handler: existing})
	}
	a.Queue.Register(jobs.Definition{Name: "ProcessBacklog", Description: "Queue background upscaling/re-encoding of chapters that need it",
		Handler: func(ctx context.Context, r *jobs.Run) error {
			n, err := a.processBacklog(ctx)
			if err == nil {
				r.Progress("queued %d chapters for processing", n)
			}
			return err
		}})
	if err := a.Scheduler.Add(ctx, jobs.Task{Name: "ProcessBacklog", Interval: 30 * time.Minute}); err != nil {
		return err
	}

	// a new or re-enabled upscaler may unblock waiting chapters
	var mu sync.Mutex
	var pending *time.Timer
	a.Modules.OnChange(func() {
		mu.Lock()
		defer mu.Unlock()
		if pending != nil {
			pending.Stop()
		}
		pending = time.AfterFunc(5*time.Second, func() { a.PushProcessBacklog(context.Background(), "modules-changed") })
	})

	// a chapter imported unprocessed (background timing) is queued for
	// processing right away instead of waiting for the next sweep
	var importedMu sync.Mutex
	imported := map[int64]bool{}
	a.Bus.Subscribe(func(e events.Event) {
		if e.SeriesID == 0 {
			return
		}
		importedMu.Lock()
		defer importedMu.Unlock()
		if imported[e.SeriesID] {
			return
		}
		imported[e.SeriesID] = true
		id := e.SeriesID
		time.AfterFunc(ImportedProcessDelay, func() {
			importedMu.Lock()
			delete(imported, id)
			importedMu.Unlock()
			if n, err := a.processBacklogSeries(ctx, id); err != nil && ctx.Err() == nil {
				a.Log.Warn("could not queue processing of imported chapters", "seriesId", id, "err", err)
			} else if n > 0 {
				a.Log.Debug("queued processing of imported chapters", "seriesId", id, "chapters", n)
			}
		})
	}, events.ChapterImported, events.ChapterUpgraded)
	return nil
}

// ImportedProcessDelay gathers chapters of a series imported close together
// into one look for processing work.
var ImportedProcessDelay = 2 * time.Second

// ProcessesOnWorkers reports whether pages are processed by the workers
// rather than in this process: MANGARR_PROCESSING=workers, or this
// server's own work switched off in System → Workers.
func (a *App) ProcessesOnWorkers(ctx context.Context) bool {
	if a.Cfg.Processing == config.ProcessingWorkers {
		return true
	}
	dl, err := a.Settings.Downloads(ctx)
	return err == nil && dl.LocalOff()
}

// PushProcessBacklog asks the backlog to look for work (e.g. after profile changes).
func (a *App) PushProcessBacklog(ctx context.Context, trigger string) {
	_, _ = a.Queue.Push(context.WithoutCancel(ctx), "ProcessBacklog", nil, trigger)
}

// processBacklog queues processing jobs for files whose profile settings
// changed since they were processed (or that were never processed).
func (a *App) processBacklog(ctx context.Context) (int, error) {
	return a.processBacklogSeries(ctx, 0)
}

// processBacklogSeries is processBacklog for one series (0: all of them).
func (a *App) processBacklogSeries(ctx context.Context, seriesID int64) (int, error) {
	var profiles []model.Profile
	pq := a.DB.NewSelect().Model(&profiles)
	if seriesID > 0 {
		pq = pq.Where("id IN (SELECT profile_id FROM series WHERE id = ?)", seriesID)
	}
	if err := pq.Scan(ctx); err != nil {
		return 0, err
	}
	queued := 0
	now := time.Now().UTC()
	// a chapter that was just downloaded is processed for whoever asked for it
	var whose map[int64]model.RequestedBy
	if seriesID > 0 {
		var err error
		if whose, err = a.DLQueue.JustDownloadedFor(ctx, seriesID, now.Add(-10*time.Minute)); err != nil {
			return 0, err
		}
	}
	for _, p := range profiles {
		params := p.Config.ProcessParams()
		if params == "" {
			continue
		}
		var files []model.ChapterFile
		q := a.DB.NewSelect().Model(&files).
			Where("process_params <> ?", params).
			Where("series_id IN (SELECT id FROM series WHERE profile_id = ?)", p.ID).
			Where("(process_retry_at IS NULL OR process_retry_at <= ?)", now).
			Where("process_attempts < ?", downloads.MaxProcessAttempts).
			Where("NOT EXISTS (SELECT 1 FROM download_jobs j WHERE j.chapter_id = chapter_file.chapter_id AND j.status IN (?))", bun.List(downloads.ActiveStatuses()))
		if seriesID > 0 {
			q = q.Where("series_id = ?", seriesID)
		}
		if !p.Config.ProcessExisting && p.Config.ProcessChangedAt != nil {
			// only chapters imported since processing was set up, unless asked
			q = q.Where("(imported_at >= ? OR process_params = ?)", p.Config.ProcessChangedAt.UTC(), model.ProcessForce)
		}
		if err := q.OrderExpr("imported_at DESC").Scan(ctx); err != nil {
			return queued, err
		}
		created, err := a.DLQueue.EnqueueReprocessFor(ctx, files, BacklogPriority, whose)
		queued += created
		if err != nil {
			return queued, err
		}
	}
	return queued, nil
}

// processAhead queues processing of the files of chapters a reader comes
// to next (read ahead) that their profile would still upscale or
// re-encode, including files from before processing was set up, which the
// backlog leaves alone; ones already waiting in the backlog move up. Files
// processed with older settings stay as they are, as in the backlog.
func (a *App) processAhead(ctx context.Context, seriesID int64, chapterIDs []int64) (int, error) {
	if len(chapterIDs) == 0 {
		return 0, nil
	}
	var p model.Profile
	if err := a.DB.NewSelect().Model(&p).Where("id IN (SELECT profile_id FROM series WHERE id = ?)", seriesID).Scan(ctx); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return 0, nil
		}
		return 0, err
	}
	params := p.Config.ProcessParams()
	if params == "" {
		return 0, nil
	}
	var files []model.ChapterFile
	q := a.DB.NewSelect().Model(&files)
	if !p.Config.ProcessExisting && p.Config.ProcessChangedAt != nil {
		q = q.Where("(process_params IN ('', ?) OR imported_at >= ?)", model.ProcessForce, p.Config.ProcessChangedAt.UTC())
	}
	if err := q.Where("series_id = ? AND chapter_id IN (?)", seriesID, bun.List(chapterIDs)).
		Where("process_params <> ?", params).
		Where("(process_retry_at IS NULL OR process_retry_at <= ?)", time.Now().UTC()).
		Where("process_attempts < ?", downloads.MaxProcessAttempts).
		Where("NOT EXISTS (SELECT 1 FROM download_jobs j WHERE j.chapter_id = chapter_file.chapter_id AND j.status IN (?) AND j.status <> ?)",
			bun.List(downloads.ActiveStatuses()), model.JobQueued).
		Scan(ctx); err != nil {
		return 0, err
	}
	var fresh []model.ChapterFile
	queued := map[int64]bool{}
	for _, f := range files {
		waiting, err := a.DB.NewSelect().Model((*model.DownloadJob)(nil)).Where("chapter_id = ? AND status = ? AND kind <> ?", f.ChapterID, model.JobQueued, model.JobKindCompare).Exists(ctx)
		if err != nil {
			return 0, err
		}
		switch {
		case waiting && !queued[f.ChapterID]:
			queued[f.ChapterID] = true
			if err := a.DLQueue.Raise(ctx, f.ChapterID, ProcessAheadPriority); err != nil {
				return 0, err
			}
		case !waiting:
			fresh = append(fresh, f)
		}
	}
	created, err := a.DLQueue.EnqueueReprocessFiles(ctx, fresh, ProcessAheadPriority)
	return created + len(queued), err
}

// processingHealth reports paused re-encoding and missing or slow encoders.
func (a *App) processingHealth(ctx context.Context) []health.Check {
	var out []health.Check
	if blocked, reason := a.Processing.Guard.Blocked(); blocked {
		out = append(out, health.Check{Source: "Processing", Type: health.Error, Link: "/settings/profiles",
			Message: "Re-encoding is paused: " + reason})
	}
	if dl, err := a.Settings.Downloads(ctx); err == nil && dl.LocalOff() {
		if ok, err := a.Tasks.CanDo(ctx, model.TaskDownload); err == nil && !ok {
			out = append(out, health.Check{Source: "Workers", Type: health.Warning, Link: "/system/workers",
				Message: "This server's own work is switched off and no worker with the download role is online: downloads wait until one is"})
		}
	}
	var profiles []model.Profile
	_ = a.DB.NewSelect().Model(&profiles).Scan(ctx)
	if a.ProcessesOnWorkers(ctx) {
		// the encoders that matter are the workers'; what matters here is
		// that one is around
		for _, p := range profiles {
			if p.Config.ProcessParams() == "" {
				continue
			}
			if ok, err := a.Tasks.CanDo(ctx, model.TaskEncode); err == nil && !ok {
				out = append(out, health.Check{Source: "Processing", Type: health.Warning, Link: "/system/workers",
					Message: "Processing runs on workers, but no worker with the encode role is online: chapters are imported unprocessed and processed once one is back"})
			}
			break
		}
		return out
	}
	seen := map[string]bool{}
	for _, p := range profiles {
		f := p.Config.Encode.Format
		if f == "" || f == "keep" || seen[f] {
			continue
		}
		seen[f] = true
		eng, ok := a.Encoder.Engine(f)
		switch {
		case !ok:
			out = append(out, health.Check{Source: "Processing", Type: health.Warning, Link: "/settings/profiles",
				Message: fmt.Sprintf("Profile %q re-encodes to %s but no %s encoder is installed (use the full image)", p.Name, f, f)})
		case eng.Slow():
			out = append(out, health.Check{Source: "Processing", Type: health.Notice, Link: "/settings/profiles",
				Message: fmt.Sprintf("Re-encoding to %s uses the slow built-in encoder; the full image includes avifenc, which is several times faster", f)})
		}
	}
	return out
}
