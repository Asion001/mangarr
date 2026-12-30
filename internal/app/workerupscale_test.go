package app_test

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/Asion001/mangarr/internal/api"
	"github.com/Asion001/mangarr/internal/comparing"
	"github.com/Asion001/mangarr/internal/dbtest"
	"github.com/Asion001/mangarr/internal/model"
	"github.com/Asion001/mangarr/internal/modules/source"
	"github.com/Asion001/mangarr/internal/series"
	"github.com/Asion001/mangarr/internal/settings"
	"github.com/Asion001/mangarr/internal/testutil/fakesource"
	"github.com/Asion001/mangarr/internal/testutil/fakeupscaler"
	"github.com/Asion001/mangarr/internal/upscaler"
	"github.com/Asion001/mangarr/internal/upscaling"
	"github.com/Asion001/mangarr/internal/worker"
)

// TestWorkerUpscalesAChapter: with the "mangarr workers" upscaler, the
// pages go to a worker a batch at a time and come back upscaled. Nothing
// else about processing changes — the profile, the chunking and the import
// are the same as with an upscaler on this machine.
func TestWorkerUpscalesAChapter(t *testing.T) {
	sc := fakesource.NewScenario("worker-upscale")
	sc.PageWidth = 200
	sc.Sources = []source.SourceInfo{{ID: "A", Name: "Source A", Lang: "en"}}
	sc.AddManga(&fakesource.Manga{SourceID: "A", URL: "/m", Title: "Small Pages", Status: source.StatusOngoing,
		Chapters: []fakesource.Chapter{
			{URL: "/c1", Name: "Chapter 1", Number: 1, Pages: 6, Uploaded: time.Now()},
			{URL: "/c2", Name: "Chapter 2", Number: 2, Pages: 6, Uploaded: time.Now()},
		}})

	e := newTestApp(t, dbtest.DSNs(t)["sqlite"])
	dl, _ := e.App.Settings.Downloads(e.Ctx)
	dl.MaxConcurrentProcessing = 2
	if err := e.App.Settings.Set(e.Ctx, settings.KeyDownloads, dl); err != nil {
		t.Fatal(err)
	}
	srv := httptest.NewServer(api.New(e.App))
	defer srv.Close()

	key, _, err := e.App.Auth.CreateWorker(e.Ctx, "gpu", []string{model.RoleUpscale}, 0)
	if err != nil {
		t.Fatal(err)
	}
	// the upscaler that the worker runs: the same engine the server would
	// use, on the other machine
	engine := upscaler.NewServer(upscaler.Config{TmpDir: t.TempDir(), Version: "test"}, fakeupscaler.Runner{},
		slog.New(slog.NewTextHandler(io.Discard, nil)))
	ctx, stop := context.WithCancel(e.Ctx)
	defer stop()
	wk, err := worker.New(worker.Config{ServerURL: srv.URL, Key: key, Roles: []string{model.RoleUpscale},
		Version: "test", Upscaler: engine, Log: slog.New(slog.NewTextHandler(io.Discard, nil))})
	if err != nil {
		t.Fatal(err)
	}
	go func() { _ = wk.Run(ctx) }()

	// the upscale module that hands batches to the workers
	up := &model.ProviderDefinition{Kind: "upscale", Implementation: "workers", Name: "Workers", Enabled: true,
		Settings: map[string]any{"timeoutMinutes": 2}}
	if err := e.App.Modules.Create(e.Ctx, up); err != nil {
		t.Fatal(err)
	}
	waitFor(t, 20*time.Second, "the worker to say hello", func() bool {
		var w model.Worker
		if err := e.App.DB.NewSelect().Model(&w).Where("name = ?", "gpu").Scan(e.Ctx); err != nil {
			return false
		}
		return w.LastSeenAt != nil && len(w.Info) > 0
	})

	mod := e.addFakeModule(t, "worker-upscale")
	ser, err := e.App.Series.Add(e.Ctx, series.AddRequest{Title: "Small Pages", RootFolderID: e.RFID, Monitor: model.MonitorAll, SearchMissing: true,
		Sources: []series.SourceLink{{ModuleID: mod, SourceID: "A", URL: "/m", SourceName: "Source A", Lang: "en"}}})
	if err != nil {
		t.Fatal(err)
	}
	e.runCommand(t, "RefreshSeries", map[string]any{"seriesId": ser.ID})
	waitFor(t, 30*time.Second, "downloads", func() bool { return len(e.chapterFiles(t, ser.ID)) == 2 })
	first := e.chapterFiles(t, ser.ID)["1"]
	if w := pageWidths(t, filepath.Join(e.Root, "Small Pages", first.RelativePath)); w[0] != 200 || first.Upscaled {
		t.Fatalf("the pages should arrive as they are: %v upscaled=%v", w, first.Upscaled)
	}

	var prof model.Profile
	_ = e.App.DB.NewSelect().Model(&prof).Where("id = ?", ser.ProfileID).Scan(e.Ctx)
	prof.Config.Upscale = model.UpscaleConfig{Enabled: true, MinWidth: 300, Model: "waifu2x-cunet", Noise: 1, Format: "png", Quality: 90}
	if _, err := e.App.DB.NewUpdate().Model(&prof).WherePK().Exec(e.Ctx); err != nil {
		t.Fatal(err)
	}
	fakeupscaler.Delay.Store(int64(500 * time.Millisecond))
	defer fakeupscaler.Delay.Store(0)
	e.runCommand(t, "UpscaleExisting", map[string]any{"seriesId": ser.ID})
	waitFor(t, 20*time.Second, "two processing tasks leased", func() bool {
		n, _ := e.App.DB.NewSelect().Model((*model.WorkerTask)(nil)).
			Where("kind = ? AND state = ?", model.TaskUpscale, model.TaskLeased).Count(e.Ctx)
		return n >= 2
	})
	waitFor(t, 60*time.Second, "the worker to upscale both chapters", func() bool {
		files := e.chapterFiles(t, ser.ID)
		return files["1"].Upscaled && files["2"].Upscaled
	})

	after := e.chapterFiles(t, ser.ID)["1"]
	if after.UpscaleModel != "waifu2x-cunet" || after.AvgWidth != 400 {
		t.Fatalf("after upscaling on a worker: %+v", after)
	}
	path := filepath.Join(e.Root, "Small Pages", after.RelativePath)
	if w := pageWidths(t, path); len(w) != 6 || w[0] != 400 {
		t.Fatalf("pages: %v", w)
	}
	if after.RelativePath != first.RelativePath {
		t.Fatalf("the file moved: %q -> %q", first.RelativePath, after.RelativePath)
	}
	// pages go over a few at a time, so a slow GPU shows progress and a big
	// chapter doesn't become one enormous transfer
	if n := fakeupscaler.MaxBatch.Load(); n == 0 || n > int64(upscaling.ChunkPages) {
		t.Fatalf("largest batch was %d pages", n)
	}
	// it was the worker that did it
	var tasks []model.WorkerTask
	if err := e.App.DB.NewSelect().Model(&tasks).Where("kind = ?", model.TaskUpscale).Scan(e.Ctx); err != nil {
		t.Fatal(err)
	}
	if len(tasks) == 0 {
		t.Fatal("no upscaling task reached a worker")
	}
	for _, task := range tasks {
		if task.State != model.TaskDone {
			t.Fatalf("task %d ended as %s: %s", task.ID, task.State, task.Error)
		}
	}

	// the server leaves all processing to its workers; comparing models still
	// works, on its own, with exactly the models asked for at twice the size
	dl.MaxLocalTasks = -1
	if err := e.App.Settings.Set(e.Ctx, settings.KeyDownloads, dl); err != nil {
		t.Fatal(err)
	}
	general, _ := e.App.Settings.General(e.Ctx)
	call := func(method, path, body string, out any) int {
		t.Helper()
		req, _ := http.NewRequest(method, srv.URL+"/api/v1/comparisons"+path, strings.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("X-Api-Key", general.APIKey)
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		if out != nil {
			_ = json.NewDecoder(resp.Body).Decode(out)
		}
		return resp.StatusCode
	}
	start := func(target int64) comparing.Comparison {
		t.Helper()
		var c comparing.Comparison
		body := fmt.Sprintf(`{"chapterId":%d,"pages":[0,3],"models":["waifu2x-cunet","realcugan"],"noise":1,"target":%d}`, after.ChapterID, target)
		if code := call("POST", "", body, &c); code != 200 || !c.Running || c.SeriesTitle != "Small Pages" || c.Chapter != "1" {
			t.Fatalf("starting a comparison: %d %+v", code, c)
		}
		return c
	}
	for _, target := range []int64{0, tasks[0].WorkerID} {
		c := start(target)
		waitFor(t, 20*time.Second, "the comparison", func() bool {
			call("GET", "/"+c.ID, "", &c)
			return !c.Running
		})
		if r := c.Results[0]; r.State != comparing.Done || len(r.Pages) != 2 || r.Pages[0].Width != 800 {
			t.Fatalf("on %d: %+v", target, r)
		}
		if r := c.Results[1]; r.State != comparing.Failed || !strings.Contains(r.Error, "not installed") {
			t.Fatalf("a model nobody has: %+v", r)
		}
		for path, want := range map[string]int{"/pages/1": 200, "/pages/1?model=waifu2x-cunet": 200, "/pages/1?model=realcugan": 404, "/pages/2": 404} {
			if code := call("GET", "/"+c.ID+path, "", nil); code != want {
				t.Fatalf("%s: %d, want %d", path, code, want)
			}
		}
	}
	c := start(model.RouteThisServer)
	waitFor(t, 20*time.Second, "the comparison on this server", func() bool {
		call("GET", "/"+c.ID, "", &c)
		return !c.Running
	})
	if c.Results[0].State != comparing.Failed {
		t.Fatalf("this server upscaled: %+v", c.Results[0])
	}

	// pages the worker hands back as they came, since its GPU broke them,
	// are no result
	fakeupscaler.Broken.Store(true)
	defer fakeupscaler.Broken.Store(false)
	c = start(0)
	waitFor(t, 20*time.Second, "the comparison on a broken GPU", func() bool {
		call("GET", "/"+c.ID, "", &c)
		return !c.Running
	})
	if r := c.Results[0]; r.State != comparing.Failed || !strings.Contains(r.Error, "as it was") {
		t.Fatalf("on a broken GPU: %+v", r)
	}
	fakeupscaler.Broken.Store(false)

	// stopping it takes the pages back from the worker
	fakeupscaler.Delay.Store(int64(3 * time.Second))
	c = start(0)
	leased := func(cancelled bool) bool {
		n, _ := e.App.DB.NewSelect().Model((*model.WorkerTask)(nil)).
			Where("kind = ? AND job_id IS NULL AND state = ? AND cancel = ?", model.TaskUpscale, model.TaskLeased, cancelled).Count(e.Ctx)
		return n > 0
	}
	waitFor(t, 10*time.Second, "the worker to take the comparison", func() bool { return leased(false) })
	if code := call("POST", "/"+c.ID+"/stop", "", nil); code != 204 {
		t.Fatalf("stop: %d", code)
	}
	waitFor(t, 5*time.Second, "the worker's task to be cancelled", func() bool { return !leased(false) })
	call("GET", "/"+c.ID, "", &c)
	if c.Running || c.Results[0].State != comparing.Stopped {
		t.Fatalf("after stopping: %+v", c)
	}
	var list []comparing.Comparison
	if call("GET", "", "", &list); len(list) != 5 || list[0].ID != c.ID {
		t.Fatalf("list: %+v", list)
	}
	if code := call("DELETE", "/"+c.ID, "", nil); code != 204 || call("GET", "/"+c.ID, "", nil) != 404 {
		t.Fatalf("delete: %d", code)
	}
}
