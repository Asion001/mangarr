package refresh

import (
	"context"
	"fmt"
	"testing"
	"time"

	"github.com/uptrace/bun"

	"github.com/Asion001/mangarr/internal/db"
	"github.com/Asion001/mangarr/internal/dbtest"
	"github.com/Asion001/mangarr/internal/model"
	"github.com/Asion001/mangarr/internal/modules/source"
)

func TestReconcileExistingCatalogs(t *testing.T) {
	for _, tc := range []struct {
		name   string
		keeper string
		want   int
	}{
		{"primary imported", "10.5", 1},
		{"secondary imported", "10.1", 1},
		{"three sources one file", "10.1", 2},
		{"both imported", "", 0},
		{"separate progress", "", 0},
		{"failed retry", "", 0},
		{"active job", "", 0},
		{"history", "", 0},
		{"different language", "", 0},
		{"failed source", "", 0},
		{"removed release", "", 0},
		{"overlap with progress", "", 0},
	} {
		t.Run(tc.name, func(t *testing.T) {
			dbtest.ForEachDialect(t, func(t *testing.T, d *db.DB) {
				l := newPrologueLibrary(t, d)
				links := []model.SeriesSource{*l.link, *l.source("other")}
				numbers := [][]float64{{10, 10.5, 11}, {10, 10.1, 11}}
				if tc.name == "three sources one file" {
					links = append(links, *l.source("third"))
					numbers = append(numbers, []float64{10, 10.3, 11})
				}
				if tc.name == "overlap with progress" {
					numbers = [][]float64{{10, 11, 12, 13}, {11, 12, 13}}
				}
				for i, ns := range numbers {
					for j, n := range ns {
						title := []string{"Behind the Clouds", "Summer Festival", "Back to School", "Dark Horizon"}[j]
						l.release(&links[i], source.Chapter{URL: fmt.Sprintf("/%d/%g", i, n), Number: n, Name: fmt.Sprintf("Chapter %g: %s", n, title)})
					}
				}
				ch := l.chapters()["10.1"]
				switch tc.name {
				case "primary imported":
					l.file("10.5", "/0/10.5")
				case "secondary imported", "three sources one file":
					l.file("10.1", "/1/10.1")
				case "both imported":
					l.file("10.5", "/0/10.5")
					l.file("10.1", "/1/10.1")
				case "separate progress":
					l.read("10.1", 5)
				case "overlap with progress":
					l.read("11", 5)
				case "failed retry", "active job":
					status := model.JobFailed
					if tc.name == "active job" {
						status = model.JobQueued
					}
					l.insert(&model.DownloadJob{SeriesID: l.s.ID, ChapterID: ch.ID, Status: status, NotBefore: l.now, CreatedAt: l.now, UpdatedAt: l.now})
				case "history":
					l.insert(&model.History{SeriesID: l.s.ID, ChapterID: &ch.ID, EventType: model.HistoryDeleted, CreatedAt: l.now, Data: map[string]string{}})
				case "different language":
					links[1].Lang = "fr"
				case "failed source":
					links[1].LastError = "offline"
				case "removed release":
					l.exec("UPDATE chapter_releases SET removed = true WHERE chapter_id = ?", ch.ID)
				}
				if tc.want > 0 {
					l.read(tc.keeper, 8)
				}
				before, progress, rels := l.chapters(), l.progress(), l.releases()
				for pass := 0; pass < 2; pass++ {
					var moved, added int
					err := d.RunInTx(t.Context(), nil, func(ctx context.Context, tx bun.Tx) (err error) {
						moved, added, err = reconcileCatalogs(ctx, tx, l.s, links, l.now.Add(time.Hour))
						return err
					})
					if err != nil || moved != tc.want*(1-pass) || added != 0 {
						t.Fatalf("pass %d moved=%d new=%d err=%v", pass, moved, added, err)
					}
					after, got := l.chapters(), l.releases()
					if l.progress() != progress || len(after) != len(before)-tc.want || len(got) != len(rels) {
						t.Fatal("unexpected progress or row count")
					}
					for i, r := range rels {
						id := *r.ChapterID
						if tc.want > 0 && r.RawNumber > 10 && r.RawNumber < 11 {
							id = before[tc.keeper].ID
						}
						if got[i].ID != r.ID || got[i].ChapterID == nil || *got[i].ChapterID != id || got[i].RawNumber != r.RawNumber || got[i].ChapterURL != r.ChapterURL {
							t.Fatalf("wrong assignment for %s", r.ChapterURL)
						}
					}
					for key, row := range before {
						if row.FileID != nil && (after[key] == nil || after[key].ID != row.ID || after[key].FileID == nil || *after[key].FileID != *row.FileID) {
							t.Fatalf("file moved from %s", key)
						}
					}
				}
			})
		})
	}
}

func TestEstablishedNumber(t *testing.T) {
	c := &model.Chapter{ID: 99, NumberSort: 12, Title: "A Fresh Start"}
	old := &model.ChapterRelease{ChapterID: &c.ID, RawNumber: 13, Name: "Chapter 13: A Fresh Start"}
	for _, name := range []string{"Chapter 13", "Chapter 13: A New Beginning", "Vol. 2 Ch. 13: A Fresh Start"} {
		numbers := map[string]float64{}
		establishedNumbers([]source.Chapter{{URL: "/story", Number: 13, Name: name}}, map[string]*model.Chapter{"12": c}, map[string]*model.ChapterRelease{"/story": old}, numbers)
		if numbers["/story"] != 12 {
			t.Errorf("%q lost the established mapping", name)
		}
	}
}
