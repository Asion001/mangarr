package app_test

import (
	"fmt"
	"maps"
	"slices"
	"testing"
	"time"

	"github.com/Asion001/mangarr/internal/dbtest"
	"github.com/Asion001/mangarr/internal/model"
	"github.com/Asion001/mangarr/internal/modules/source"
	"github.com/Asion001/mangarr/internal/series"
	"github.com/Asion001/mangarr/internal/testutil/fakesource"
)

func TestChapterReconciliation(t *testing.T) {
	const title = "The Lost Umbrella"
	for _, tc := range []struct {
		name, alternateTitle string
		volume               int
		merge, offset        bool
	}{
		{"same story", title, 2, true, false},
		{"different volume", title, 3, false, false},
		{"different story", "The Last Train Home", 2, false, false},
		{"offset survives partial refresh", title, 2, true, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			sc := fakesource.NewScenario(t.Name())
			original := make(map[string]fakesource.Chapter)
			target := make(map[string]float64)
			main, other := []float64{10, 10.5, 11}, []float64{10, 10.1, 11}
			if tc.offset {
				main, other = []float64{10, 11, 12}, []float64{11, 12, 13}
			}
			add := func(id string, numbers []float64, middleVolume int, story string) *fakesource.Manga {
				sc.Sources = append(sc.Sources, source.SourceInfo{ID: id, Name: id, Lang: "en"})
				m := &fakesource.Manga{SourceID: id, URL: "/" + id, Title: "Lake Stories", Status: source.StatusOngoing}
				for i, n := range numbers {
					name := []string{"Summer at the Lake", story, "An Unexpected Visitor"}[i]
					volume := []int{2, middleVolume, 2}[i]
					ch := fakesource.Chapter{
						URL: fmt.Sprintf("/%s/c%g", id, n), Number: n, Uploaded: time.Unix(1700000000+int64(i), 0),
						Name: fmt.Sprintf("Vol. %d Chapter %g: %s", volume, n, name),
					}
					original[ch.URL] = ch
					target[ch.URL] = n
					if tc.merge {
						target[ch.URL] = main[i]
					}
					m.Chapters = append(m.Chapters, ch)
				}
				sc.AddManga(m)
				return m
			}
			alternate := add("secondary", other, tc.volume, tc.alternateTitle)
			primary := add("primary", main, 2, title)
			slices.Reverse(primary.Chapters)
			e := newTestApp(t, dbtest.DSNs(t)["sqlite"])
			mod := e.addFakeModule(t, t.Name())
			req := series.AddRequest{Title: primary.Title, RootFolderID: e.RFID, Monitor: model.MonitorNone, MonitorNew: model.MonitorNone, NoRefresh: true}
			for _, m := range []*fakesource.Manga{alternate, primary} {
				req.Sources = append(req.Sources, series.SourceLink{ModuleID: mod, SourceID: m.SourceID, URL: m.URL, SourceName: m.SourceID, Lang: "en"})
			}
			ser, err := e.App.Series.Add(e.Ctx, req)
			if err != nil {
				t.Fatal(err)
			}
			// Give the second link first priority. Use the same order as the
			// inherited ranks in case the startup scheduler ran before this call.
			var links []int64
			if err := e.App.DB.NewSelect().Model((*model.SeriesSource)(nil)).Column("id").Where("series_id = ?", ser.ID).Order("id DESC").Scan(e.Ctx, &links); err != nil {
				t.Fatal(err)
			}
			if err := e.App.Series.ReorderSources(e.Ctx, ser.ID, links); err != nil {
				t.Fatal(err)
			}

			want := main
			if !tc.merge {
				want = []float64{10, 10.1, 10.5, 11}
			}
			var chapterIDs map[float64]int64
			var releaseIDs map[string]int64
			for pass := 1; pass <= 2; pass++ {
				partial := tc.offset && pass == 2
				if pass == 2 {
					sc.Update(func() {
						if partial {
							// Only alternate 13 remains. It must still point to primary 12.
							primary.Chapters = nil
							alternate.Chapters = alternate.Chapters[2:]
							return
						}
						slices.Reverse(primary.Chapters)
						slices.Reverse(alternate.Chapters)
					})
				}
				// A later refresh can poll just the secondary with the preferred
				// catalog still stored in the database.
				onlyDue := pass == 2 && !partial
				if onlyDue {
					_, err := e.App.DB.NewUpdate().Model((*model.SeriesSource)(nil)).Set("next_check_at = ?", time.Now().UTC().Add(-time.Hour)).Where("id = ?", links[1]).Exec(e.Ctx)
					if err != nil {
						t.Fatal(err)
					}
				}
				res, err := e.App.Refresher.SyncSeries(e.Ctx, ser.ID, onlyDue)
				if err != nil || res.Failed != 0 || (pass == 2 && (res.NewChapters != 0 || res.NewReleases != 0)) {
					t.Fatalf("sync %d: %+v, %v", pass, res, err)
				}
				var chapters []model.Chapter
				if err := e.App.DB.NewSelect().Model(&chapters).Where("series_id = ?", ser.ID).Order("number_sort").Scan(e.Ctx); err != nil {
					t.Fatal(err)
				}
				if len(chapters) != len(want) {
					t.Fatalf("sync %d: got %d chapters, want %v", pass, len(chapters), want)
				}
				ids := make(map[float64]int64)
				for i, ch := range chapters {
					if ch.NumberSort != want[i] || ch.NumberKey != fmt.Sprint(want[i]) || ch.Monitored {
						t.Fatalf("sync %d: chapter %d = %q (%g), monitored=%v, want %g unmonitored", pass, i, ch.NumberKey, ch.NumberSort, ch.Monitored, want[i])
					}
					if ch.NumberSort == main[1] && (ch.Title != title || ch.Volume != "2") {
						t.Fatalf("primary story changed to %q, volume %q", ch.Title, ch.Volume)
					}
					ids[ch.NumberSort] = ch.ID
				}
				var releases []model.ChapterRelease
				if err := e.App.DB.NewSelect().Model(&releases).Where("series_id = ?", ser.ID).Scan(e.Ctx); err != nil {
					t.Fatal(err)
				}
				current := make(map[string]int64)
				for _, rel := range releases {
					raw, ok := original[rel.ChapterURL]
					n := target[rel.ChapterURL]
					removed := partial && rel.ChapterURL != "/secondary/c13"
					if !ok || rel.Removed != removed || rel.RawNumber != raw.Number || rel.Name != raw.Name || rel.ChapterID == nil || *rel.ChapterID != ids[n] {
						t.Fatalf("sync %d: release %q changed or assigned to the wrong chapter, want %g", pass, rel.ChapterURL, n)
					}
					current[rel.ChapterURL] = rel.ID
				}
				if len(releases) != 6 || len(current) != 6 {
					t.Fatalf("sync %d: got %d releases, %d distinct URLs, want 6 each", pass, len(releases), len(current))
				}
				if pass == 2 && (!maps.Equal(chapterIDs, ids) || !maps.Equal(releaseIDs, current)) {
					t.Fatal("resync changed chapter or release IDs")
				}
				chapterIDs, releaseIDs = ids, current
			}
		})
	}
}
