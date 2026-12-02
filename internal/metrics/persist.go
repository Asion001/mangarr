package metrics

import (
	"compress/gzip"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"time"
)

// FileName is the file in the logs folder that keeps the performance
// numbers across restarts.
const FileName = "performance.json.gz"

// snapshotVersion changes when the saved layout does; an older file is
// then ignored rather than misread.
const snapshotVersion = 1

type snapshot struct {
	Version int       `json:"v"`
	Saved   time.Time `json:"saved"`
	// From is when the oldest saved numbers began.
	From    time.Time     `json:"from"`
	Minutes []savedBucket `json:"minutes"`
	Hours   []savedBucket `json:"hours"`
}

type savedBucket struct {
	At      int64                    `json:"at"`
	Total   Stat                     `json:"total"`
	Routes  map[string]*Stat         `json:"routes,omitempty"`
	Phases  map[string]time.Duration `json:"phases,omitempty"`
	Queries Stat                     `json:"queries"`
	SlowQ   int64                    `json:"slowQ,omitempty"`
}

func saveRing(r *ring) []savedBucket {
	out := []savedBucket{}
	for _, b := range r.buckets {
		if b.at == 0 || (b.total.Count == 0 && b.queries.Count == 0) {
			continue
		}
		sb := savedBucket{At: b.at, Total: b.total, Queries: b.queries, SlowQ: b.slowQ,
			Routes: make(map[string]*Stat, len(b.routes)), Phases: make(map[string]time.Duration, len(b.phases))}
		for k, v := range b.routes {
			st := *v
			sb.Routes[k] = &st
		}
		for k, v := range b.phases {
			sb.Phases[k] = v
		}
		out = append(out, sb)
	}
	return out
}

// loadRing puts saved buckets back where they belong, unless the ring
// already holds something newer there.
func loadRing(r *ring, saved []savedBucket, now time.Time) {
	oldest := now.Unix()/r.step*r.step - int64(len(r.buckets)-1)*r.step
	for _, sb := range saved {
		if sb.At < oldest || sb.At%r.step != 0 {
			continue // fell out of the ring while the server was down
		}
		b := &r.buckets[(sb.At/r.step)%int64(len(r.buckets))]
		if b.at > sb.At {
			continue
		}
		if b.at != sb.At {
			b.reset(sb.At)
		}
		b.total.merge(&sb.Total)
		b.queries.merge(&sb.Queries)
		b.slowQ += sb.SlowQ
		for k, v := range sb.Routes {
			if v == nil {
				continue
			}
			if b.routes[k] == nil {
				b.routes[k] = &Stat{}
			}
			b.routes[k].merge(v)
		}
		for k, v := range sb.Phases {
			b.phases[k] += v
		}
	}
}

// Save writes the per-minute and per-hour numbers to path (gzipped JSON),
// replacing the file only once the new one is complete.
func (c *Collector) Save(path string) error {
	if c == nil {
		return nil
	}
	c.mu.Lock()
	snap := snapshot{Version: snapshotVersion, Saved: c.now().UTC(), From: c.from.UTC(),
		Minutes: saveRing(c.minutes), Hours: saveRing(c.hours)}
	c.mu.Unlock()

	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return err
	}
	tmp, err := os.CreateTemp(filepath.Dir(path), ".performance-*")
	if err != nil {
		return err
	}
	defer os.Remove(tmp.Name()) // a no-op once renamed
	zw := gzip.NewWriter(tmp)
	err = json.NewEncoder(zw).Encode(snap)
	if cerr := zw.Close(); err == nil {
		err = cerr
	}
	if cerr := tmp.Close(); err == nil {
		err = cerr
	}
	if err != nil {
		return err
	}
	return os.Rename(tmp.Name(), path)
}

// Load reads what Save wrote, so the performance page goes on where the
// last run stopped. A missing file is not an error.
func (c *Collector) Load(path string) error {
	if c == nil {
		return nil
	}
	f, err := os.Open(path)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	defer f.Close()
	zr, err := gzip.NewReader(f)
	if err != nil {
		return fmt.Errorf("%s: %w", path, err)
	}
	var snap snapshot
	if err := json.NewDecoder(io.LimitReader(zr, 256<<20)).Decode(&snap); err != nil {
		return fmt.Errorf("%s: %w", path, err)
	}
	if snap.Version != snapshotVersion {
		return nil
	}
	now := c.now()
	c.mu.Lock()
	defer c.mu.Unlock()
	loadRing(c.minutes, snap.Minutes, now)
	loadRing(c.hours, snap.Hours, now)
	if from := snap.From; !from.IsZero() && from.Before(c.from) {
		c.from = maxTime(from, now.Add(-7*24*time.Hour)) // the hours ring reaches no further
	}
	return nil
}

func maxTime(a, b time.Time) time.Time {
	if a.After(b) {
		return a
	}
	return b
}

// HourSummary is one hour of requests, as the log records it.
type HourSummary struct {
	Requests, Errors     int64
	P50, P95             time.Duration
	Queries, SlowQueries int64
	// Busiest is the route that took the most time in all.
	Busiest      string
	BusiestCalls int64
	BusiestP95   time.Duration
}

// Hour sums up the hour that began at start; false when nothing was
// counted then (or it has left the ring).
func (c *Collector) Hour(start time.Time) (HourSummary, bool) {
	if c == nil {
		return HourSummary{}, false
	}
	at := start.Unix() / c.hours.step * c.hours.step
	c.mu.Lock()
	defer c.mu.Unlock()
	b := c.hours.buckets[(at/c.hours.step)%int64(len(c.hours.buckets))]
	if b.at != at || (b.total.Count == 0 && b.queries.Count == 0) {
		return HourSummary{}, false
	}
	s := HourSummary{Requests: b.total.Count, Errors: b.total.Errors, P50: b.total.Quantile(0.5), P95: b.total.Quantile(0.95),
		Queries: b.queries.Count, SlowQueries: b.slowQ}
	var most time.Duration
	for route, st := range b.routes {
		if st.Sum > most || (st.Sum == most && route < s.Busiest) {
			most, s.Busiest, s.BusiestCalls, s.BusiestP95 = st.Sum, route, st.Count, st.Quantile(0.95)
		}
	}
	return s, true
}
