package app_test

import (
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/Asion001/mangarr/internal/api"
	"github.com/Asion001/mangarr/internal/dbtest"
	"github.com/Asion001/mangarr/internal/imports"
	"github.com/Asion001/mangarr/internal/model"
	"github.com/Asion001/mangarr/internal/modules/source"
	"github.com/Asion001/mangarr/internal/readstate"
	"github.com/Asion001/mangarr/internal/series"
	"github.com/Asion001/mangarr/internal/testutil/fakesource"
)

func numbered(prefix string, n int) []fakesource.Chapter {
	var out []fakesource.Chapter
	for i := 1; i <= n; i++ {
		c := string(rune('0' + i))
		out = append(out, fakesource.Chapter{URL: prefix + "/c" + c, Name: "Chapter " + c, Number: float64(i), Uploaded: time.Now(), Pages: 6})
	}
	return out
}

func (e *testEnv) addUser(t *testing.T, name string) int64 {
	t.Helper()
	var g model.Group
	if err := e.App.DB.NewSelect().Model(&g).Where("builtin = ?", model.GroupAdmins).Scan(e.Ctx); err != nil {
		t.Fatal(err)
	}
	u := &model.User{Username: name, GroupID: g.ID, CreatedAt: time.Now().UTC()}
	if _, err := e.App.DB.NewInsert().Model(u).Exec(e.Ctx); err != nil {
		t.Fatal(err)
	}
	return u.ID
}

func (e *testEnv) chapters(t *testing.T, seriesID int64) map[string]model.Chapter {
	t.Helper()
	var list []model.Chapter
	if err := e.App.DB.NewSelect().Model(&list).Where("series_id = ?", seriesID).Scan(e.Ctx); err != nil {
		t.Fatal(err)
	}
	out := map[string]model.Chapter{}
	for _, c := range list {
		out[c.NumberKey] = c
	}
	return out
}

func (e *testEnv) entries(t *testing.T, id int64) map[string]model.ImportEntry {
	t.Helper()
	list, _, err := e.App.Imports.Entries(e.Ctx, id, imports.EntryFilter{}, 0, 0)
	if err != nil {
		t.Fatal(err)
	}
	out := map[string]model.ImportEntry{}
	for _, x := range list {
		out[x.Title] = x
	}
	return out
}

