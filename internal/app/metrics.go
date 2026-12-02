package app

import (
	"context"
	"path/filepath"
	"time"

	"github.com/uptrace/bun"

	"github.com/Asion001/mangarr/internal/config"
	"github.com/Asion001/mangarr/internal/metrics"
	"github.com/Asion001/mangarr/internal/model"
)

// metricsEvery is how often the gauges on the performance page refresh.
const metricsEvery = 30 * time.Second

// metricsSaveEvery is how often the performance numbers are written to the
// logs folder (and once more on a clean stop), so a restart loses at most
// this much.
const metricsSaveEvery = 5 * time.Minute

// metricsFile is where the performance numbers are kept between runs: the
// logs folder, or the data folder when log files are off.
func metricsFile(cfg *config.Config) string {
	switch {
	case cfg.LogDir != "":
		return filepath.Join(cfg.LogDir, metrics.FileName)
	case cfg.DataDir != "":
		return filepath.Join(cfg.DataDir, metrics.FileName)
	}
	return ""
}

func (a *App) saveMetrics() {
	if p := metricsFile(a.Cfg); p != "" {
		if err := a.Metrics.Save(p); err != nil {
			a.Log.Warn("can't save the performance numbers", "file", p, "err", err)
		}
	}
}

// sampleMetrics refreshes the gauges (memory, database pool, download
// queue), saves the numbers now and then and logs an hourly summary,
// until ctx ends.
func (a *App) sampleMetrics(ctx context.Context) {
	a.sampleGauges(ctx)
	t := time.NewTicker(metricsEvery)
	defer t.Stop()
	lastSave, lastHour := time.Now(), time.Now().Truncate(time.Hour)
	for {
		select {
		case <-ctx.Done():
			return
		case now := <-t.C:
			a.sampleGauges(ctx)
			if now.Sub(lastSave) >= metricsSaveEvery {
				a.saveMetrics()
				lastSave = now
			}
			if h := now.Truncate(time.Hour); h.After(lastHour) {
				a.logHour(lastHour)
				lastHour = h
			}
		}
	}
}

// logHour writes one line about the hour that began at start, so the log
// files keep a record of how the server did.
func (a *App) logHour(start time.Time) {
	s, ok := a.Metrics.Hour(start)
	if !ok {
		return
	}
	g := a.Metrics.Gauges()
	r := func(d time.Duration) time.Duration { return d.Round(time.Millisecond) }
	args := []any{"from", start.UTC().Format(time.RFC3339), "requests", s.Requests, "errors", s.Errors,
		"p50", r(s.P50), "p95", r(s.P95), "queries", s.Queries, "slowQueries", s.SlowQueries,
		"heapMB", g.HeapBytes >> 20, "goroutines", g.Goroutines}
	if s.Busiest != "" {
		args = append(args, "busiest", s.Busiest, "busiestCalls", s.BusiestCalls, "busiestP95", r(s.BusiestP95))
	}
	a.Log.Info("performance", args...)
}

func (a *App) sampleGauges(ctx context.Context) {
	g := metrics.Gauges{At: time.Now().UTC()}
	metrics.RuntimeGauges(&g)
	st := a.DB.Stats()
	g.DBOpen, g.DBInUse, g.DBMaxOpen, g.DBWaitCount = st.OpenConnections, st.InUse, st.MaxOpenConnections, st.WaitCount
	g.DBWaitMs = float64(st.WaitDuration.Microseconds()) / 1000
	var rows []struct {
		Status string `bun:"status"`
		N      int    `bun:"n"`
	}
	if err := a.DB.NewSelect().Model((*model.DownloadJob)(nil)).Column("status").ColumnExpr("count(*) AS n").
		Where("status NOT IN (?)", bun.List([]string{model.JobCompleted, model.JobFailed})).Group("status").Scan(ctx, &rows); err == nil {
		for _, r := range rows {
			switch r.Status {
			case model.JobQueued, model.JobPaused:
				g.QueueWaiting += r.N
			default:
				g.QueueRunning += r.N
			}
		}
	}
	a.Metrics.SetGauges(g)
}
