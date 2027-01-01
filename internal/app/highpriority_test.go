package app_test

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/Asion001/mangarr/internal/api"
	"github.com/Asion001/mangarr/internal/comparing"
	"github.com/Asion001/mangarr/internal/dbtest"
	"github.com/Asion001/mangarr/internal/model"
	"github.com/Asion001/mangarr/internal/modules"
	"github.com/Asion001/mangarr/internal/modules/source"
	"github.com/Asion001/mangarr/internal/modules/upscale"
	"github.com/Asion001/mangarr/internal/series"
	"github.com/Asion001/mangarr/internal/settings"
	"github.com/Asion001/mangarr/internal/testutil/fakesource"
	"github.com/Asion001/mangarr/internal/testutil/fakeupscaler"
	"github.com/Asion001/mangarr/internal/upscaler"
	"github.com/Asion001/mangarr/internal/worker"
)

// fakeEngine upscales in this process, as the built-in upscaler would.
var fakeEngine atomic.Pointer[upscaler.Server]

type localUpscaler struct{}

func (localUpscaler) Test(context.Context) error { return nil }

func (localUpscaler) Info(context.Context) (*upscale.Info, error) {
	return &upscale.Info{Models: []upscale.Model{{Name: "waifu2x-cunet", Scales: []int{2}}}}, nil
}

func (localUpscaler) Upscale(ctx context.Context, images []upscale.Image, p upscale.Params) ([]upscale.Image, error) {
	in := make([]upscaler.Image, len(images))
	for i, img := range images {
		in[i] = upscaler.Image{Name: img.Name, Data: img.Data}
	}
	got, err := fakeEngine.Load().Process(ctx, upscaler.Params{Model: p.Model, Scale: p.Scale, Noise: p.Noise, Format: p.Format, Quality: p.Quality}, in)
	out := make([]upscale.Image, len(got))
	for i, img := range got {
		out[i] = upscale.Image{Name: img.Name, Data: img.Data}
	}
	return out, err
}

func init() {
	modules.Register(&modules.Implementation{Kind: modules.KindUpscale, Name: "test-local", DisplayName: "Test",
		Settings: func() any { return &struct{}{} },
		New:      func(modules.Deps, any) (modules.Instance, error) { return localUpscaler{}, nil }})
}

// highSetup is a server with two chapters of 80 small pages that are about
// to be upscaled, processed by a worker with room for one task or, without
// one, by the server itself.
type highSetup struct {
	*testEnv
	srv *httptest.Server
	key string
	ser int64
}