// otherServer is a second Mangarr with three titles: one whose source this
// server has too, one whose source it doesn't, and one it has itself.
func otherServer(t *testing.T, name string) (*testEnv, *httptest.Server, string) {
	t.Helper()
	sc := fakesource.NewScenario("there-" + name)
	sc.Sources = []source.SourceInfo{{ID: "A", Name: "Source A", Lang: "en"}, {ID: "Z", Name: "Source Z", Lang: "en"}}
	sc.AddManga(&fakesource.Manga{SourceID: "A", URL: "/shared", Title: "Shared", Status: source.StatusOngoing, Chapters: numbered("/shared", 4)})
	sc.AddManga(&fakesource.Manga{SourceID: "Z", URL: "/gone", Title: "Gone", Status: source.StatusOngoing, Chapters: numbered("/gone", 2)})
	sc.AddManga(&fakesource.Manga{SourceID: "A", URL: "/both", Title: "Both", Status: source.StatusOngoing, Chapters: numbered("/both", 2)})
	there := newTestApp(t, "sqlite://"+filepath.Join(t.TempDir(), "there.db"))
	mod := there.addFakeModule(t, "there-"+name)
	if _, err := there.App.DB.NewUpdate().Model((*model.RootFolder)(nil)).Set("name = 'Comics'").Where("id = ?", there.RFID).Exec(there.Ctx); err != nil {
		t.Fatal(err)
	}
	reader := there.addUser(t, "mika")
	tag := &model.Tag{Label: "favourite"}
	if _, err := there.App.DB.NewInsert().Model(tag).Exec(there.Ctx); err != nil {
		t.Fatal(err)
	}
	for _, m := range []struct {
		title, source, url string
		n                  int
	}{{"Shared", "A", "/shared", 4}, {"Gone", "Z", "/gone", 2}, {"Both", "A", "/both", 2}} {
		ser, err := there.App.Series.Add(there.Ctx, series.AddRequest{Title: m.title, RootFolderID: there.RFID, Monitor: model.MonitorAll, SearchMissing: true,
			Tags: []int64{tag.ID}, ReadingDirection: "webtoon", Sources: []series.SourceLink{{ModuleID: mod, SourceID: m.source, URL: m.url, Lang: "en"}}})
		if err != nil {
			t.Fatal(err)
		}
		there.runCommand(t, "RefreshSeries", map[string]any{"seriesId": ser.ID})
		waitFor(t, 30*time.Second, m.title+" downloaded", func() bool { return len(there.chapterFiles(t, ser.ID)) == m.n })
		chs := there.chapters(t, ser.ID)
		now := time.Now().UTC()
		for key, st := range map[string]model.ChapterReadState{"1": {Completed: true}, "2": {Page: 3}} {
			st.UserID, st.ChapterID, st.SeriesID, st.ReadAt, st.SyncedAt = reader, chs[key].ID, ser.ID, &now, now
			if err := readstate.Save(there.Ctx, there.App.DB, &st); err != nil {
				t.Fatal(err)
			}
		}
	}
	srv := httptest.NewServer(api.New(there.App))
	t.Cleanup(srv.Close)
	g, err := there.App.Settings.General(there.Ctx)
	if err != nil {
		t.Fatal(err)
	}
	return there, srv, g.APIKey
}

// hereFor is the server that imports: it has Source A and the title Both
// with its first chapter downloaded.
func hereFor(t *testing.T, name, dsn string) (*testEnv, int64) {
	t.Helper()
	sc := fakesource.NewScenario("here-" + name)
	sc.Sources = []source.SourceInfo{{ID: "A", Name: "Source A", Lang: "en"}}
	sc.AddManga(&fakesource.Manga{SourceID: "A", URL: "/shared", Title: "Shared", Status: source.StatusOngoing, Chapters: numbered("/shared", 5)})
	sc.AddManga(&fakesource.Manga{SourceID: "A", URL: "/both", Title: "Both", Status: source.StatusOngoing, Chapters: numbered("/both", 1)})
	here := newTestApp(t, dsn)
	mod := here.addFakeModule(t, "here-"+name)
	both, err := here.App.Series.Add(here.Ctx, series.AddRequest{Title: "Both", RootFolderID: here.RFID, Monitor: model.MonitorAll, SearchMissing: true,
		Sources: []series.SourceLink{{ModuleID: mod, SourceID: "A", URL: "/both", Lang: "en"}}})
	if err != nil {
		t.Fatal(err)
	}
	here.runCommand(t, "RefreshSeries", map[string]any{"seriesId": both.ID})
	waitFor(t, 30*time.Second, "Both downloaded here", func() bool { return len(here.chapterFiles(t, both.ID)) == 1 })
	return here, both.ID
}

