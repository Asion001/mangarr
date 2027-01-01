package worktasks_test

import (
	"context"
	"io"
	"log/slog"
	"sync"
	"testing"
	"time"

	"github.com/uptrace/bun"

	"github.com/Asion001/mangarr/internal/db"
	"github.com/Asion001/mangarr/internal/dbtest"
	"github.com/Asion001/mangarr/internal/model"
	"github.com/Asion001/mangarr/internal/worktasks"
)

// each runs a test against both dialects: the hand-out is a
// compare-and-set, and it has to be one on both.
func each(t *testing.T, run func(t *testing.T, d *db.DB)) {
	t.Run("sqlite", func(t *testing.T) { run(t, dbtest.SQLite(t)) })
	t.Run("postgres", func(t *testing.T) { run(t, dbtest.Postgres(t)) })
}

func ledger(d *db.DB) *worktasks.Ledger {
	return worktasks.New(d, slog.New(slog.NewTextHandler(io.Discard, nil)))
}

// seedJob makes the download job tasks hang off, and the series and chapter
// it needs to exist at all.
func seedJob(t *testing.T, d *db.DB) int64 {
	t.Helper()
	ctx := context.Background()
	now := time.Now().UTC()
	root := &model.RootFolder{Path: t.TempDir(), CreatedAt: now}
	profile := &model.Profile{Name: "test", CreatedAt: now, UpdatedAt: now}
	for _, m := range []any{root, profile} {
		if _, err := d.NewInsert().Model(m).Exec(ctx); err != nil {
			t.Fatal(err)
		}
	}
	ser := &model.Series{Title: "Series", SortTitle: "series", RootFolderID: root.ID, ProfileID: profile.ID,
		Path: "Series", AddedAt: now, UpdatedAt: now}
	if _, err := d.NewInsert().Model(ser).Exec(ctx); err != nil {
		t.Fatal(err)
	}
	ch := &model.Chapter{SeriesID: ser.ID, NumberKey: "1", NumberSort: 1, State: model.ChapterMissing,
		FirstSeenAt: now, UpdatedAt: now}
	if _, err := d.NewInsert().Model(ch).Exec(ctx); err != nil {
		t.Fatal(err)
	}
	job := &model.DownloadJob{Kind: model.JobKindDownload, Status: model.JobQueued, SeriesID: ser.ID, ChapterID: ch.ID,
		NotBefore: now, CreatedAt: now, UpdatedAt: now}
	if _, err := d.NewInsert().Model(job).Exec(ctx); err != nil {
		t.Fatal(err)
	}
	return job.ID
}

func seedWorker(t *testing.T, d *db.DB, name string) int64 {
	t.Helper()
	w := &model.Worker{Name: name, KeyHash: "hash-" + name, Prefix: "mgw_" + name, Roles: []string{model.RoleDownload},
		Enabled: true, Info: map[string]any{}, CreatedAt: time.Now().UTC()}
	if _, err := d.NewInsert().Model(w).Exec(context.Background()); err != nil {
		t.Fatal(err)
	}
	return w.ID
}

// TestOneWorkerWins: two workers reaching for the same task at the same
// moment, fifty times over — exactly one gets each task.
func TestOneWorkerWins(t *testing.T) {
	each(t, func(t *testing.T, d *db.DB) {
		ctx := context.Background()
		l := ledger(d)
		job := seedJob(t, d)
		a, b := seedWorker(t, d, "a"), seedWorker(t, d, "b")
		const tasks = 50
		for i := range tasks {
			if err := l.Add(ctx, &model.WorkerTask{JobID: job, Kind: model.TaskDownload, Seq: i}); err != nil {
				t.Fatal(err)
			}
		}
		var mu sync.Mutex
		got := map[int64]int{}
		var wg sync.WaitGroup
		for _, id := range []int64{a, b} {
			wg.Add(1)
			go func(worker int64) {
				defer wg.Done()
				for {
					task, err := l.Claim(ctx, worker, []string{model.TaskDownload})
					if err != nil {
						t.Error(err)
						return
					}
					if task == nil {
						return
					}
					mu.Lock()
					got[task.ID]++
					mu.Unlock()
				}
			}(id)
		}
		wg.Wait()
		if len(got) != tasks {
			t.Fatalf("%d of %d tasks were handed out", len(got), tasks)
		}
		for id, n := range got {
			if n != 1 {
				t.Fatalf("task %d went to %d workers", id, n)
			}
		}
	})
}