func newHighSetup(t *testing.T, onWorker bool) *highSetup {
	t.Helper()
	scenario := fmt.Sprintf("high-priority-%v", onWorker)
	sc := fakesource.NewScenario(scenario)
	sc.PageWidth = 200
	sc.Sources = []source.SourceInfo{{ID: "A", Name: "Source A", Lang: "en"}}
	sc.AddManga(&fakesource.Manga{SourceID: "A", URL: "/m", Title: "Small Pages", Status: source.StatusOngoing,
		Chapters: []fakesource.Chapter{
			{URL: "/c1", Name: "Chapter 1", Number: 1, Pages: 80, Uploaded: time.Now()},
			{URL: "/c2", Name: "Chapter 2", Number: 2, Pages: 80, Uploaded: time.Now()},
		}})
	h := &highSetup{testEnv: newTestApp(t, dbtest.DSNs(t)["sqlite"])}
	h.srv = httptest.NewServer(api.New(h.App))
	t.Cleanup(h.srv.Close)
	general, _ := h.App.Settings.General(h.Ctx)
	h.key = general.APIKey

	engine := upscaler.NewServer(upscaler.Config{TmpDir: t.TempDir(), Version: "test"}, fakeupscaler.Runner{},
		slog.New(slog.NewTextHandler(io.Discard, nil)))
	dl, _ := h.App.Settings.Downloads(h.Ctx)
	dl.MaxConcurrentProcessing = 1
	mod := h.addFakeModule(t, scenario)
	ser, err := h.App.Series.Add(h.Ctx, series.AddRequest{Title: "Small Pages", RootFolderID: h.RFID, Monitor: model.MonitorAll, SearchMissing: true,
		Sources: []series.SourceLink{{ModuleID: mod, SourceID: "A", URL: "/m", SourceName: "Source A", Lang: "en"}}})
	if err != nil {
		t.Fatal(err)
	}
	h.ser = ser.ID
	h.runCommand(t, "RefreshSeries", map[string]any{"seriesId": ser.ID})
	waitFor(t, 30*time.Second, "downloads", func() bool { return len(h.chapterFiles(t, ser.ID)) == 2 })

	if onWorker {
		roles := []string{model.RoleUpscale, model.RoleEncode}
		key, _, err := h.App.Auth.CreateWorker(h.Ctx, "gpu", roles, 0)
		if err != nil {
			t.Fatal(err)
		}
		wk, err := worker.New(worker.Config{ServerURL: h.srv.URL, Key: key, Roles: roles, Concurrent: 1,
			Version: "test", Upscaler: engine, Log: slog.New(slog.NewTextHandler(io.Discard, nil)), Status: worker.NewStatus()})
		if err != nil {
			t.Fatal(err)
		}
		ctx, stop := context.WithCancel(h.Ctx)
		done := make(chan struct{})
		go func() { defer close(done); _ = wk.Run(ctx) }()
		t.Cleanup(func() { stop(); <-done })
		up := &model.ProviderDefinition{Kind: "upscale", Implementation: "workers", Name: "Workers", Enabled: true,
			Settings: map[string]any{"timeoutMinutes": 2}}
		if err := h.App.Modules.Create(h.Ctx, up); err != nil {
			t.Fatal(err)
		}
		waitFor(t, 20*time.Second, "the worker to say hello", func() bool {
			var w model.Worker
			err := h.App.DB.NewSelect().Model(&w).Where("name = ?", "gpu").Scan(h.Ctx)
			return err == nil && w.LastSeenAt != nil && len(w.Info) > 0
		})
		dl.MaxLocalTasks = -1
	} else {
		fakeEngine.Store(engine)
		up := &model.ProviderDefinition{Kind: "upscale", Implementation: "test-local", Name: "Here", Enabled: true, Settings: map[string]any{}}
		if err := h.App.Modules.Create(h.Ctx, up); err != nil {
			t.Fatal(err)
		}
	}
	if err := h.App.Settings.Set(h.Ctx, settings.KeyDownloads, dl); err != nil {
		t.Fatal(err)
	}

	var prof model.Profile
	_ = h.App.DB.NewSelect().Model(&prof).Where("id = ?", ser.ProfileID).Scan(h.Ctx)
	prof.Config.Upscale = model.UpscaleConfig{Enabled: true, MinWidth: 300, Model: "waifu2x-cunet", Noise: 1, Format: "png", Quality: 90}
	if _, err := h.App.DB.NewUpdate().Model(&prof).WherePK().Exec(h.Ctx); err != nil {
		t.Fatal(err)
	}
	fakeupscaler.Delay.Store(int64(500 * time.Millisecond))
	t.Cleanup(func() { fakeupscaler.Delay.Store(0) })
	return h
}

