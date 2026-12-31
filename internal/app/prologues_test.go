package app_test

import (
	"bytes"
	"fmt"
	"maps"
	"os"
	"path/filepath"
	"strconv"
	"testing"
	"time"

	"github.com/Asion001/mangarr/internal/dbtest"
	"github.com/Asion001/mangarr/internal/model"
	"github.com/Asion001/mangarr/internal/modules/source"
	"github.com/Asion001/mangarr/internal/series"
	"github.com/Asion001/mangarr/internal/testutil/fakesource"
)

// The plain source reports 0.1 and 0.10 as the same float. Their literal
// labels distinguish two releases that also appear as 0.01 and 0.10 elsewhere.
func TestProloguesAcrossSources(t *testing.T) {
	titles := []string{
		"First", "Second", "Third", "Fourth", "Fifth", "Sixth", "Seventh", "Eighth",
		"Ninth", "Tenth", "Eleventh", "Twelfth", "Thirteenth", "Fourteenth", "Fifteenth", "Sixteenth",
		"", // Chapter 1
	}
	for _, order := range [][]string{{"plain", "padded"}, {"padded", "plain"}} {
		t.Run(order[0]+"-first", func(t *testing.T) {
			sc := fakesource.NewScenario(t.Name())
			want := make(map[string]int) // original release URL to reading position
			for _, id := range order {
				sc.Sources = append(sc.Sources, source.SourceInfo{ID: id, Name: id, Lang: "en"})
				m := &fakesource.Manga{SourceID: id, URL: "/" + id + "/story", Title: "Short Stories", Status: source.StatusOngoing}
				for i, title := range titles {
					label, name := "1", "Chapter 1"
					if title != "" {
						label = fmt.Sprintf("0.%d", i+1)
						if id == "padded" {
							label = fmt.Sprintf("0.%02d", i+1)
						}
						name = "Chapter " + label + ": " + title
					}
					number, err := strconv.ParseFloat(label, 64)
					if err != nil {
						t.Fatal(err)
					}
					url := m.URL + "/c" + label
					want[url] = i
					m.Chapters = append(m.Chapters, fakesource.Chapter{URL: url, Name: name, Number: number, Uploaded: time.Unix(1700000000+int64(i), 0)})
				}
				sc.AddManga(m)
			}
			e := newTestApp(t, dbtest.DSNs(t)["sqlite"])
			mod := e.addFakeModule(t, t.Name())
			req := series.AddRequest{Title: "Short Stories", RootFolderID: e.RFID, Monitor: model.MonitorNone, NoRefresh: true}
			for _, id := range order {
				req.Sources = append(req.Sources, series.SourceLink{ModuleID: mod, SourceID: id, URL: "/" + id + "/story", SourceName: id, Lang: "en"})
			}
			ser, err := e.App.Series.Add(e.Ctx, req)
			if err != nil {
				t.Fatal(err)
			}

			var ids [17]int64
			for pass := 1; pass <= 2; pass++ {
				res, err := e.App.Refresher.SyncSeries(e.Ctx, ser.ID, false)
				if err != nil || res.Failed != 0 {
					t.Fatalf("sync %d: %+v, %v", pass, res, err)
				}
				var chapters []model.Chapter
				if err := e.App.DB.NewSelect().Model(&chapters).Where("series_id = ?", ser.ID).Order("number_sort", "id").Scan(e.Ctx); err != nil {
					t.Fatal(err)
				}
				if len(chapters) != len(titles) {
					t.Fatalf("sync %d: got %d chapters, want 17", pass, len(chapters))
				}
				for i, ch := range chapters {
					n := float64(i+1) / 100
					if i == 16 {
						n = 1
					}
					if ch.NumberSort != n || ch.NumberKey != strconv.FormatFloat(n, 'f', -1, 64) || ch.Title != titles[i] {
						t.Fatalf("sync %d position %d: got %q (%g) %q, want %g %q", pass, i+1, ch.NumberKey, ch.NumberSort, ch.Title, n, titles[i])
					}
					if pass == 2 && ch.ID != ids[i] {
						t.Fatalf("chapter %s changed identity on resync", ch.NumberKey)
					}
					ids[i] = ch.ID
				}
				var releases []model.ChapterRelease
				if err := e.App.DB.NewSelect().Model(&releases).Where("series_id = ?", ser.ID).Scan(e.Ctx); err != nil {
					t.Fatal(err)
				}
				remaining := maps.Clone(want)
				for _, rel := range releases {
					i, ok := remaining[rel.ChapterURL]
					if !ok || rel.Removed || rel.ChapterID == nil || *rel.ChapterID != ids[i] {
						t.Fatalf("sync %d: unexpected, duplicate or misplaced release %q", pass, rel.ChapterURL)
					}
					delete(remaining, rel.ChapterURL)
				}
				if len(remaining) != 0 {
					t.Fatalf("sync %d: missing releases %v", pass, remaining)
				}
			}
		})
	}
}