func TestClaimHonorsCapacityAndPriority(t *testing.T) {
	each(t, func(t *testing.T, d *db.DB) {
		ctx := context.Background()
		l := ledger(d)
		job := seedJob(t, d)
		high, low := seedWorker(t, d, "high"), seedWorker(t, d, "low")
		now := time.Now().UTC()
		if _, err := d.NewUpdate().Model((*model.Worker)(nil)).
			Set("last_seen_at = ?", now).Set("priority = CASE WHEN id = ? THEN 10 ELSE 20 END", high).
			Where("id IN (?)", bun.List([]int64{high, low})).Exec(ctx); err != nil {
			t.Fatal(err)
		}
		for i := range 3 {
			if err := l.Add(ctx, &model.WorkerTask{JobID: job, Kind: model.TaskDownload, Seq: i}); err != nil {
				t.Fatal(err)
			}
		}
		if task, err := l.Claim(ctx, low, []string{model.TaskDownload}, 2, 1); err != nil || task != nil {
			t.Fatalf("lower priority claimed while higher had capacity: %v %+v", err, task)
		}
		first, err := l.Claim(ctx, high, []string{model.TaskDownload}, 2, 1)
		if err != nil || first == nil {
			t.Fatalf("higher priority did not claim: %v %+v", err, first)
		}
		second, err := l.Claim(ctx, low, []string{model.TaskDownload}, 2, 1)
		if err != nil || second == nil {
			t.Fatalf("fallback worker did not claim when higher was full: %v %+v", err, second)
		}
		if task, err := l.Claim(ctx, high, []string{model.TaskDownload}, 2, 1); err != nil || task != nil {
			t.Fatalf("global cap was exceeded: %v %+v", err, task)
		}
		if err := l.Finish(ctx, first.ID, high, worktasks.Progress{}); err != nil {
			t.Fatal(err)
		}
		if task, err := l.Claim(ctx, high, []string{model.TaskDownload}, 2, 1); err != nil || task == nil {
			t.Fatalf("released capacity was not reused: %v %+v", err, task)
		}
	})
}

// TestPriorityOnlyHoldsBackWorkItCanTake: a better-placed worker with room
// keeps back only the kinds it can do itself. One without an upscaling model
// never asks for upscale work, so it must not starve the GPU box below it.
func TestPriorityOnlyHoldsBackWorkItCanTake(t *testing.T) {
	each(t, func(t *testing.T, d *db.DB) {
		ctx := context.Background()
		l := ledger(d)
		job := seedJob(t, d)
		roles := []string{model.RoleDownload, model.RoleUpscale}
		now := time.Now().UTC()
		seed := func(name string, priority int, info map[string]any) int64 {
			w := &model.Worker{Name: name, KeyHash: "hash-" + name, Prefix: "mgw_" + name, Roles: roles, Enabled: true,
				Priority: priority, Info: info, CreatedAt: now, LastSeenAt: &now}
			if _, err := d.NewInsert().Model(w).Exec(ctx); err != nil {
				t.Fatal(err)
			}
			return w.ID
		}
		seed("cpu", 10, map[string]any{"cpus": 8})
		gpu := seed("gpu", 20, map[string]any{"models": []any{map[string]any{"name": "m"}}})
		if err := l.Add(ctx, &model.WorkerTask{JobID: job, Kind: model.TaskUpscale}); err != nil {
			t.Fatal(err)
		}
		task, err := l.Claim(ctx, gpu, roles, 4, 1)
		if err != nil || task == nil || task.Kind != model.TaskUpscale {
			t.Fatalf("upscale work waited on a worker that cannot upscale: %v %+v", err, task)
		}
		if err := l.Add(ctx, &model.WorkerTask{JobID: job, Kind: model.TaskDownload, Seq: 1}); err != nil {
			t.Fatal(err)
		}
		if _, err := d.NewUpdate().Model((*model.Worker)(nil)).Set("concurrent = 2").Where("id = ?", gpu).Exec(ctx); err != nil {
			t.Fatal(err)
		}
		if task, err := l.Claim(ctx, gpu, roles, 4, 1); err != nil || task != nil {
			t.Fatalf("download work skipped the idle higher-priority worker: %v %+v", err, task)
		}
	})
}