func (h *highSetup) call(t *testing.T, method, path, body string, out any) int {
	t.Helper()
	req, _ := http.NewRequest(method, h.srv.URL+"/api/v1"+path, strings.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Api-Key", h.key)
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

func (h *highSetup) tasks(t *testing.T, kind string) []model.WorkerTask {
	t.Helper()
	var out []model.WorkerTask
	if err := h.App.DB.NewSelect().Model(&out).Where("kind = ?", kind).Order("id").Scan(h.Ctx); err != nil {
		t.Fatal(err)
	}
	return out
}

func (h *highSetup) job(t *testing.T, id int64) model.DownloadJob {
	t.Helper()
	var out model.DownloadJob
	if err := h.App.DB.NewSelect().Model(&out).Where("id = ?", id).Scan(h.Ctx); err != nil {
		t.Fatal(err)
	}
	return out
}

func (h *highSetup) compare(t *testing.T, chapterID int64, models string) comparing.Comparison {
	t.Helper()
	var c comparing.Comparison
	body := fmt.Sprintf(`{"chapterId":%d,"pages":[0,3],"models":[%s],"noise":1,"target":0}`, chapterID, models)
	if code := h.call(t, "POST", "/comparisons", body, &c); code != 200 || !c.Running || !c.Queued {
		t.Fatalf("starting a comparison: %d %+v", code, c)
	}
	return c
}

func (h *highSetup) comparison(t *testing.T, id string) (c comparing.Comparison) {
	t.Helper()
	h.call(t, "GET", "/comparisons/"+id, "", &c)
	return c
}

type queueRow struct {
	ID           int64 `json:"id"`
	HighPriority bool  `json:"highPriority"`
	Live         struct {
		Paused bool `json:"paused"`
	} `json:"live"`
}

func (h *highSetup) row(t *testing.T, id int64) queueRow {
	t.Helper()
	var out struct {
		Items []queueRow `json:"items"`
	}
	if code := h.call(t, "GET", "/queue?kind=reprocess&pageSize=50", "", &out); code != 200 {
		t.Fatalf("queue: %d", code)
	}
	for _, r := range out.Items {
		if r.ID == id {
			return r
		}
	}
	return queueRow{}
}

// reprocess queues both chapters and returns their jobs, the first one in
// the middle of its work.
func (h *highSetup) reprocess(t *testing.T) (first, second model.DownloadJob) {
	t.Helper()
	before := fakeupscaler.Pages.Load()
	h.runCommand(t, "UpscaleExisting", map[string]any{"seriesId": h.ser})
	waitFor(t, 20*time.Second, "a chapter to be in the middle of its work", func() bool {
		var jobs []model.DownloadJob
		if err := h.App.DB.NewSelect().Model(&jobs).Where("kind = ?", model.JobKindReprocess).Scan(h.Ctx); err != nil {
			t.Fatal(err)
		}
		for _, j := range jobs {
			if j.Status == model.JobProcessing {
				first = j
			} else {
				second = j
			}
		}
		return first.ID != 0 && second.ID != 0 && fakeupscaler.Pages.Load() > before
	})
	return first, second
}

func (h *highSetup) upscaled(t *testing.T, j model.DownloadJob) bool {
	t.Helper()
	for _, f := range h.chapterFiles(t, h.ser) {
		if f.ChapterID == j.ChapterID {
			return f.Upscaled
		}
	}
	return false
}

// TestHighPriorityPausesTheRest: a machine that is full and works on a
// chapter pauses it for another one given high priority in the queue, and
// for a comparison of models, then finishes it with the pages it had: one
// try, and no page upscaled twice.
func TestHighPriorityPausesTheRest(t *testing.T) {
	for _, onWorker := range []bool{true, false} {
		t.Run(map[bool]string{true: "on a worker", false: "on the server"}[onWorker], func(t *testing.T) {
			h := newHighSetup(t, onWorker)
			pages := fakeupscaler.Pages.Load()
			first, second := h.reprocess(t)
			if code := h.call(t, "POST", "/queue/bulk", fmt.Sprintf(`{"action":"high","ids":[%d]}`, second.ID), nil); code != 200 {
				t.Fatalf("high priority: %d", code)
			}
			if !h.row(t, second.ID).HighPriority || h.row(t, first.ID).HighPriority {
				t.Fatal("the queue doesn't show which entry goes first")
			}
			waitFor(t, 15*time.Second, "the first chapter to show as paused", func() bool { return h.row(t, first.ID).Live.Paused })
			compared := 0
			var c comparing.Comparison
			if onWorker { // the built-in upscaler is the only one compared on the server
				compared, c = 2, h.compare(t, first.ChapterID, `"waifu2x-cunet"`)
			}
			waitFor(t, 30*time.Second, "the second chapter", func() bool { return h.upscaled(t, second) })
			if onWorker {
				waitFor(t, 20*time.Second, "the comparison", func() bool { c = h.comparison(t, c.ID); return !c.Running })
				if r := c.Results[0]; r.State != comparing.Done || r.Busy {
					t.Fatalf("the comparison: %+v", r)
				}
			}
			if h.upscaled(t, first) {
				t.Fatal("the first chapter didn't pause for the others")
			}
			waitFor(t, 30*time.Second, "the first chapter", func() bool { return h.upscaled(t, first) })
			if n := fakeupscaler.Pages.Load() - pages; n != int64(160+compared) {
				t.Fatalf("%d pages were upscaled, want 2 x 80 and %d compared", n, compared)
			}
			for _, task := range h.tasks(t, model.TaskEncode) {
				if task.Attempt > 1 || task.State != model.TaskDone {
					t.Fatalf("a chapter was started again: %+v", task)
				}
			}
			for _, j := range []model.DownloadJob{first, second} {
				waitFor(t, 5*time.Second, "its job to end", func() bool { return h.job(t, j.ID).Status == model.JobCompleted })
				if j := h.job(t, j.ID); j.Attempt != 0 || j.Error != "" {
					t.Fatalf("job after it: %+v", j)
				}
			}
		})
	}
}

// TestComparisonInTheQueue: a comparison is an entry of the processing
// queue: it can be paused and resumed there, ends when it is removed, and
// leaves the queue when it is stopped or deleted. None of it leaves the
// chapter that paused for it standing.
func TestComparisonInTheQueue(t *testing.T) {
	h := newHighSetup(t, true)
	fakeupscaler.Delay.Store(int64(time.Second))
	first, _ := h.reprocess(t)
	entry := func(c comparing.Comparison) int64 {
		id, err := h.App.DLQueue.ComparisonJob(h.Ctx, c.ID)
		if err != nil {
			t.Fatal(err)
		}
		return id
	}
	bulk := func(action string, id int64) {
		t.Helper()
		if code := h.call(t, "POST", "/queue/bulk", fmt.Sprintf(`{"action":%q,"ids":[%d]}`, action, id), nil); code != 200 {
			t.Fatalf("%s: %d", action, code)
		}
	}
	running := func(c comparing.Comparison) {
		t.Helper()
		waitFor(t, 15*time.Second, "the comparison to run", func() bool {
			for _, task := range h.tasks(t, model.TaskUpscale) {
				if task.JobID == entry(c) && task.State == model.TaskLeased {
					return true
				}
			}
			return false
		})
	}
	goesOn := func(after string) {
		t.Helper()
		waitFor(t, 15*time.Second, "the chapter to go on "+after, func() bool { return !h.row(t, first.ID).Live.Paused })
	}

	c := h.compare(t, first.ChapterID, `"waifu2x-cunet"`)
	running(c)
	if !h.row(t, entry(c)).HighPriority {
		t.Fatal("a comparison should have high priority")
	}
	bulk("pause", entry(c))
	waitFor(t, 5*time.Second, "the comparison to wait", func() bool { return h.comparison(t, c.ID).Results[0].State == comparing.Waiting })
	goesOn("when the comparison is paused")
	bulk("resume", entry(c))
	running(c)
	bulk("remove", entry(c))
	waitFor(t, 5*time.Second, "the removed comparison to end", func() bool { return !h.comparison(t, c.ID).Running })
	if r := h.comparison(t, c.ID).Results[0]; r.State != comparing.Stopped {
		t.Fatalf("after removing its entry: %+v", r)
	}

	c = h.compare(t, first.ChapterID, `"waifu2x-cunet"`)
	running(c)
	if code := h.call(t, "POST", "/comparisons/"+c.ID+"/stop", "", nil); code != 204 || entry(c) != 0 {
		t.Fatalf("stop: %d, entry %d", code, entry(c))
	}
	c = h.compare(t, first.ChapterID, `"waifu2x-cunet"`)
	if code := h.call(t, "DELETE", "/comparisons/"+c.ID, "", nil); code != 204 || entry(c) != 0 {
		t.Fatalf("delete: %d, entry %d", code, entry(c))
	}
	goesOn("when the comparisons are gone")
	fakeupscaler.Delay.Store(0)
	waitFor(t, 30*time.Second, "the chapter", func() bool { return h.upscaled(t, first) })
	if j := h.job(t, first.ID); j.Attempt != 0 || j.Error != "" {
		t.Fatalf("job after it: %+v", j)
	}
}
