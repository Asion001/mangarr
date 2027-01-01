package downloads

import (
	"io"
	"log/slog"
	"testing"
	"time"

	"github.com/Asion001/mangarr/internal/db"
	"github.com/Asion001/mangarr/internal/dbtest"
	"github.com/Asion001/mangarr/internal/model"
	"github.com/Asion001/mangarr/internal/settings"
)

// TestReadingGivesHighPriority: the download of a chapter someone reads has
// high priority, ahead of a comparison, until nobody reads it any more.
// Priority given or taken by hand stays as it was put.
func TestReadingGivesHighPriority(t *testing.T) {
	for dialect, open := range map[string]func(testing.TB) *db.DB{"sqlite": dbtest.SQLite, "postgres": dbtest.Postgres} {
		t.Run(dialect, func(t *testing.T) {
			d := open(t)
			ctx := t.Context()
			q, chapters := rankFixture(t, d, 5)
			m := NewManager(d, q.bus, nil, settings.NewStore(d), nil, q, nil, slog.New(slog.NewTextHandler(io.Discard, nil)), t.TempDir())
			jobs := enqueueRankJobs(t, q, chapters) // the 2nd and 4th are reprocess jobs
			cmp, err := q.EnqueueComparison(ctx, chapters[4].SeriesID, chapters[4].ID, "0123456789abcdef")
			if err != nil {
				t.Fatal(err)
			}
			check := func(what string, high ...int64) {
				t.Helper()
				var got []model.DownloadJob
				if err := d.NewSelect().Model(&got).Where("high_priority = ?", true).Order("id").Scan(ctx); err != nil {
					t.Fatal(err)
				}
				ok := len(got) == len(high)
				for i := range got {
					ok = ok && got[i].ID == high[i] && got[i].Reading == (got[i].ID == jobs[2].ID)
				}
				if !ok {
					t.Fatalf("%s: high priority %+v, want %v", what, got, high)
				}
			}
			now := time.Now()
			for _, i := range []int{1, 2} { // the 2nd already has a file: it isn't streamed
				m.ReadingNow(chapters[i].ID)
			}
			m.followReading(ctx, now)
			check("while it is read", jobs[2].ID, cmp.ID)
			list, err := q.ListPage(ctx, ListFilter{}, 1, 10)
			if err != nil {
				t.Fatal(err)
			}
			var order []int64
			for _, j := range list.Items {
				order = append(order, j.ID)
			}
			if order[0] != jobs[2].ID || order[1] != cmp.ID || order[2] != jobs[0].ID {
				t.Fatalf("order: %v", order)
			}
			m.followReading(ctx, now.Add(ReadingFor+time.Minute))
			check("afterwards", cmp.ID)

			// taken away by hand, it stays away while the reading goes on
			m.ReadingNow(chapters[2].ID)
			m.followReading(ctx, now)
			check("read again", jobs[2].ID, cmp.ID)
			if n, err := m.Bulk(ctx, []int64{jobs[2].ID}, "normal"); err != nil || n != 1 {
				t.Fatalf("normal: %d %v", n, err)
			}
			m.ReadingNow(chapters[2].ID)
			m.followReading(ctx, now)
			check("declined", cmp.ID)

			// given by hand, reading doesn't take it back
			if n, err := m.Bulk(ctx, []int64{jobs[0].ID, jobs[0].ID}, "high"); err != nil || n != 1 {
				t.Fatalf("high: %d %v", n, err)
			}
			m.ReadingNow(chapters[0].ID)
			m.followReading(ctx, now)
			m.followReading(ctx, now.Add(ReadingFor+time.Minute))
			check("by hand", jobs[0].ID, cmp.ID)

			// a restart forgets who was reading
			m.ReadingNow(chapters[2].ID)
			m.followReading(ctx, now)
			m.reading = readers{}
			m.followReading(ctx, now)
			check("after a restart", jobs[0].ID, cmp.ID)
		})
	}
}