// TestLeaseComesBack: a worker that goes quiet loses its task, and a task
// nobody finishes is given up on rather than handed out forever.
func TestLeaseComesBack(t *testing.T) {
	each(t, func(t *testing.T, d *db.DB) {
		ctx := context.Background()
		l := ledger(d)
		job := seedJob(t, d)
		worker := seedWorker(t, d, "quiet")
		if err := l.Add(ctx, &model.WorkerTask{JobID: job, Kind: model.TaskDownload}); err != nil {
			t.Fatal(err)
		}
		expire := func(id int64) {
			t.Helper()
			if _, err := d.NewUpdate().Model((*model.WorkerTask)(nil)).Set("lease_until = ?", time.Now().UTC().Add(-time.Minute)).
				Where("id = ?", id).Exec(ctx); err != nil {
				t.Fatal(err)
			}
		}
		var last *model.WorkerTask
		for attempt := 1; attempt <= worktasks.MaxAttempts; attempt++ {
			task, err := l.Claim(ctx, worker, []string{model.TaskDownload})
			if err != nil || task == nil {
				t.Fatalf("attempt %d: %v %+v", attempt, err, task)
			}
			if task.Attempt != attempt {
				t.Fatalf("attempt counted as %d", task.Attempt)
			}
			last = task
			expire(task.ID)
			requeued, abandoned, err := l.Reap(ctx)
			if err != nil {
				t.Fatal(err)
			}
			if attempt < worktasks.MaxAttempts && (requeued != 1 || abandoned != 0) {
				t.Fatalf("attempt %d: requeued %d abandoned %d", attempt, requeued, abandoned)
			}
			if attempt == worktasks.MaxAttempts && abandoned != 1 {
				t.Fatalf("a task nobody finished was not given up on: requeued %d abandoned %d", requeued, abandoned)
			}
		}
		// and its worker can no longer report on it
		if _, _, err := l.Heartbeat(ctx, last.ID, worker, worktasks.Progress{}); err != worktasks.ErrNotYours {
			t.Fatalf("heartbeat on an abandoned task: %v", err)
		}
		if err := l.Finish(ctx, last.ID, worker, worktasks.Progress{}); err != worktasks.ErrNotYours {
			t.Fatalf("finishing an abandoned task: %v", err)
		}
	})
}

// TestFinishCountsOnTheWorker: what a task did is added to its worker in
// the same transaction that closes it, so the totals can't drift.
func TestFinishCountsOnTheWorker(t *testing.T) {
	each(t, func(t *testing.T, d *db.DB) {
		ctx := context.Background()
		l := ledger(d)
		job := seedJob(t, d)
		worker := seedWorker(t, d, "busy")
		for i := range 2 {
			if err := l.Add(ctx, &model.WorkerTask{JobID: job, Kind: model.TaskDownload, Seq: i}); err != nil {
				t.Fatal(err)
			}
		}
		done, _ := l.Claim(ctx, worker, []string{model.TaskDownload})
		failed, _ := l.Claim(ctx, worker, []string{model.TaskDownload})
		if done == nil || failed == nil {
			t.Fatal("expected two tasks")
		}
		// a heartbeat keeps the lease and reports progress
		if cancelled, _, err := l.Heartbeat(ctx, done.ID, worker, worktasks.Progress{PagesDone: 5, PagesTotal: 20}); err != nil || cancelled {
			t.Fatalf("heartbeat: %v %v", err, cancelled)
		}
		if err := l.Finish(ctx, done.ID, worker, worktasks.Progress{PagesDone: 20, PagesTotal: 20, BytesIn: 1000, BytesOut: 900, GPU: "1"}); err != nil {
			t.Fatal(err)
		}
		var finished model.WorkerTask
		if err := d.NewSelect().Model(&finished).Where("id = ?", done.ID).Scan(ctx); err != nil || finished.Spec["gpu"] != "1" {
			t.Fatalf("GPU report not stored on task: %+v %v", finished, err)
		}
		if err := l.Fail(ctx, failed.ID, worker, "the site said no", worktasks.Progress{PagesDone: 1, BytesIn: 10}); err != nil {
			t.Fatal(err)
		}
		var w model.Worker
		if err := d.NewSelect().Model(&w).Where("id = ?", worker).Scan(ctx); err != nil {
			t.Fatal(err)
		}
		if w.TasksDone != 1 || w.TasksFailed != 1 || w.PagesDone != 21 || w.BytesIn != 1010 || w.BytesOut != 900 {
			t.Fatalf("worker totals: %+v", w)
		}
		if w.BusySeconds <= 0 {
			t.Fatalf("no time counted: %+v", w)
		}
		// nothing is left for anyone to pick up
		if open, err := l.OpenJobs(ctx); err != nil || len(open) != 0 {
			t.Fatalf("open jobs: %v %+v", err, open)
		}
	})
}

