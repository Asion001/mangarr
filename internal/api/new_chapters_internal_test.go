package api

import (
	"testing"
	"time"

	"github.com/Asion001/mangarr/internal/access"
	"github.com/Asion001/mangarr/internal/model"
	"github.com/Asion001/mangarr/internal/readstate"
)

// A chapter is new until it is read or marked seen, and only for the
// person who hasn't.
func TestNewChapters(t *testing.T) {
	discoverTestDialects(t, func(t *testing.T, e *discoverTestEnv) {
		db := e.s.app.DB
		ser := e.add(t, "Fresh", 1)
		added := e.now.Add(-72 * time.Hour)
		if _, err := db.NewUpdate().Model((*model.Series)(nil)).Set("added_at = ?", added).Where("id = ?", ser.ID).Exec(e.ctx); err != nil {
			t.Fatal(err)
		}
		if _, err := db.NewUpdate().Model((*model.Chapter)(nil)).Set("first_seen_at = ?", added).Where("series_id = ?", ser.ID).Exec(e.ctx); err != nil {
			t.Fatal(err)
		}
		reader := access.AdminPrincipal(access.KindUser)
		reader.UserID = e.reader
		ctx := access.With(t.Context(), reader)
		cursor := &model.UpdateSeen{UserID: e.reader, SeenAt: e.now.Add(-48 * time.Hour), SeenRank: chapterUpdateRank, UpdatedAt: e.now}
		if _, err := db.NewInsert().Model(cursor).On("CONFLICT (user_id) DO UPDATE").Set("seen_at = EXCLUDED.seen_at").Exec(e.ctx); err != nil {
			t.Fatal(err)
		}
		chapter := func(n string, sort float64, at time.Time) int64 {
			c := &model.Chapter{SeriesID: ser.ID, NumberKey: n, NumberSort: sort, State: model.ChapterMissing, FirstSeenAt: at, UpdatedAt: at}
			if _, err := db.NewInsert().Model(c).Exec(e.ctx); err != nil {
				t.Fatal(err)
			}
			return c.ID
		}
		chapter("50", 50, e.now.Add(-60*time.Hour)) // before the cursor
		read := chapter("51", 51, e.now.Add(-3*time.Hour))
		seen := chapter("52", 52, e.now.Add(-2*time.Hour))
		fresh := chapter("53", 53, e.now.Add(-time.Hour))
		if err := readstate.Save(e.ctx, db, &model.ChapterReadState{UserID: e.reader, ChapterID: read, SeriesID: ser.ID, Completed: true, SyncedAt: e.now}); err != nil {
			t.Fatal(err)
		}
		if _, err := db.NewInsert().Model(&model.UpdateSeenItem{UserID: e.reader, Kind: "chapter", ItemID: seen, At: e.now}).Exec(e.ctx); err != nil {
			t.Fatal(err)
		}
		for _, id := range []int64{0, ser.ID} {
			got, err := e.s.newChapters(ctx, id)
			if err != nil {
				t.Fatal(err)
			}
			mine := 0
			for _, series := range got {
				if series == ser.ID {
					mine++
				}
			}
			if mine != 1 || got[fresh] != ser.ID {
				t.Fatalf("new chapters for series %d = %v, want only %d", id, got, fresh)
			}
		}
		chapters, err := e.s.chapterResources(ctx, ser.ID)
		if err != nil {
			t.Fatal(err)
		}
		for _, c := range chapters {
			if c.New != (c.ID == fresh) {
				t.Errorf("chapter %s new = %v", c.NumberKey, c.New)
			}
		}
		items := []SeriesResource{{Series: model.Series{ID: ser.ID}}, {Series: model.Series{ID: ser.ID}, Editions: []EditionSummary{{ID: ser.ID}, {ID: ser.ID + 1000}}}}
		if err := e.s.addNewCounts(ctx, items); err != nil {
			t.Fatal(err)
		}
		if items[0].Stats.NewCount != 1 || items[1].Stats.NewCount != 1 {
			t.Fatalf("counts = %d and %d, want 1 each", items[0].Stats.NewCount, items[1].Stats.NewCount)
		}
	})
}