// A repaired prologue keeps its old file name (0.2). The twentieth prologue
// is numbered 0.2 when it comes out, and must not take the file's place.
func TestNewPrologueKeepsOlderFile(t *testing.T) {
	sc := fakesource.NewScenario(t.Name())
	sc.Sources = []source.SourceInfo{{ID: "A", Name: "A", Lang: "en"}}
	chapters := make([]fakesource.Chapter, 20)
	for i := range chapters {
		label := fmt.Sprintf("0.%d", i+1)
		n, _ := strconv.ParseFloat(label, 64)
		chapters[i] = fakesource.Chapter{URL: "/a/c" + label, Name: "Chapter " + label, Number: n, Uploaded: time.Unix(1700000000+int64(i), 0)}
	}
	sc.AddManga(&fakesource.Manga{SourceID: "A", URL: "/a", Title: "Stories", Status: source.StatusOngoing, Chapters: chapters[:16]})
	e := newTestApp(t, dbtest.DSNs(t)["sqlite"])
	mod := e.addFakeModule(t, t.Name())
	ser, err := e.App.Series.Add(e.Ctx, series.AddRequest{Title: "Stories", RootFolderID: e.RFID, Monitor: model.MonitorAll, SearchMissing: true,
		Sources: []series.SourceLink{{ModuleID: mod, SourceID: "A", URL: "/a", SourceName: "A", Lang: "en"}}})
	if err != nil {
		t.Fatal(err)
	}
	e.runCommand(t, "RefreshSeries", map[string]any{"seriesId": ser.ID})
	waitFor(t, 60*time.Second, "sixteen files", func() bool { return len(e.chapterFiles(t, ser.ID)) == 16 })

	dir := filepath.Join(e.Root, "Stories")
	second := e.chapterFiles(t, ser.ID)["0.02"]
	const oldName = "Stories Ch.0000.2.cbz"
	if err := os.Rename(filepath.Join(dir, second.RelativePath), filepath.Join(dir, oldName)); err != nil {
		t.Fatal(err)
	}
	if _, err := e.App.DB.NewUpdate().Model((*model.ChapterFile)(nil)).Set("relative_path = ?", oldName).Where("id = ?", second.ID).Exec(e.Ctx); err != nil {
		t.Fatal(err)
	}
	before, err := os.ReadFile(filepath.Join(dir, oldName))
	if err != nil {
		t.Fatal(err)
	}

	sc.Update(func() { sc.Mangas["A|/a"].Chapters = chapters })
	e.runCommand(t, "RefreshSeries", map[string]any{"seriesId": ser.ID})
	waitFor(t, 60*time.Second, "twenty files", func() bool { return len(e.chapterFiles(t, ser.ID)) == 20 })
	files := e.chapterFiles(t, ser.ID)
	if files["0.02"].RelativePath != oldName || files["0.2"].RelativePath != "Stories Ch.0000.2 (2).cbz" {
		t.Fatalf("second %q, twentieth %q", files["0.02"].RelativePath, files["0.2"].RelativePath)
	}
	if after, err := os.ReadFile(filepath.Join(dir, oldName)); err != nil || !bytes.Equal(before, after) {
		t.Fatalf("the second prologue's file changed: %v", err)
	}
}