// TestCancel: removing a job drops what nobody started and asks whoever
// holds the rest to stop.
func TestCancel(t *testing.T) {
	each(t, func(t *testing.T, d *db.DB) {
		ctx := context.Background()
		l := ledger(d)
		job := seedJob(t, d)
		worker := seedWorker(t, d, "runner")
		for i := range 2 {
			if err := l.Add(ctx, &model.WorkerTask{JobID: job, Kind: model.TaskDownload, Seq: i}); err != nil {
				t.Fatal(err)
			}
		}
		held, _ := l.Claim(ctx, worker, []string{model.TaskDownload})
		if err := l.Cancel(ctx, job); err != nil {
			t.Fatal(err)
		}
		cancelled, _, err := l.Heartbeat(ctx, held.ID, worker, worktasks.Progress{})
		if err != nil || !cancelled {
			t.Fatalf("the worker was not told to stop: %v %v", err, cancelled)
		}
		if next, err := l.Claim(ctx, worker, []string{model.TaskDownload}); err != nil || next != nil {
			t.Fatalf("a cancelled job still handed out work: %v %+v", err, next)
		}
	})
}

// TestPrune keeps the ledger to recent history.
func TestPrune(t *testing.T) {
	each(t, func(t *testing.T, d *db.DB) {
		ctx := context.Background()
		l := ledger(d)
		job := seedJob(t, d)
		worker := seedWorker(t, d, "old")
		if err := l.Add(ctx, &model.WorkerTask{JobID: job, Kind: model.TaskUpscale}); err != nil {
			t.Fatal(err)
		}
		task, _ := l.Claim(ctx, worker, []string{model.TaskUpscale})
		if err := l.Finish(ctx, task.ID, worker, worktasks.Progress{}); err != nil {
			t.Fatal(err)
		}
		if n, err := l.Prune(ctx, 14*24*time.Hour); err != nil || n != 0 {
			t.Fatalf("a task from just now was pruned: %v %d", err, n)
		}
		if _, err := d.NewUpdate().Model((*model.WorkerTask)(nil)).Set("finished_at = ?", time.Now().UTC().Add(-30*24*time.Hour)).
			Where("id = ?", task.ID).Exec(ctx); err != nil {
			t.Fatal(err)
		}
		if n, err := l.Prune(ctx, 14*24*time.Hour); err != nil || n != 1 {
			t.Fatalf("prune: %v %d", err, n)
		}
	})
}

