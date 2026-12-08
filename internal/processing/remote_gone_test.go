package processing

import (
	"context"
	"errors"
	"io"
	"log/slog"
	"testing"
	"time"

	"github.com/Asion001/mangarr/internal/db"
	"github.com/Asion001/mangarr/internal/dbtest"
	"github.com/Asion001/mangarr/internal/downloads"
	"github.com/Asion001/mangarr/internal/model"
	"github.com/Asion001/mangarr/internal/worktasks"
)

// TestAwaitEndsWhenTheTaskIsGone: deleting a series deletes its jobs and
// their worker tasks without anyone being told. A chapter that waited for a
// worker's processing then waited for good, holding its processing slot, so
// with a few of them the queue stood still (worker idle) until a restart.
// The wait has to notice the task is gone and end.
func TestAwaitEndsWhenTheTaskIsGone(t *testing.T) {
	old := awaitCheck
	awaitCheck = 20 * time.Millisecond
	t.Cleanup(func() { awaitCheck = old })
	for name, open := range map[string]func(testing.TB) *db.DB{"sqlite": dbtest.SQLite, "postgres": dbtest.Postgres} {
		t.Run(name, func(t *testing.T) {
			d := open(t)
			ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
			defer cancel()
			seriesID, jobID := seedProcessingJob(t, d)
			now := time.Now().UTC()
			w := &model.Worker{Name: "mac", KeyHash: "hash-mac", Prefix: "mgw_mac", Roles: []string{model.RoleEncode}, Enabled: true,
				Info: map[string]any{worktasks.InfoProcess: true}, CreatedAt: now, LastSeenAt: &now}
			if _, err := d.NewInsert().Model(w).Exec(ctx); err != nil {
				t.Fatal(err)
			}
			remote := &Remote{Tasks: worktasks.New(d, slog.New(slog.NewTextHandler(io.Discard, nil)))}
			workDir := t.TempDir()
			pages := []downloads.PageFile{{Name: "0001.png", Path: workDir + "/0001.png", Format: "png", Width: 800, Height: 1200}}
			cfg := model.ProfileConfig{Pages: model.PageRules{MaxWidth: 500}}

			got := make(chan error, 1)
			go func() {
				_, err := remote.Process(worktasks.WithJob(ctx, jobID), cfg, pages, workDir)
				got <- err
			}()
			// the task is written and waits for the worker
			for {
				tasks, err := remote.Tasks.OfJob(ctx, jobID)
				if err != nil {
					t.Fatal(err)
				}
				if len(tasks) == 1 {
					break
				}
				if ctx.Err() != nil {
					t.Fatal("no processing task was written")
				}
				time.Sleep(10 * time.Millisecond)
			}
			// the series goes, and its job and task with it
			if _, err := d.NewDelete().Model((*model.Series)(nil)).Where("id = ?", seriesID).Exec(ctx); err != nil {
				t.Fatal(err)
			}
			if tasks, _ := remote.Tasks.OfJob(ctx, jobID); len(tasks) != 0 {
				t.Fatalf("the task outlived its series: %+v", tasks)
			}
			select {
			case err := <-got:
				if !errors.Is(err, ErrTaskGone) {
					t.Fatalf("err = %v, want ErrTaskGone", err)
				}
			case <-ctx.Done():
				t.Fatal("still waiting for a task that no longer exists")
			}
		})
	}
}

// seedProcessingJob makes a series, a chapter and the download job a
// processing task hangs off.
func seedProcessingJob(t *testing.T, d *db.DB) (seriesID, jobID int64) {
	t.Helper()
	ctx := context.Background()
	now := time.Now().UTC()
	root := &model.RootFolder{Path: t.TempDir(), CreatedAt: now}
	profile := &model.Profile{Name: "processing", CreatedAt: now, UpdatedAt: now}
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
	job := &model.DownloadJob{Kind: model.JobKindReprocess, Status: model.JobProcessing, SeriesID: ser.ID, ChapterID: ch.ID,
		NotBefore: now, CreatedAt: now, UpdatedAt: now}
	if _, err := d.NewInsert().Model(job).Exec(ctx); err != nil {
		t.Fatal(err)
	}
	return ser.ID, job.ID
}