// TestImportMangarrServer imports another server's library over a
// connection: titles, tags, monitoring and progress first, then the chapter
// files, with what can't be copied downloaded from the source instead.
func TestImportMangarrServer(t *testing.T) {
	for dialect, dsn := range dbtest.DSNs(t) {
		t.Run(dialect, func(t *testing.T) {
			there, srv, key := otherServer(t, "copy-"+dialect)
			here, both := hereFor(t, "copy-"+dialect, dsn)
			me := here.addUser(t, "sam")

			// a chapter whose file was damaged on the other server's disk
			var sharedThere model.Series
			if err := there.App.DB.NewSelect().Model(&sharedThere).Where("title = 'Shared'").Scan(there.Ctx); err != nil {
				t.Fatal(err)
			}
			damaged := filepath.Join(there.Root, sharedThere.Path, there.chapterFiles(t, sharedThere.ID)["4"].RelativePath)
			data, err := os.ReadFile(damaged)
			if err != nil {
				t.Fatal(err)
			}
			data[len(data)/2] ^= 0xff
			if err := os.WriteFile(damaged, data, 0o664); err != nil {
				t.Fatal(err)
			}

			if _, err := here.App.Imports.CreateFromMangarr(here.Ctx, srv.URL, "wrong"); err == nil || !strings.Contains(err.Error(), "API key") {
				t.Fatalf("wrong key: %v", err)
			}
			imp, err := here.App.Imports.CreateFromMangarr(here.Ctx, srv.URL+"/", key)
			if err != nil {
				t.Fatal(err)
			}
			if imp.Info.Files != 8 || imp.Info.FilesSize == 0 || len(imp.Info.Readers) != 1 || imp.Options.Chapters != model.ChaptersCopy {
				t.Fatalf("import = %+v %+v", imp.Info, imp.Options)
			}
			if err := here.App.Imports.Map(here.Ctx, imp.ID, nil, nil); err != nil {
				t.Fatal(err)
			}
			got := here.entries(t, imp.ID)
			for title, state := range map[string]string{"Shared": model.EntryReady, "Gone": model.EntryReady, "Both": model.EntryLibrary} {
				if got[title].State != state || !got[title].Selected {
					t.Fatalf("%s: %s selected=%v (%s)", title, got[title].State, got[title].Selected, got[title].Message)
				}
			}
			// without the files a title needs a source here
			opts := imp.Options
			opts.Readers = map[string]int64{"mika": me}
			opts.Chapters = model.ChaptersDownload
			if _, err := here.App.Imports.SetOptions(here.Ctx, imp.ID, opts); err != nil {
				t.Fatal(err)
			}
			if g := here.entries(t, imp.ID)["Gone"]; g.State != model.EntryReview || g.Selected {
				t.Fatalf("gone without copying: %s selected=%v", g.State, g.Selected)
			}
			opts.Chapters = model.ChaptersCopy
			if _, err := here.App.Imports.SetOptions(here.Ctx, imp.ID, opts); err != nil {
				t.Fatal(err)
			}
			if g := here.entries(t, imp.ID)["Gone"]; g.State != model.EntryReady || !g.Selected {
				t.Fatalf("gone with copying again: %s selected=%v", g.State, g.Selected)
			}

			if err := here.App.Imports.PauseCopy(here.Ctx, imp.ID, true); err != nil {
				t.Fatal(err)
			}
			res, err := here.App.Imports.Run(here.Ctx, imp.ID, nil)
			if err != nil || res.Added != 2 || res.Merged != 1 || res.Failed != 0 {
				t.Fatalf("run: %+v %v %+v", res, err, here.entries(t, imp.ID))
			}
			got = here.entries(t, imp.ID)
			shared, gone := *got["Shared"].SeriesID, *got["Gone"].SeriesID
			if *got["Both"].SeriesID != both {
				t.Fatal("Both wasn't merged into the title here")
			}
			ser, err := here.App.Series.Get(here.Ctx, shared)
			if err != nil || len(ser.Tags) != 1 || ser.ReadingDirection != "webtoon" || ser.AddOptions.Pending {
				t.Fatalf("shared = %+v %v", ser, err)
			}
			// paused: nothing is copied, and a refresh doesn't download what a
			// copy is on its way for, only the chapter the other server lacks
			here.runCommand(t, imports.CopyCommand, nil)
			here.runCommand(t, "RefreshSeries", map[string]any{"seriesId": shared})
			waitFor(t, 30*time.Second, "chapter 5 from the source", func() bool { return len(here.chapterFiles(t, shared)) == 1 })
			time.Sleep(300 * time.Millisecond)
			if files := here.chapterFiles(t, shared); len(files) != 1 || files["5"].ID == 0 {
				t.Fatalf("downloaded although the copy waits: %+v", files)
			}
			imp, _ = here.App.Imports.Get(here.Ctx, imp.ID)
			p, err := here.App.Imports.Copying(here.Ctx, imp)
			if err != nil || p.Waiting != 7 || !p.Paused || !p.Connected || p.AllBytes == 0 {
				t.Fatalf("progress = %+v %v", p, err)
			}

			// the key is never given out
			hsrv := httptest.NewServer(api.New(here.App))
			defer hsrv.Close()
			g, _ := here.App.Settings.General(here.Ctx)
			req, _ := http.NewRequest(http.MethodGet, hsrv.URL+"/api/v1/imports", nil)
			req.Header.Set("X-Api-Key", g.APIKey)
			resp, err := http.DefaultClient.Do(req)
			if err != nil {
				t.Fatal(err)
			}
			body, _ := io.ReadAll(resp.Body)
			resp.Body.Close()
			if resp.StatusCode != 200 || strings.Contains(string(body), key) || !strings.Contains(string(body), `"connected":true`) {
				t.Fatalf("imports list: %d %s", resp.StatusCode, body)
			}
			if masked := here.App.Redactor(here.Ctx).String("key " + key); strings.Contains(masked, key) {
				t.Fatal("the key isn't masked in logs")
			}

			// a folder that can't be written holds up its own title only
			goneSer, _ := here.App.Series.Get(here.Ctx, gone)
			locked := filepath.Join(here.Root, goneSer.Path)
			if err := os.Chmod(locked, 0o555); err != nil {
				t.Fatal(err)
			}
			t.Cleanup(func() { _ = os.Chmod(locked, 0o775) })
			if os.Getuid() != 0 { // root writes anywhere
				if err := here.App.Imports.PauseCopy(here.Ctx, imp.ID, false); err != nil {
					t.Fatal(err)
				}
				waitFor(t, 60*time.Second, "the other titles", func() bool {
					i, err := here.App.Imports.Get(here.Ctx, imp.ID)
					return err == nil && i.Error != "" && len(here.chapterFiles(t, both)) == 2
				})
				here.waitIdle(t)
				if n := len(here.chapterFiles(t, gone)); n != 0 {
					t.Fatalf("%d files in a folder that can't be written", n)
				}
			}
			if err := os.Chmod(locked, 0o775); err != nil {
				t.Fatal(err)
			}
			if err := here.App.Imports.PauseCopy(here.Ctx, imp.ID, false); err != nil {
				t.Fatal(err)
			}
			waitFor(t, 60*time.Second, "all chapters", func() bool {
				return len(here.chapterFiles(t, shared)) == 5 && len(here.chapterFiles(t, gone)) == 2 && len(here.chapterFiles(t, both)) == 2
			})
			here.waitIdle(t)
			imp, _ = here.App.Imports.Get(here.Ctx, imp.ID)
			if p, _ = here.App.Imports.Copying(here.Ctx, imp); p.Done != 6 || p.Failed != 1 || p.Waiting != 0 {
				t.Fatalf("progress at the end = %+v", p)
			}
			if imp.RemoteKey != "" {
				t.Fatal("the key is kept after everything was copied")
			}
			theirs, mine := there.chapterFiles(t, sharedThere.ID), here.chapterFiles(t, shared)
			if theirs["1"].SHA256 != mine["1"].SHA256 || mine["1"].PageCount != 6 || mine["1"].SourceName != "Source A" {
				t.Fatalf("copied file = %+v, theirs %+v", mine["1"], theirs["1"])
			}
			if _, err := os.Stat(filepath.Join(here.Root, ser.Path, mine["1"].RelativePath)); err != nil {
				t.Fatal(err)
			}

			var states []model.ChapterReadState
			if err := here.App.DB.NewSelect().Model(&states).Where("user_id = ? AND series_id = ?", me, shared).Order("chapter_id").Scan(here.Ctx); err != nil {
				t.Fatal(err)
			}
			if len(states) != 2 || !states[0].Completed || states[1].Completed || states[1].Page != 3 {
				t.Fatalf("progress = %+v", states)
			}
			if left, _ := filepath.Glob(filepath.Join(here.App.Imports.Dir, "*.partial")); len(left) != 0 {
				t.Fatalf("temporary files left: %v", left)
			}
		})
	}
}