// TestUnclaimedComesBack: a task written while a worker was online, for a
// worker that has since gone away, is handed back instead of waiting
// forever — but one waiting behind a busy worker is left alone.
func TestUnclaimedComesBack(t *testing.T) {
	each(t, func(t *testing.T, d *db.DB) {
		ctx := context.Background()
		l := ledger(d)
		job := seedJob(t, d)
		worker := seedWorker(t, d, "gone")
		var given []model.WorkerTask
		l.Abandoned = func(task model.WorkerTask) { given = append(given, task) }
		if err := l.Add(ctx, &model.WorkerTask{JobID: job, Kind: model.TaskDownload}); err != nil {
			t.Fatal(err)
		}
		age := func() {
			t.Helper()
			if _, err := d.NewUpdate().Model((*model.WorkerTask)(nil)).Set("created_at = ?", time.Now().UTC().Add(-time.Hour)).
				Where("state = ?", model.TaskPending).Exec(ctx); err != nil {
				t.Fatal(err)
			}
		}

		// the worker is here, just busy: the task waits for it
		seen := time.Now().UTC()
		if _, err := d.NewUpdate().Model((*model.Worker)(nil)).Set("last_seen_at = ?", seen).Where("id = ?", worker).Exec(ctx); err != nil {
			t.Fatal(err)
		}
		age()
		if n, err := l.DropUnclaimed(ctx); err != nil || n != 0 {
			t.Fatalf("a task waiting for a worker that is here was dropped: %v %d", err, n)
		}

		// now it goes away
		gone := time.Now().UTC().Add(-10 * time.Minute)
		if _, err := d.NewUpdate().Model((*model.Worker)(nil)).Set("last_seen_at = ?", gone).Where("id = ?", worker).Exec(ctx); err != nil {
			t.Fatal(err)
		}
		if n, err := l.DropUnclaimed(ctx); err != nil || n != 1 {
			t.Fatalf("drop: %v %d", err, n)
		}
		if len(given) != 1 || given[0].JobID != job {
			t.Fatalf("the job wasn't told: %+v", given)
		}
		if _, err := l.Claim(ctx, worker, []string{model.TaskDownload}); err != nil {
			t.Fatal(err)
		}
	})
}

// TestUnofferedRoleComesBack: a worker given the download role whose own
// configuration leaves it out never asks for downloads, so a download
// written for it is handed back even while it is online.
func TestUnofferedRoleComesBack(t *testing.T) {
	each(t, func(t *testing.T, d *db.DB) {
		ctx := context.Background()
		l := ledger(d)
		job := seedJob(t, d)
		worker := seedWorker(t, d, "encoder")
		seen := time.Now().UTC()
		info := map[string]any{model.InfoRoles: []string{model.RoleEncode, model.RoleUpscale}}
		if _, err := d.NewUpdate().Model((*model.Worker)(nil)).Set("last_seen_at = ?", seen).Set("info = ?", info).
			Where("id = ?", worker).Exec(ctx); err != nil {
			t.Fatal(err)
		}
		if ok, err := l.CanDo(ctx, model.TaskDownload); err != nil || ok {
			t.Fatalf("a worker that doesn't offer downloads counts as able to: %v %v", ok, err)
		}
		var given []model.WorkerTask
		l.Abandoned = func(task model.WorkerTask) { given = append(given, task) }
		if err := l.Add(ctx, &model.WorkerTask{JobID: job, Kind: model.TaskDownload}); err != nil {
			t.Fatal(err)
		}
		if _, err := d.NewUpdate().Model((*model.WorkerTask)(nil)).Set("created_at = ?", time.Now().UTC().Add(-time.Hour)).
			Where("state = ?", model.TaskPending).Exec(ctx); err != nil {
			t.Fatal(err)
		}
		if n, err := l.DropUnclaimed(ctx); err != nil || n != 1 || len(given) != 1 {
			t.Fatalf("the download waited for a worker that never asks for one: %v %d %d", err, n, len(given))
		}

		// one that offers it keeps it
		info[model.InfoRoles] = []string{model.RoleDownload}
		if _, err := d.NewUpdate().Model((*model.Worker)(nil)).Set("info = ?", info).Where("id = ?", worker).Exec(ctx); err != nil {
			t.Fatal(err)
		}
		if ok, err := l.CanDo(ctx, model.TaskDownload); err != nil || !ok {
			t.Fatalf("a worker offering downloads doesn't count: %v %v", ok, err)
		}
	})
}

