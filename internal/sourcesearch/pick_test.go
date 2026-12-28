package sourcesearch

import (
	"context"
	"testing"
	"testing/synctest"
	"time"

	"github.com/Asion001/mangarr/internal/catalogs"
)

// The first match that is surely the title wins, unless a better placed
// source answers soon after; a match that is only similar waits for the
// others, and sources that never answer don't hold up the result.
func TestPickMatch(t *testing.T) {
	type answer struct {
		rank   int
		after  time.Duration
		score  float64 // 0: doesn't have it
		failed bool
	}
	for _, c := range []struct {
		name       string
		chosen     int
		rest       int
		answers    []answer
		want       int // rank, -1 for none
		took       time.Duration
		unanswered int
	}{
		{"the best placed source", 3, 0, []answer{{rank: 0, after: time.Second, score: 1}}, 0, time.Second, 0},
		{"another source while the best one hangs", 3, 0, []answer{{rank: 1, after: time.Second, score: 1}}, 1, 2 * time.Second, 0},
		{"another language waits longer", 3, 0, []answer{{rank: 2, after: time.Second, score: 1}, {rank: 0, after: 3 * time.Second, score: 1}}, 0, 3 * time.Second, 0},
		{"a similar title doesn't beat the same one", 3, 0, []answer{{rank: 0, after: time.Second, score: 0.9}, {rank: 2, after: 2 * time.Second, score: 1}, {rank: 1, after: 3 * time.Second}}, 2, 3 * time.Second, 0},
		{"a similar title when nothing better came", 2, 1, []answer{{rank: 0, after: time.Second, score: 0.9}, {rank: 1, after: 2 * time.Second}}, 0, 2 * time.Second, 0},
		{"only another catalog has it", 1, 2, []answer{{rank: 0, after: time.Second}, {rank: 2, after: 2 * time.Second, score: 1}}, 2, 5 * time.Second, 0},
		{"nobody has it", 1, 1, []answer{{rank: 0, after: time.Second}, {rank: 1, after: 2 * time.Second, failed: true}}, -1, 2 * time.Second, 1},
		{"nobody has it and one hangs", 1, 1, []answer{{rank: 0, after: time.Second}}, -1, findBudget, 1},
	} {
		t.Run(c.name, func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				ctx, cancel := context.WithTimeout(t.Context(), findBudget)
				defer cancel()
				var all []findTarget
				for i := range c.chosen + c.rest {
					// the last chosen source is in the second language
					all = append(all, findTarget{Catalog: catalogs.Catalog{}, rank: i, preferred: i < max(c.chosen-1, 1)})
				}
				answers := make(chan findAnswer, len(all))
				for _, a := range c.answers {
					time.AfterFunc(a.after, func() {
						out := findAnswer{target: all[a.rank], failed: a.failed}
						if a.score > 0 {
							out.match = &QuickCandidate{ModuleID: int64(a.rank), Score: a.score}
						}
						answers <- out
					})
				}
				start := time.Now()
				res := pickMatch(ctx, all[:c.chosen], all[c.chosen:], answers, func() {})
				got := -1
				if res.Match != nil {
					got = int(res.Match.ModuleID)
				}
				if took := time.Since(start); got != c.want || took != c.took || len(res.Unanswered) != c.unanswered {
					t.Errorf("rank %d after %s, %d unanswered; want %d after %s, %d", got, took, len(res.Unanswered), c.want, c.took, c.unanswered)
				}
				time.Sleep(time.Minute) // let the late answers in
			})
		})
	}
}
