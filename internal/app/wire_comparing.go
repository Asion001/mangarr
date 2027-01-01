package app

import (
	"context"
	"path/filepath"
	"slices"
	"time"

	"github.com/uptrace/bun"

	"github.com/Asion001/mangarr/internal/comparing"
	"github.com/Asion001/mangarr/internal/downloads"
	"github.com/Asion001/mangarr/internal/model"
	"github.com/Asion001/mangarr/internal/modules/upscale"
	"github.com/Asion001/mangarr/internal/processing"
	"github.com/Asion001/mangarr/internal/progress"
	"github.com/Asion001/mangarr/internal/worktasks"
)

// wireComparing sets up the comparisons of upscale models (System → Compare
// models), which run on their own.
func (a *App) wireComparing() {
	a.Comparing = comparing.New(filepath.Join(a.Cfg.DataDir, "comparisons"))
	a.Comparing.Log = a.Log.With("component", "comparing")
	a.Comparing.Changed = func() { a.Bus.Changed("comparison", "updated", 0) }
	a.Comparing.Ready = a.compareReady
	a.Comparing.Run = a.compareModel
	a.Comparing.Alive = func(ctx context.Context, id string) bool {
		job, err := a.DLQueue.ComparisonJob(ctx, id)
		return err != nil || job != 0
	}
	a.Comparing.Unqueue = func(id string) {
		ctx := context.Background()
		job, err := a.DLQueue.ComparisonJob(ctx, id)
		if err == nil && job != 0 {
			_, err = a.Downloads.Bulk(ctx, []int64{job}, "remove")
		}
		if err != nil {
			a.Log.Warn("could not take a comparison out of the queue", "id", id, "err", err)
		}
	}
	a.DLQueue.Removed = func(job model.DownloadJob) {
		if job.Kind == model.JobKindCompare {
			a.Comparing.Dropped(job.ComparisonID)
		}
	}
	a.Downloads.Compare = a.Comparing.RunQueued
	a.AddService(a.Comparing)
}

// compareReady says whether a machine that can run the model is there.
func (a *App) compareReady(ctx context.Context, c comparing.Comparison, name string) error {
	routes, err := a.ModelRoutes(ctx, name, c.Target)
	if err != nil {
		return err
	}
	if len(routes) == 0 {
		return errNotInstalled(name)
	}
	var workers []int64
	for _, r := range routes {
		if r.Target == model.RouteThisServer {
			return nil
		}
		workers = append(workers, r.Target)
	}
	n, err := a.DB.NewSelect().Model((*model.Worker)(nil)).
		Where("id IN (?) AND last_seen_at > ?", bun.List(workers), time.Now().UTC().Add(-worktasks.OnlineWithin)).Count(ctx)
	if err == nil && n == 0 {
		err = comparing.ErrOffline
	}
	return err
}

type errNotInstalled string

func (e errNotInstalled) Error() string { return string(e) + " is not installed there" }

// compareModel upscales the pages of a comparison at least twice with
// exactly the model named, whatever the upscale routes and a machine's own
// model say.
func (a *App) compareModel(ctx context.Context, c comparing.Comparison, name, dir string) (comparing.Outcome, error) {
	var out comparing.Outcome
	routes, err := a.ModelRoutes(ctx, name, c.Target)
	if err != nil {
		return out, err
	}
	if len(routes) == 0 {
		return out, errNotInstalled(name)
	}
	up := *a.Processing.Up
	up.Routes = func(context.Context) []model.UpscaleRoute { return routes }
	proc := processing.New(&up, a.Encoder)

	pages := make([]downloads.PageFile, len(c.Pages))
	minWidth := 1
	for i, p := range c.Pages {
		pages[i] = downloads.PageFile{Name: filepath.Base(p.File), Path: p.File, Format: p.Format, Width: p.Width, Height: p.Height}
		// just over the widest page: twice its size covers it
		minWidth = max(minWidth, model.PageWidth(p.Width, p.Height)+1)
	}
	cfg := model.ProfileConfig{
		Encode:  model.EncodeConfig{Format: "keep"},
		Pages:   model.PageRules{JunkUnder: -1},
		Upscale: model.UpscaleConfig{Enabled: true, MinWidth: minWidth, Model: name, Noise: c.Noise, Format: "png", Quality: 100},
	}
	ctx = progress.With(ctx, nil) // the queue shows the models, not the pages
	if slices.ContainsFunc(routes, func(r model.UpscaleRoute) bool { return r.Target == model.RouteThisServer }) {
		// it may run here: what this server processes pauses meanwhile
		defer a.Downloads.Urgent(ctx, worktasks.JobFrom(ctx))()
		if a.Downloads.IsHigh(ctx, worktasks.JobFrom(ctx)) {
			a.Downloads.Clear(ctx)
		}
	}
	ctx, took := upscale.WithTook(ctx)
	res, err := proc.Process(ctx, cfg, pages, dir)
	if err != nil {
		return out, err
	}
	out.Busy = a.hadCompany(ctx)
	out.Seconds = res.UpscaleSeconds
	if d := took(); d > 0 {
		out.Seconds = d.Seconds() // without waiting for a worker
	}
	for i, p := range res.Pages {
		// a machine hands back a page its GPU and CPU both broke as it came
		// in: not a result to compare
		if i < len(pages) && (p.Path == pages[i].Path || p.Width <= pages[i].Width) {
			return out, errNotUpscaled(name)
		}
		out.Pages = append(out.Pages, comparing.ComparedPicture{Width: p.Width, Height: p.Height, File: p.Path})
	}
	return out, nil
}

type errNotUpscaled string

func (e errNotUpscaled) Error() string {
	return string(e) + " left a page as it was; the log of the machine it ran on says why"
}

// hadCompany reports whether the worker that just upscaled for the context's
// job did other work at the same time that didn't pause for it.
func (a *App) hadCompany(ctx context.Context) bool {
	var mine model.WorkerTask
	// a comparison that isn't in the queue has no job
	if err := a.DB.NewSelect().Model(&mine).Where("COALESCE(job_id, 0) = ? AND kind = ? AND state = ?", worktasks.JobFrom(ctx), model.TaskUpscale, model.TaskDone).
		Order("id DESC").Limit(1).Scan(ctx); err != nil || mine.StartedAt == nil || mine.FinishedAt == nil {
		return false // it ran here, where the rest pauses
	}
	var w model.Worker
	if err := a.DB.NewSelect().Model(&w).Where("id = ?", mine.WorkerID).Scan(ctx); err != nil {
		return false
	}
	q := a.DB.NewSelect().Model((*model.WorkerTask)(nil)).
		Where("worker_id = ? AND id <> ? AND started_at < ?", mine.WorkerID, mine.ID, mine.FinishedAt).
		Where("state = ? OR finished_at > ?", model.TaskLeased, mine.StartedAt)
	if pauses, _ := w.Info[worktasks.InfoPause].(bool); pauses && mine.HighPriority {
		q = q.Where("high_priority = ?", true)
	}
	busy, err := q.Exists(ctx)
	return err == nil && busy
}
