package downloads

import (
	"fmt"
	"testing"

	"github.com/Asion001/mangarr/internal/db"
	"github.com/Asion001/mangarr/internal/dbtest"
	"github.com/Asion001/mangarr/internal/model"
)

func TestQueueListFiltersSortsAndTitles(t *testing.T) {
	dbtest.ForEachDialect(t, func(t *testing.T, d *db.DB) {
		q, chapters := rankFixture(t, d, 8)
		jobs := enqueueRankJobs(t, q, chapters)
		ctx := t.Context()
		set := func(i int, column string, value any) {
			t.Helper()
			if _, err := d.NewUpdate().Model((*model.DownloadJob)(nil)).Set(column+" = ?", value).Where("id = ?", jobs[i].ID).Exec(ctx); err != nil {
				t.Fatal(err)
			}
		}
		set(0, "status", model.JobFailed)
		set(0, "error", "The source answered 503")
		set(2, "status", model.JobDownloading)
		statuses := []string{model.JobFailed, model.JobQueued, model.JobPaused, model.JobDownloading}
		find := func(query, sort string) string {
			t.Helper()
			f := ListFilter{Statuses: statuses, Kind: model.JobKindDownload, Query: query, Sort: sort}
			page, err := q.ListPage(ctx, f, 1, 50)
			if err != nil {
				t.Fatalf("%q %q: %v", query, sort, err)
			}
			if page.All != 4 {
				t.Fatalf("%q: all = %d", query, page.All)
			}
			keys, err := q.Keys(ctx, f)
			if err != nil || len(keys) != page.Total {
				t.Fatalf("%q: %d keys for %d entries (%v)", query, len(keys), page.Total, err)
			}
			out := ""
			for _, j := range page.Items {
				out += j.Chapter + "#" + fmt.Sprint(j.Place) + " "
			}
			return out
		}
		// download jobs are chapters 1, 3, 5 and 7
		for _, c := range []struct{ query, sort, want string }{
			{"", "", "3#0 5#1 7#2 1#0 "},
			{"", "chapter", "1#0 3#0 5#1 7#2 "},
			{"", "-chapter", "7#2 5#1 3#0 1#0 "},
			{"", "-place", "7#2 5#1 3#0 1#0 "},
			{"", "title,status,chapter", "1#0 3#0 5#1 7#2 "},
			{"status=failed", "", "1#0 "},
			{"status=failed,downloading", "chapter", "1#0 3#0 "},
			{"chapter>2 chapter<7 chapter!=3", "", "5#1 "},
			{"place>1", "", "7#2 "},
			{"error=503", "", "1#0 "},
			{"tries=1", "", "3#0 1#0 "},
			{"by=auto kind=new added<1", "chapter", "1#0 3#0 5#1 7#2 "},
			{"kind=upgrade", "", ""},
			{"source=1:abc", "", ""},
		} {
			if got := find(c.query, c.sort); got != c.want {
				t.Errorf("%q by %q: %q, want %q", c.query, c.sort, got, c.want)
			}
		}
		for name := range queueSorts {
			find("", "-"+name)
		}
		for name := range queueFields {
			find(name+"=1", "")
		}
		titles, err := q.Titles(ctx, ListFilter{Statuses: statuses, Kind: model.JobKindDownload})
		if err != nil || len(titles) != 1 {
			t.Fatalf("titles: %v %v", titles, err)
		}
		got := titles[0]
		if got.Count != 4 || got.Failed != 1 || got.Running != 1 || got.Waiting != 2 || got.Place != 1 || len(got.Now) != 1 || got.Now[0].Chapter != "3" {
			t.Errorf("title: %+v", got)
		}
		// chapter 7 goes up past 5, then nothing is above it
		if n, err := q.Nudge(ctx, []int64{jobs[6].ID}, true); err != nil || n != 1 {
			t.Fatalf("nudge: %d %v", n, err)
		}
		if got := find("status=queued", ""); got != "7#1 5#2 " {
			t.Errorf("after moving up: %q", got)
		}
		if n, err := q.Nudge(ctx, []int64{jobs[6].ID, jobs[0].ID}, true); err != nil || n != 0 {
			t.Errorf("nothing above: %d %v", n, err)
		}
		if n, err := q.Nudge(ctx, []int64{jobs[6].ID}, false); err != nil || n != 1 {
			t.Fatalf("nudge down: %d %v", n, err)
		}
		if got := find("status=queued", ""); got != "5#1 7#2 " {
			t.Errorf("after moving down: %q", got)
		}
	})
}
