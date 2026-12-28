package downloads

import (
	"context"
	"strconv"
	"testing"
	"time"

	"github.com/Asion001/mangarr/internal/access"
	"github.com/Asion001/mangarr/internal/db"
	"github.com/Asion001/mangarr/internal/dbtest"
	"github.com/Asion001/mangarr/internal/events"
	"github.com/Asion001/mangarr/internal/model"
)

// TestJobsKeepWhoAsked: a job keeps who it was queued for, work without
// anyone is automatic, and processing right after a download is for whoever
// the download was for.
func TestJobsKeepWhoAsked(t *testing.T) {
	dbtest.ForEachDialect(t, func(t *testing.T, d *db.DB) {
		ctx := context.Background()
		now := time.Now().UTC()
		rf := &model.RootFolder{Path: "/lib", CreatedAt: now}
		if _, err := d.NewInsert().Model(rf).Exec(ctx); err != nil {
			t.Fatal(err)
		}
		prof := &model.Profile{Name: "P", CreatedAt: now, UpdatedAt: now}
		if _, err := d.NewInsert().Model(prof).Exec(ctx); err != nil {
			t.Fatal(err)
		}
		ser := &model.Series{Title: "S", SortTitle: "s", RootFolderID: rf.ID, Path: "S", ProfileID: prof.ID, Tags: []int64{}, AddedAt: now, UpdatedAt: now}
		if _, err := d.NewInsert().Model(ser).Exec(ctx); err != nil {
			t.Fatal(err)
		}
		var chapters []int64
		for i := 1; i <= 3; i++ {
			ch := &model.Chapter{SeriesID: ser.ID, NumberKey: strconv.Itoa(i), NumberSort: float64(i), State: model.ChapterMissing, FirstSeenAt: now, UpdatedAt: now}
			if _, err := d.NewInsert().Model(ch).Exec(ctx); err != nil {
				t.Fatal(err)
			}
			chapters = append(chapters, ch.ID)
		}
		q := NewQueue(d, events.NewBus())
		asked := access.With(ctx, &access.Principal{Kind: access.KindUser, UserID: 7})
		mine, _, err := q.Enqueue(asked, ser.ID, chapters[0], nil, model.JobKindDownload, false)
		if err != nil {
			t.Fatal(err)
		}
		if _, _, err := q.Enqueue(ctx, ser.ID, chapters[1], nil, model.JobKindDownload, false); err != nil {
			t.Fatal(err)
		}
		page, err := q.ListPage(ctx, ListFilter{}, 1, 10)
		if err != nil || len(page.Items) != 2 {
			t.Fatalf("queue: %v %v", page, err)
		}
		for _, j := range page.Items {
			if j.ID == mine.ID && (j.By.UserID == nil || *j.By.UserID != 7 || j.By.Via != model.ViaManual) {
				t.Fatalf("asked for: %+v", j.By)
			}
			if j.ID != mine.ID && (j.By.UserID != nil || j.By.Via != model.ViaAuto) {
				t.Fatalf("nobody asked: %+v", j.By)
			}
		}

		if _, err := d.NewUpdate().Model((*model.DownloadJob)(nil)).Set("status = ?", model.JobCompleted).Where("id = ?", mine.ID).Exec(ctx); err != nil {
			t.Fatal(err)
		}
		whose, err := q.JustDownloadedFor(ctx, ser.ID, now.Add(-time.Minute))
		if err != nil || len(whose) != 1 {
			t.Fatalf("just downloaded: %v %v", whose, err)
		}
		files := []model.ChapterFile{{SeriesID: ser.ID, ChapterID: chapters[0]}, {SeriesID: ser.ID, ChapterID: chapters[2]}}
		if n, err := q.EnqueueReprocessFor(ctx, files, 0, whose); err != nil || n != 2 {
			t.Fatalf("processing queued: %d %v", n, err)
		}
		var jobs []model.DownloadJob
		if err := d.NewSelect().Model(&jobs).Where("kind = ?", model.JobKindReprocess).Order("chapter_id").Scan(ctx); err != nil {
			t.Fatal(err)
		}
		if len(jobs) != 2 || jobs[0].By.UserID == nil || *jobs[0].By.UserID != 7 || jobs[1].By.UserID != nil || jobs[1].By.Via != model.ViaAuto {
			t.Fatalf("processing: %+v", jobs)
		}
	})
}
