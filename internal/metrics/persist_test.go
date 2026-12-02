package metrics

import (
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestSaveLoad(t *testing.T) {
	path := filepath.Join(t.TempDir(), "logs", FileName)
	now := time.Date(2026, 12, 2, 12, 0, 30, 0, time.UTC)

	old := New()
	old.now = func() time.Time { return now.Add(-3 * time.Hour) }
	old.from = now.Add(-5 * time.Hour)
	old.Request("GET /api/v1/reading/shelf", 200, 1200*time.Millisecond, 500, []Phase{{"db", 300 * time.Millisecond}})
	old.now = func() time.Time { return now.Add(-30 * time.Minute) }
	old.Request("GET /api/v1/series", 200, 40*time.Millisecond, 1000, nil)
	old.Query(300 * time.Millisecond)
	old.now = func() time.Time { return now.Add(-9 * 24 * time.Hour) } // too old for either ring
	old.Request("GET /api/v1/ancient", 200, time.Millisecond, 0, nil)
	if err := old.Save(path); err != nil {
		t.Fatal(err)
	}

	c := New()
	c.now = func() time.Time { return now }
	c.Request("GET /api/v1/series", 200, 20*time.Millisecond, 1000, nil) // this run's own minute
	if err := c.Load(path); err != nil {
		t.Fatal(err)
	}
	if !c.from.Equal(now.Add(-5 * time.Hour)) {
		t.Errorf("from = %v, want the saved run's start", c.from)
	}
	day := c.Report("24h")
	if day.Summary.Requests != 3 {
		t.Errorf("24h requests = %d, want 3 (two kept, one new)", day.Summary.Requests)
	}
	if day.Queries.Count != 1 || day.Queries.Slow != 1 {
		t.Errorf("queries = %+v, want one slow query kept", day.Queries)
	}
	var shelf bool
	for _, e := range day.Endpoints {
		shelf = shelf || e.Route == "GET /api/v1/reading/shelf"
		if e.Route == "GET /api/v1/ancient" {
			t.Error("a bucket older than the rings came back")
		}
	}
	if !shelf || len(day.Phases) != 1 || day.Phases[0].Name != "db" {
		t.Errorf("routes or phases lost: %+v %+v", day.Endpoints, day.Phases)
	}
	if week := c.Report("7d"); week.Summary.Requests != 3 {
		t.Errorf("7d requests = %d, want 3", week.Summary.Requests)
	}
}

func TestLoadMissingOrBroken(t *testing.T) {
	dir := t.TempDir()
	c := New()
	if err := c.Load(filepath.Join(dir, "none.json.gz")); err != nil {
		t.Errorf("a missing file is a first start, got %v", err)
	}
	bad := filepath.Join(dir, "bad.json.gz")
	if err := os.WriteFile(bad, []byte("not gzip"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := c.Load(bad); err == nil {
		t.Error("want an error for a broken file")
	}
	if c.Report("1h").Summary.Requests != 0 {
		t.Error("a broken file left numbers behind")
	}
}

func TestHour(t *testing.T) {
	c := New()
	now := time.Date(2026, 12, 2, 12, 10, 0, 0, time.UTC)
	c.now = func() time.Time { return now }
	for i := 0; i < 5; i++ {
		c.Request("GET /api/v1/series", 200, 10*time.Millisecond, 0, nil)
	}
	c.Request("GET /api/v1/reading/shelf", 500, 2*time.Second, 0, nil)
	s, ok := c.Hour(now.Truncate(time.Hour))
	if !ok || s.Requests != 6 || s.Errors != 1 {
		t.Fatalf("hour = %+v %v", s, ok)
	}
	if s.Busiest != "GET /api/v1/reading/shelf" || s.BusiestCalls != 1 {
		t.Errorf("busiest = %q (%d calls), want the shelf", s.Busiest, s.BusiestCalls)
	}
	if _, ok := c.Hour(now.Add(-time.Hour).Truncate(time.Hour)); ok {
		t.Error("an empty hour has nothing to log")
	}
}
