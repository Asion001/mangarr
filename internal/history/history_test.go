package history

import (
	"context"
	"testing"
	"time"

	"github.com/Asion001/mangarr/internal/db"
	"github.com/Asion001/mangarr/internal/dbtest"
	"github.com/Asion001/mangarr/internal/model"
)

func TestListFiltersAndSorts(t *testing.T) {
	dbtest.ForEachDialect(t, func(t *testing.T, d *db.DB) {
		ctx := context.Background()
		now := time.Now().UTC()
		root := &model.RootFolder{Path: "/library", Languages: []string{"en"}, CreatedAt: now}
		profile := &model.Profile{Name: "Default", IsDefault: true, Config: model.ProfileConfig{}, CreatedAt: now, UpdatedAt: now}
		if _, err := d.NewInsert().Model(root).Exec(ctx); err != nil {
			t.Fatal(err)
		}
		if _, err := d.NewInsert().Model(profile).Exec(ctx); err != nil {
			t.Fatal(err)
		}
		addSeries := func(title string) *model.Series {
			s := &model.Series{Title: title, SortTitle: title, Status: "ongoing", Monitored: true, MonitorNew: model.MonitorAll,
				RootFolderID: root.ID, Path: title, ProfileID: profile.ID, Language: "en", SourcePriorityMode: "custom",
				ReadingDirection: "rtl", Tags: []int64{}, Metadata: model.SeriesMetadata{}, AddOptions: model.AddOptions{},
				BlockedScanlators: []string{}, AddedAt: now, UpdatedAt: now}
			if _, err := d.NewInsert().Model(s).Exec(ctx); err != nil {
				t.Fatal(err)
			}
			return s
		}
		alpha, zulu := addSeries("Alpha"), addSeries("Zulu")
		if err := Record(ctx, d, alpha.ID, nil, model.HistoryImported, "Alpha chapter", nil); err != nil {
			t.Fatal(err)
		}
		if err := Record(ctx, d, zulu.ID, nil, model.HistoryFailed, "Zulu chapter", nil); err != nil {
			t.Fatal(err)
		}

		assertFirst := func(q Query, want int64) {
			t.Helper()
			page, err := List(ctx, d, q)
			if err != nil {
				t.Fatal(err)
			}
			if len(page.Items) == 0 || page.Items[0].SeriesID != want {
				t.Fatalf("query %+v returned %+v, want series %d first", q, page.Items, want)
			}
		}
		assertFirst(Query{}, zulu.ID)
		assertFirst(Query{Sort: "oldest"}, alpha.ID)
		assertFirst(Query{Sort: "series"}, alpha.ID)
		assertFirst(Query{Sort: "event"}, zulu.ID)
		assertFirst(Query{SeriesID: alpha.ID}, alpha.ID)

		// typed filters and column sorts, with details older events don't have
		if err := Record(ctx, d, alpha.ID, nil, model.HistoryUpscaled, "", map[string]string{"source": "Harbor Manga", "size": "31457280", "sizeOriginal": "41457280", "pages": "24", "upscaled": "true", "path": "a.cbz"}); err != nil {
			t.Fatal(err)
		}
		if _, err := d.NewUpdate().TableExpr("history").Set("created_at = ?", now.AddDate(0, 0, -3)).Where("event_type = ?", model.HistoryFailed).Exec(ctx); err != nil {
			t.Fatal(err)
		}
		for search, want := range map[string]int{
			"": 3, "event=imported,failed": 2, "size>20mb": 1, "size<20mb": 0, "source=\"harbor manga\"": 1, "upscaled=yes": 1, "upscaled!=yes": 2,
			"title=alp": 2, "days<2": 2, "days>2 zulu": 1, "release=zulu": 1, "by=auto": 3, "by=unknown": 0, "pages=24": 1,
		} {
			page, err := List(ctx, d, Query{Search: search})
			if err != nil {
				t.Fatalf("%q: %v", search, err)
			}
			if page.Total != want || page.All != 3 {
				t.Errorf("%q finds %d of %d, want %d of 3", search, page.Total, page.All, want)
			}
		}
		for name := range columns {
			if _, err := List(ctx, d, Query{Sort: "-" + name + ",time"}); err != nil {
				t.Errorf("sort by %s: %v", name, err)
			}
		}
		assertFirst(Query{Sort: "-day,title,-time", UTCOffset: 120}, alpha.ID)
		assertFirst(Query{Sort: "day,title", UTCOffset: -300}, zulu.ID)
		assertFirst(Query{Sort: "-size"}, alpha.ID)
		if names, err := Sources(ctx, d); err != nil || len(names) != 1 || names[0] != "Harbor Manga" {
			t.Errorf("sources = %v, %v", names, err)
		}
	})
}