// A worker from before processing moved to workers still holds the encode
// role, but only one that says it can process pages gets that work.
func TestEncodeNeedsAWorkerThatProcesses(t *testing.T) {
	each(t, func(t *testing.T, d *db.DB) {
		ctx := context.Background()
		l := ledger(d)
		job := seedJob(t, d)
		old, current := seedWorker(t, d, "old"), seedWorker(t, d, "new")
		now := time.Now().UTC()
		for id, info := range map[int64]map[string]any{old: {}, current: {worktasks.InfoProcess: true}} {
			if _, err := d.NewUpdate().Model((*model.Worker)(nil)).Set("roles = ?", []string{model.RoleEncode}).
				Set("info = ?", info).Set("last_seen_at = ?", now).Where("id = ?", id).Exec(ctx); err != nil {
				t.Fatal(err)
			}
		}
		if err := l.Add(ctx, &model.WorkerTask{JobID: job, Kind: model.TaskEncode, Spec: map[string]any{}}); err != nil {
			t.Fatal(err)
		}
		if task, err := l.Claim(ctx, old, []string{model.TaskEncode}, 0, 1); err != nil || task != nil {
			t.Fatalf("the old worker got %v, %v", task, err)
		}
		if task, err := l.Claim(ctx, current, []string{model.TaskEncode}, 0, 1); err != nil || task == nil {
			t.Fatalf("the new worker got %v, %v", task, err)
		}
		if ok, err := l.CanDo(ctx, model.TaskEncode); err != nil || !ok {
			t.Fatalf("CanDo = %v, %v", ok, err)
		}
	})
}

// Pages that need upscaling go only to a worker with an upscaler; one that
// only re-encodes still gets the rest.
func TestUpscaledEncodeNeedsAnUpscaler(t *testing.T) {
	each(t, func(t *testing.T, d *db.DB) {
		ctx := context.Background()
		l := ledger(d)
		job := seedJob(t, d)
		plain, gpu := seedWorker(t, d, "plain"), seedWorker(t, d, "gpu")
		now := time.Now().UTC()
		infos := map[int64]map[string]any{
			plain: {worktasks.InfoProcess: true},
			gpu:   {worktasks.InfoProcess: true, "models": []any{map[string]any{"name": "realesrgan-x4plus-anime"}}},
		}
		for id, info := range infos {
			if _, err := d.NewUpdate().Model((*model.Worker)(nil)).Set("roles = ?", []string{model.RoleEncode, model.RoleUpscale}).
				Set("info = ?", info).Set("last_seen_at = ?", now).Where("id = ?", id).Exec(ctx); err != nil {
				t.Fatal(err)
			}
		}
		upscaled := &model.WorkerTask{Kind: model.TaskEncode, Spec: map[string]any{worktasks.SpecNeedsUpscale: true}}
		if ok, err := l.CanTake(ctx, upscaled); err != nil || !ok {
			t.Fatalf("CanTake with the GPU worker online = %v, %v", ok, err)
		}
		upscaled.JobID = job
		if err := l.Add(ctx, upscaled); err != nil {
			t.Fatal(err)
		}
		if task, err := l.Claim(ctx, plain, []string{model.TaskEncode}, 0, 1); err != nil || task != nil {
			t.Fatalf("the worker without an upscaler got %v, %v", task, err)
		}
		if err := l.Add(ctx, &model.WorkerTask{JobID: job, Kind: model.TaskEncode, Spec: map[string]any{worktasks.SpecNeedsUpscale: false}}); err != nil {
			t.Fatal(err)
		}
		if task, err := l.Claim(ctx, plain, []string{model.TaskEncode}, 0, 1); err != nil || task == nil || task.ID == upscaled.ID {
			t.Fatalf("the worker without an upscaler should get the plain task, got %v, %v", task, err)
		}
		if task, err := l.Claim(ctx, gpu, []string{model.TaskEncode}, 0, 1); err != nil || task == nil || task.ID != upscaled.ID {
			t.Fatalf("the GPU worker should get the upscaled task, got %v, %v", task, err)
		}
		// with only the plain worker around, nobody can take upscaled pages
		if _, err := d.NewUpdate().Model((*model.Worker)(nil)).Set("enabled = ?", false).Where("id = ?", gpu).Exec(ctx); err != nil {
			t.Fatal(err)
		}
		if ok, err := l.CanTake(ctx, &model.WorkerTask{Kind: model.TaskEncode, Spec: map[string]any{worktasks.SpecNeedsUpscale: true}}); err != nil || ok {
			t.Fatalf("CanTake without an upscaler = %v, %v", ok, err)
		}
	})
}

