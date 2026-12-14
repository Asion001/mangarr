package app_test

import (
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/Asion001/mangarr/internal/api"
	"github.com/Asion001/mangarr/internal/config"
	"github.com/Asion001/mangarr/internal/dbtest"
	"github.com/Asion001/mangarr/internal/model"
	"github.com/Asion001/mangarr/internal/modules/source"
	"github.com/Asion001/mangarr/internal/processing"
	"github.com/Asion001/mangarr/internal/series"
	"github.com/Asion001/mangarr/internal/testutil/fakesource"
)

// TestProcessingWaitsForAWorker: with processing on workers and none with
// the encode role online, processing jobs wait in the queue without an
// error of their own (#89), the queue says why once, and jobs that failed
// for that reason before lose the error and their retry delay.
func TestProcessingWaitsForAWorker(t *testing.T) {
	for dialect, dsn := range dbtest.DSNs(t) {
		t.Run(dialect, func(t *testing.T) {
			name := "processing-wait-" + dialect
			sc := fakesource.NewScenario(name)
			sc.Sources = []source.SourceInfo{{ID: "ash", Name: "Ash Source", Lang: "en"}}
			sc.AddManga(&fakesource.Manga{SourceID: "ash", URL: "/ash", Title: "Ash Lanterns", Status: source.StatusOngoing, Chapters: []fakesource.Chapter{
				{URL: "/c1", Name: "Chapter", Number: 1, Uploaded: time.Now()},
				{URL: "/c2", Name: "Chapter", Number: 2, Uploaded: time.Now()},
			}})
			e := newTestApp(t, dsn, func(c *config.Config) { c.Processing = config.ProcessingWorkers })
			mod := e.addFakeModule(t, name)
			ser, err := e.App.Series.Add(e.Ctx, series.AddRequest{Title: "Ash Lanterns", RootFolderID: e.RFID, Monitor: model.MonitorNone,
				Sources: []series.SourceLink{{ModuleID: mod, SourceID: "ash", URL: "/ash", SourceName: "Ash Source", Lang: "en"}}})
			if err != nil {
				t.Fatal(err)
			}
			e.runCommand(t, "RefreshSeries", map[string]any{"seriesId": ser.ID})
			var chs []model.Chapter
			if err := e.App.DB.NewSelect().Model(&chs).Where("series_id = ?", ser.ID).Order("number_sort").Scan(e.Ctx); err != nil || len(chs) != 2 {
				t.Fatalf("chapters: %d %v", len(chs), err)
			}
			var ids []int64
			for _, ch := range chs {
				job, created, err := e.App.DLQueue.Enqueue(e.Ctx, ser.ID, ch.ID, nil, model.JobKindReprocess, true)
				if err != nil || !created {
					t.Fatalf("enqueue reprocess: %v %v", created, err)
				}
				ids = append(ids, job.ID)
			}
			// the first failed with that reason before this version, and
			// waits out its retry delay
			later := time.Now().UTC().Add(time.Hour)
			if _, err := e.App.DB.NewUpdate().Model((*model.DownloadJob)(nil)).Set("error = ?", processing.ErrNoEncodeWorker.Error()).
				Set("not_before = ?", later).Where("id = ?", ids[0]).Exec(e.Ctx); err != nil {
				t.Fatal(err)
			}
			e.App.DLQueue.Wake()
			waitFor(t, 10*time.Second, "the stale error to go", func() bool { return e.jobs(t)[ids[0]].Error == "" })
			time.Sleep(300 * time.Millisecond)
			for _, id := range ids {
				j := e.jobs(t)[id]
				if j.Status != model.JobQueued || j.Error != "" || j.Attempt != 0 || j.NotBefore.After(time.Now().Add(time.Minute)) {
					t.Fatalf("job %d: %s %q attempt %d not before %v", id, j.Status, j.Error, j.Attempt, j.NotBefore)
				}
			}

			srv := httptest.NewServer(api.New(e.App))
			defer srv.Close()
			g, _ := e.App.Settings.General(e.Ctx)
			req, _ := http.NewRequest("GET", srv.URL+"/api/v1/queue?kind=reprocess", nil)
			req.Header.Set("X-Api-Key", g.APIKey)
			resp, err := http.DefaultClient.Do(req)
			if err != nil {
				t.Fatal(err)
			}
			defer resp.Body.Close()
			body, _ := io.ReadAll(resp.Body)
			if !strings.Contains(string(body), `"processingWait":"worker"`) {
				t.Fatalf("queue state: %d %s", resp.StatusCode, string(body))
			}
		})
	}
}
