package downloads

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"time"

	"github.com/Asion001/mangarr/internal/crash"
	"github.com/Asion001/mangarr/internal/decision"
	"github.com/Asion001/mangarr/internal/model"
	"github.com/Asion001/mangarr/internal/progress"
	"github.com/Asion001/mangarr/internal/sourcegov"
	"github.com/Asion001/mangarr/internal/worktasks"
)

// jobCtx bundles the records passed between fetch, processing and import.
// release and link may be absent until a candidate is selected; file is the
// existing import, when present. job points to the attempt being run.
type jobCtx struct {
	job       *model.DownloadJob
	series    model.Series
	profile   model.Profile
	chapter   model.Chapter
	release   *model.ChapterRelease
	link      *model.SeriesSource
	file      *model.ChapterFile
	inputFile *model.ChapterFile
}

func (m *Manager) load(ctx context.Context, job *model.DownloadJob) (*jobCtx, error) {
	jc := &jobCtx{job: job}
	if err := m.db.NewSelect().Model(&jc.chapter).Where("id = ?", job.ChapterID).Scan(ctx); err != nil {
		return nil, err
	}
	if err := m.db.NewSelect().Model(&jc.series).Where("id = ?", job.SeriesID).Scan(ctx); err != nil {
		return nil, err
	}
	if err := m.db.NewSelect().Model(&jc.profile).Where("id = ?", jc.series.ProfileID).Scan(ctx); err != nil {
		return nil, err
	}
	if job.ConfigOverride != nil {
		jc.profile.Config = *job.ConfigOverride
	}
	if job.ProfileName != "" {
		jc.profile.Name = job.ProfileName
	}
	if jc.chapter.FileID != nil {
		var f model.ChapterFile
		if err := m.db.NewSelect().Model(&f).Where("id = ?", *jc.chapter.FileID).Scan(ctx); err == nil {
			jc.file = &f
		}
	}
	if job.ReleaseID != nil {
		var r model.ChapterRelease
		if err := m.db.NewSelect().Model(&r).Where("id = ?", *job.ReleaseID).Scan(ctx); err == nil {
			jc.release = &r
			var ss model.SeriesSource
			if err := m.db.NewSelect().Model(&ss).Where("id = ?", r.SeriesSourceID).Scan(ctx); err == nil {
				jc.link = &ss
			}
		}
	}
	if job.PinRelease && (jc.release == nil || jc.link == nil || jc.release.Removed || !jc.link.Enabled) {
		return nil, permanent(errors.New("pinned release is no longer available"))
	}
	return jc, nil
}

// runSafely runs a job; when a bug makes it panic, that is this job's error.
func (m *Manager) runSafely(ctx context.Context, job model.DownloadJob) (err error) {
	defer crash.Into(&err)
	m.run(ctx, job)
	return nil
}