// TestClaimLooksPastTasksItCantTake: a long run of upscaled pages at the
// head of the ledger doesn't hide the plain task behind it from a worker
// without an upscaler.
func TestClaimLooksPastTasksItCantTake(t *testing.T) {
	each(t, func(t *testing.T, d *db.DB) {
		ctx := context.Background()
		l := ledger(d)
		job := seedJob(t, d)
		plain := seedWorker(t, d, "plain")
		if _, err := d.NewUpdate().Model((*model.Worker)(nil)).Set("roles = ?", []string{model.RoleEncode}).
			Set("info = ?", map[string]any{worktasks.InfoProcess: true}).Set("last_seen_at = ?", time.Now().UTC()).Where("id = ?", plain).Exec(ctx); err != nil {
			t.Fatal(err)
		}
		for range 150 {
			if err := l.Add(ctx, &model.WorkerTask{JobID: job, Kind: model.TaskEncode, Spec: map[string]any{worktasks.SpecNeedsUpscale: true}}); err != nil {
				t.Fatal(err)
			}
		}
		want := &model.WorkerTask{JobID: job, Kind: model.TaskEncode, Spec: map[string]any{worktasks.SpecNeedsUpscale: false}}
		if err := l.Add(ctx, want); err != nil {
			t.Fatal(err)
		}
		task, err := l.Claim(ctx, plain, []string{model.TaskEncode}, 0, 1)
		if err != nil || task == nil || task.ID != want.ID {
			t.Fatalf("the plain task behind 150 upscaled ones: got %v, %v", task, err)
		}
	})
}

// A worker with an upscaler that the admin hasn't given the upscale role
// only re-encodes: upscaled pages wait for one that may upscale.
func TestUpscaledEncodeNeedsTheUpscaleRole(t *testing.T) {
	each(t, func(t *testing.T, d *db.DB) {
		ctx := context.Background()
		l := ledger(d)
		job := seedJob(t, d)
		w := seedWorker(t, d, "slow box")
		info := map[string]any{worktasks.InfoProcess: true, "models": []any{map[string]any{"name": "realesr-animevideov3"}}}
		if _, err := d.NewUpdate().Model((*model.Worker)(nil)).Set("roles = ?", []string{model.RoleDownload, model.RoleEncode}).
			Set("info = ?", info).Set("last_seen_at = ?", time.Now().UTC()).Where("id = ?", w).Exec(ctx); err != nil {
			t.Fatal(err)
		}
		if ok, err := l.CanTake(ctx, &model.WorkerTask{Kind: model.TaskEncode, Spec: map[string]any{worktasks.SpecNeedsUpscale: true}}); err != nil || ok {
			t.Fatalf("CanTake without anyone allowed to upscale = %v, %v", ok, err)
		}
		upscaled := &model.WorkerTask{JobID: job, Kind: model.TaskEncode, Spec: map[string]any{worktasks.SpecNeedsUpscale: true}}
		if err := l.Add(ctx, upscaled); err != nil {
			t.Fatal(err)
		}
		if task, err := l.Claim(ctx, w, []string{model.TaskEncode}, 0, 1); err != nil || task != nil {
			t.Fatalf("the worker without the upscale role got %v, %v", task, err)
		}
		plain := &model.WorkerTask{JobID: job, Kind: model.TaskEncode, Spec: map[string]any{worktasks.SpecNeedsUpscale: false}}
		if err := l.Add(ctx, plain); err != nil {
			t.Fatal(err)
		}
		if task, err := l.Claim(ctx, w, []string{model.TaskEncode}, 0, 1); err != nil || task == nil || task.ID != plain.ID {
			t.Fatalf("it should still get the plain task, got %v, %v", task, err)
		}
	})
}