// TestImportMangarrFile imports the library from the small library file and
// from a full backup; the chapters come from the sources.
func TestImportMangarrFile(t *testing.T) {
	for dialect, dsn := range dbtest.DSNs(t) {
		t.Run(dialect, func(t *testing.T) {
			there, srv, key := otherServer(t, "file-"+dialect)
			here, _ := hereFor(t, "file-"+dialect, dsn)

			lib, err := there.App.Backups.CreateLibrary(there.Ctx)
			if err != nil {
				t.Fatal(err)
			}
			full, err := there.App.Backups.Create(there.Ctx, "manual")
			if err != nil {
				t.Fatal(err)
			}
			list, err := there.App.Backups.List()
			if err != nil || len(list) != 2 {
				t.Fatalf("backups = %+v %v", list, err)
			}
			for _, b := range list {
				if b.Restorable != (b.Name == full.Name) {
					t.Fatalf("restorable: %+v", b)
				}
			}
			var imp *model.Import
			for _, name := range []string{full.Name, lib.Name} {
				if imp, err = here.App.Imports.CreateFromLibraryFile(here.Ctx, name, filepath.Join(there.App.Backups.Dir(), name)); err != nil {
					t.Fatalf("%s: %v", name, err)
				}
				if imp.Info.Entries != 3 || imp.Info.Files != 8 || imp.Options.Chapters != model.ChaptersDownload || imp.RemoteKey != "" || imp.Info.Categories[0] != "Comics" {
					t.Fatalf("%s: %+v %+v", name, imp.Info, imp.Options)
				}
			}
			if _, err := here.App.Imports.CreateFromLibraryFile(here.Ctx, "x.zip", filepath.Join(there.Root, "nothing.zip")); err == nil {
				t.Fatal("a missing file was accepted")
			}
			if err := here.App.Imports.Map(here.Ctx, imp.ID, nil, nil); err != nil {
				t.Fatal(err)
			}
			res, err := here.App.Imports.Run(here.Ctx, imp.ID, nil)
			if err != nil || res.Added != 1 || res.Merged != 1 {
				t.Fatalf("run: %+v %v", res, err)
			}
			shared := *here.entries(t, imp.ID)["Shared"].SeriesID
			waitFor(t, 60*time.Second, "chapters from the source", func() bool { return len(here.chapterFiles(t, shared)) == 5 })

			// the title without a source comes once the servers are connected
			opts := imp.Options
			opts.Chapters = model.ChaptersCopy
			if _, err := here.App.Imports.SetOptions(here.Ctx, imp.ID, opts); err != nil {
				t.Fatal(err)
			}
			if _, err := here.App.Imports.Run(here.Ctx, imp.ID, nil); err == nil {
				t.Fatal("ran without a connection")
			}
			if err := here.App.Imports.Reconnect(here.Ctx, imp.ID, srv.URL, key); err != nil {
				t.Fatal(err)
			}
			if res, err = here.App.Imports.Run(here.Ctx, imp.ID, nil); err != nil || res.Added != 1 {
				t.Fatalf("second run: %+v %v", res, err)
			}
			gone := *here.entries(t, imp.ID)["Gone"].SeriesID
			waitFor(t, 60*time.Second, "copied chapters", func() bool { return len(here.chapterFiles(t, gone)) == 2 })
		})
	}
}