// run claims a local attempt and owns its staging directory until finish returns.
// Stage errors go through fail; worker downloads join the pipeline at finish.
func (m *Manager) run(ctx context.Context, job model.DownloadJob) {
	requeued := job.UpdatedAt
	if !m.claim(ctx, &job) {
		return
	}
	m.Live.Start(job.ID, job.Kind)
	defer m.Live.Finish(job.ID)
	ctx = progress.With(ctx, m.Live.Reporter(job.ID))
	ctx = worktasks.WithJob(ctx, job.ID) // work started deeper in belongs to this job
	log := m.log.With("job", job.ID, "chapterId", job.ChapterID)
	if job.Kind == model.JobKindCompare {
		m.compare(ctx, job)
		return
	}
	jc, err := m.load(ctx, &job)
	if err != nil {
		log.Error("load job", "err", err)
		m.fail(ctx, &job, nil, err)
		return
	}
	workDir := m.workDir(job.ID)
	defer os.RemoveAll(workDir)
	if err := os.MkdirAll(workDir, 0o775); err != nil {
		m.fail(ctx, &job, jc, infraError{err})
		return
	}
	if t, pages := m.orphan(ctx, job.ID, requeued); t != nil {
		// a worker is processing (or has processed) this chapter's pages
		// from before a restart: go straight to waiting for it
		log.Info("picking up the processing a worker has", "task", t.ID)
		m.finish(worktasks.WithAdopted(ctx, t), job, jc, pages, workDir)
		return
	}
	var pages []PageFile
	switch job.Kind {
	case model.JobKindReprocess:
		pages, err = m.extractExisting(jc, workDir)
	default:
		if jc.release == nil || jc.link == nil {
			cand, upgrade, cerr := m.nextCandidate(ctx, jc)
			if cerr != nil || cand == nil {
				m.fail(ctx, &job, jc, permanent(errors.New("no downloadable release left for this chapter")))
				return
			}
			rel, link := cand.Release, cand.Source
			jc.release, jc.link, job.ReleaseID, job.IsUpgrade = &rel, &link, &rel.ID, upgrade
			_, _ = m.db.NewUpdate().Model(&job).Column("release_id", "is_upgrade").WherePK().Exec(ctx)
		}
		m.setStatus(ctx, &job, model.JobDownloading, model.ChapterDownloading)
		if m.Gov != nil {
			// random pause between chapters of the same catalog
			if err := m.Gov.Pace(ctx, sourcegov.Key{ModuleID: jc.link.ModuleID, SourceID: jc.link.SourceID}, "chapter"); err != nil {
				m.fail(ctx, &job, jc, err)
				return
			}
		}
		pages, err = m.fetchPages(ctx, jc, workDir)
	}
	if err != nil {
		m.fail(ctx, &job, jc, err)
		return
	}
	m.finish(ctx, job, jc, pages, workDir)
}

func (m *Manager) nextCandidate(ctx context.Context, jc *jobCtx) (*decision.Candidate, bool, error) {
	return m.searcher.NextCandidateConfigured(ctx, jc.series.ID, jc.chapter.ID, jc.job.ForceDownload, jc.job.ConfigOverride)
}

// orphan finds the processing task this job left with a worker when the
// server stopped, with the pages it works on, when they are all still here.
func (m *Manager) orphan(ctx context.Context, jobID int64, requeued time.Time) (*model.WorkerTask, []PageFile) {
	if m.Tasks == nil {
		return nil, nil
	}
	t, err := m.Tasks.Orphan(ctx, jobID, requeued)
	if err != nil || t == nil {
		return nil, nil
	}
	var spec struct {
		Pages []PageFile `json:"pages"`
	}
	raw, err := json.Marshal(t.Spec)
	if err == nil {
		err = json.Unmarshal(raw, &spec)
	}
	ok := err == nil && len(spec.Pages) > 0
	for _, p := range spec.Pages {
		if _, err := os.Stat(p.Path); err != nil {
			ok = false
		}
	}
	if !ok {
		// its pages are gone: start over
		_ = m.Tasks.CancelTask(context.WithoutCancel(ctx), t.ID)
		return nil, nil
	}
	return t, spec.Pages
}

// compare runs a comparison of upscale models. What its models did is told
// on its own page, so the job is done when all have had their turn.
func (m *Manager) compare(ctx context.Context, job model.DownloadJob) {
	if m.Tasks != nil {
		// a worker may still be on a model from before a restart
		if err := m.Tasks.Cancel(ctx, job.ID); err != nil {
			m.log.Warn("could not cancel a comparison's old worker tasks", "job", job.ID, "err", err)
		}
	}
	m.setStatus(ctx, &job, model.JobProcessing, "")
	err := errors.New("comparing upscale models is not set up")
	if m.Compare != nil {
		err = m.Compare(ctx, job.ComparisonID, func(done, total int) {
			m.Live.Update(job.ID, progress.Event{Stage: progress.StageCompare, Done: done, Total: total})
			job.PagesDone, job.PagesTotal, job.Progress = done, total, done*100/max(total, 1)
			m.keep(&job, "pages_done", "pages_total", "progress")
		})
	}
	if ctx.Err() != nil {
		return // paused or removed, or the server stops
	}
	if err != nil {
		m.fail(ctx, &job, nil, permanent(err))
		return
	}
	job.Status, job.Progress, job.Error, job.UpdatedAt = model.JobCompleted, 100, "", time.Now().UTC()
	m.keep(&job, "status", "progress", "error", "updated_at")
	m.bus.Changed("queue", "updated", job.ID)
}