// TestComparisonGoesFirst: a comparison of models, which belongs to no job
// and has someone waiting for it, is handed out before older chapters.
func TestComparisonGoesFirst(t *testing.T) {
	each(t, func(t *testing.T, d *db.DB) {
		ctx := context.Background()
		l := ledger(d)
		job, w := seedJob(t, d), seedWorker(t, d, "gpu")
		for _, task := range []*model.WorkerTask{{JobID: job, Kind: model.TaskEncode}, {JobID: job, Kind: model.TaskUpscale}, {Kind: model.TaskUpscale}} {
			if err := l.Add(ctx, task); err != nil {
				t.Fatal(err)
			}
		}
		for i, want := range []struct {
			kind string
			job  int64
		}{{model.TaskUpscale, 0}, {model.TaskEncode, job}, {model.TaskUpscale, job}} {
			got, err := l.Claim(ctx, w, []string{model.TaskUpscale, model.TaskEncode})
			if err != nil || got == nil || got.Kind != want.kind || got.JobID != want.job {
				t.Fatalf("claim %d: %v %+v", i, err, got)
			}
		}
	})
}

// TestHighPriorityOnAFullWorker: a worker that is full gets a high priority
// task as well when it can pause the rest, and no other processing until
// that is done; an older worker, which can't, finishes what it has first.
// The chapter someone reads goes before the other high priority work, and
// nothing is put next to it.
func TestHighPriorityOnAFullWorker(t *testing.T) {
	each(t, func(t *testing.T, d *db.DB) {
		ctx := context.Background()
		l := ledger(d)
		job := seedJob(t, d)
		old, w := seedWorker(t, d, "old"), seedWorker(t, d, "gpu")
		now := time.Now().UTC()
		for id, info := range map[int64]map[string]any{old: {worktasks.InfoProcess: true}, w: {worktasks.InfoProcess: true, worktasks.InfoPause: true}} {
			if _, err := d.NewUpdate().Model((*model.Worker)(nil)).Set("roles = ?", []string{model.RoleEncode, model.RoleUpscale}).
				Set("info = ?", info).Set("last_seen_at = ?", now).Where("id = ?", id).Exec(ctx); err != nil {
				t.Fatal(err)
			}
		}
		add := func(high, reading bool) int64 {
			t.Helper()
			if _, err := d.NewUpdate().Model((*model.DownloadJob)(nil)).Set("high_priority = ?", high).Set("reading = ?", reading).
				Where("id = ?", job).Exec(ctx); err != nil {
				t.Fatal(err)
			}
			task := &model.WorkerTask{JobID: job, Kind: model.TaskEncode}
			if err := l.Add(ctx, task); err != nil {
				t.Fatal(err)
			}
			return task.ID
		}
		claim := func(what string, worker int64, room int, want int64) {
			t.Helper()
			got, err := l.Claim(ctx, worker, []string{model.TaskEncode}, 0, room)
			if err != nil || (got == nil) != (want == 0) || (got != nil && got.ID != want) {
				t.Fatalf("%s: got %+v, %v, want %d", what, got, err, want)
			}
		}
		first, second := add(false, false), add(false, false)
		claim("the old worker's chapter", old, 1, first)
		claim("the new worker's chapter", w, 1, second)
		add(false, false)
		high := add(true, false)
		if !l.HeldBack(ctx, second) || l.HeldBack(ctx, high) {
			t.Fatal("the chapters should be held back by the high priority task, and not that one")
		}
		claim("high priority on the full old worker", old, 1, 0)
		claim("high priority on the full new worker", w, 1, high)
		claim("another chapter next to it", w, 3, 0)
		claim("nothing more", w, 1, 0)

		other, read := add(true, false), add(true, true)
		claim("the chapter being read goes first", w, 3, read)
		claim("nothing next to it", w, 3, 0)
		if err := l.Finish(ctx, read, w, worktasks.Progress{}); err != nil {
			t.Fatal(err)
		}
		claim("the other one after it", w, 3, other)

		if _, high, err := l.Heartbeat(ctx, second, w, worktasks.Progress{}); err != nil || high {
			t.Fatalf("heartbeat: %v, high %v", err, high)
		}
		if err := l.SetPriority(ctx, []int64{job}, true, false); err != nil {
			t.Fatal(err)
		}
		if _, high, err := l.Heartbeat(ctx, second, w, worktasks.Progress{}); err != nil || !high {
			t.Fatalf("heartbeat after it got the flag: %v, high %v", err, high)
		}
	})
}
