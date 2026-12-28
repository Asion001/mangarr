package model

import "testing"

func TestScore(t *testing.T) {
	md := SeriesMetadata{Ratings: map[string]Rating{
		"anilist":      {Score: 84, Max: 100, Votes: 900},
		"mangaupdates": {Score: 8.6, Max: 10},
		"kitsu":        {Score: 40, Max: 100, Votes: 3}, // too few people
	}}
	if got, ok := md.Score(nil); !ok || got < 8.49 || got > 8.51 {
		t.Errorf("average %v %v", got, ok)
	}
	if got, ok := md.Score([]string{"mangadex", "kitsu", "anilist"}); !ok || got != 4 {
		t.Errorf("first by order %v %v", got, ok)
	}
	if _, ok := md.Score([]string{"mangadex"}); ok {
		t.Error("score from a provider with none")
	}
	if _, ok := (SeriesMetadata{}).Score(nil); ok {
		t.Error("score without ratings")
	}
}

func TestRankScore(t *testing.T) {
	// two providers with very different crowds: hundreds and tens of thousands
	var library []SeriesMetadata
	for i := range 20 {
		library = append(library, SeriesMetadata{Ratings: map[string]Rating{
			"small": {Score: 7, Max: 10, Votes: 50 + 20*i},
			"big":   {Score: 80, Max: 100, Votes: 1000 + 2000*i},
			"mute":  {Score: 7, Max: 10},
		}})
	}
	w := NewVoteWeights(library)
	rank := func(provider string, r Rating) float64 {
		t.Helper()
		got, ok := SeriesMetadata{Ratings: map[string]Rating{provider: r}}.RankScore([]string{provider}, w)
		if !ok {
			t.Fatalf("no score for %s %+v", provider, r)
		}
		return got
	}
	for _, tc := range []struct {
		provider string
		r        Rating
		min, max float64
	}{
		{"small", Rating{Score: 9, Max: 10, Votes: 10}, 7.1, 7.6},  // few: well below, above average
		{"small", Rating{Score: 9, Max: 10, Votes: 3000}, 8.9, 9},  // many: as good as unchanged
		{"big", Rating{Score: 95, Max: 100, Votes: 300}, 8.1, 8.6}, // many elsewhere, few here
		{"big", Rating{Score: 95, Max: 100, Votes: 90000}, 9.4, 9.5},
		{"small", Rating{Score: 5, Max: 10, Votes: 3}, 5, 5}, // never raised
		{"mute", Rating{Score: 9, Max: 10}, 9, 9},            // no vote counts
		{"small", Rating{Score: 9, Max: 10}, 9, 9},           // no count for this one
		{"unknown", Rating{Score: 9, Max: 10, Votes: 2}, 9, 9},
	} {
		if got := rank(tc.provider, tc.r); got < tc.min || got > tc.max {
			t.Errorf("%s %+v ranks as %v, want %v to %v", tc.provider, tc.r, got, tc.min, tc.max)
		}
	}
	// the average weighs each provider's rating, and skips the same ones as Score
	md := SeriesMetadata{Ratings: map[string]Rating{
		"small": {Score: 9, Max: 10, Votes: 30}, "big": {Score: 95, Max: 100, Votes: 5}}}
	if got, ok := md.RankScore(nil, w); !ok || got != w.Weigh("small", md.Ratings["small"]) {
		t.Errorf("average ranks as %v %v", got, ok)
	}
	if got, _ := md.Score(nil); got != 9 {
		t.Errorf("the shown score changed: %v", got)
	}
}
