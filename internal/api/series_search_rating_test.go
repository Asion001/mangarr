package api_test

import (
	"encoding/json"
	"fmt"
	"net/http"
	"slices"
	"testing"
	"time"

	"github.com/Asion001/mangarr/internal/model"
)

// A high score from a handful of voters sorts a bit lower, and is still
// shown as it is.
func TestSeriesSearchRatingCountsVotes(t *testing.T) {
	srv, app := newServer(t, true)
	ctx := t.Context()
	now := time.Now().UTC()
	root := &model.RootFolder{Path: t.TempDir(), Languages: []string{"en"}, CreatedAt: now}
	if _, err := app.DB.NewInsert().Model(root).Exec(ctx); err != nil {
		t.Fatal(err)
	}
	var profile model.Profile
	if err := app.DB.NewSelect().Model(&profile).Order("id").Limit(1).Scan(ctx); err != nil {
		t.Fatal(err)
	}
	add := func(title string, score float64, votes int) {
		series := &model.Series{Title: title, SortTitle: title, Status: model.StatusOngoing, Monitored: true, MonitorNew: model.MonitorAll,
			RootFolderID: root.ID, Path: title, ProfileID: profile.ID, Language: "en", SourcePriorityMode: "inherit", ReadingDirection: "rtl",
			Tags: []int64{}, AddedAt: now, UpdatedAt: now}
		if score > 0 {
			series.Metadata.Ratings = map[string]model.Rating{"anilist": {Score: score, Max: 100, Votes: votes}}
		}
		if _, err := app.DB.NewInsert().Model(series).Exec(ctx); err != nil {
			t.Fatal(err)
		}
	}
	add("Few", 90, 25)
	add("Many", 88, 20000)
	add("Unrated", 0, 0)
	for i := range 10 {
		add(fmt.Sprintf("Usual %d", i), 60, 1000)
	}

	response, err := http.Get(srv.URL + "/api/v1/series/search?sort=rating&pageSize=50")
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()
	var body struct {
		Items []struct {
			Title string   `json:"title"`
			Score *float64 `json:"score"`
		} `json:"items"`
	}
	if err := json.NewDecoder(response.Body).Decode(&body); err != nil {
		t.Fatal(err)
	}
	var titles []string
	for _, item := range body.Items {
		titles = append(titles, item.Title)
	}
	if len(titles) != 13 || !slices.Equal(titles[:2], []string{"Many", "Few"}) || titles[12] != "Unrated" {
		t.Fatalf("order %v", titles)
	}
	if s := body.Items[1].Score; s == nil || *s != 9 {
		t.Errorf("the shown score changed: %v", s)
	}
}

// People pick whose score they see and sort by, and hide titles few voted on.
func TestSeriesSearchScoreFromAndMinVotes(t *testing.T) {
	srv, app := newServer(t, true)
	ctx := t.Context()
	now := time.Now().UTC()
	root := &model.RootFolder{Path: t.TempDir(), Languages: []string{"en"}, CreatedAt: now}
	if _, err := app.DB.NewInsert().Model(root).Exec(ctx); err != nil {
		t.Fatal(err)
	}
	var profile model.Profile
	if err := app.DB.NewSelect().Model(&profile).Order("id").Limit(1).Scan(ctx); err != nil {
		t.Fatal(err)
	}
	type ratings = map[string]model.Rating
	for title, r := range map[string]ratings{
		"Both":     {"anilist": {Score: 80, Max: 100, Votes: 5000}, "kitsu": {Score: 60, Max: 100, Votes: 50}},
		"Kitsu":    {"kitsu": {Score: 90, Max: 100, Votes: 400}},
		"Unknown":  {"mangadex": {Score: 9.5, Max: 10}},
		"Unrated":  nil,
		"Few here": {"anilist": {Score: 99, Max: 100, Votes: 30}},
	} {
		series := &model.Series{Title: title, SortTitle: title, Status: model.StatusOngoing, Monitored: true, MonitorNew: model.MonitorAll,
			RootFolderID: root.ID, Path: title, ProfileID: profile.ID, Language: "en", SourcePriorityMode: "inherit", ReadingDirection: "rtl",
			Tags: []int64{}, AddedAt: now, UpdatedAt: now, Metadata: model.SeriesMetadata{Ratings: r}}
		if _, err := app.DB.NewInsert().Model(series).Exec(ctx); err != nil {
			t.Fatal(err)
		}
	}
	for _, c := range []struct {
		query, from string
		want        []string
		hidden      int
	}{
		{"", "average", []string{"Unknown 9.5", "Few here 9.9", "Kitsu 9", "Both 7", "Unrated -"}, 0},
		{"&scoreFrom=kitsu", "kitsu", []string{"Kitsu 9", "Both 6", "Few here -", "Unknown -", "Unrated -"}, 0},
		{"&scoreFrom=kitsu&order=asc", "kitsu", []string{"Both 6", "Kitsu 9", "Few here -", "Unknown -", "Unrated -"}, 0},
		{"&scoreFrom=kitsu&minVotes=100", "kitsu", []string{"Kitsu 9"}, 4},
		// only the providers with enough votes make the average
		{"&minVotes=100", "average", []string{"Kitsu 9", "Both 8"}, 3},
		{"&scoreFrom=average&minVotes=1000", "average", []string{"Both 8"}, 4},
	} {
		response, err := http.Get(srv.URL + "/api/v1/series/search?sort=rating&pageSize=50" + c.query)
		if err != nil {
			t.Fatal(err)
		}
		var body struct {
			Items []struct {
				Title string   `json:"title"`
				Score *float64 `json:"score"`
			} `json:"items"`
			Total          int      `json:"total"`
			ScoreFrom      string   `json:"scoreFrom"`
			ScoreProviders []string `json:"scoreProviders"`
			HiddenByVotes  int      `json:"hiddenByVotes"`
		}
		err = json.NewDecoder(response.Body).Decode(&body)
		response.Body.Close()
		if err != nil {
			t.Fatal(err)
		}
		var got []string
		for _, item := range body.Items {
			if item.Score == nil {
				got = append(got, item.Title+" -")
			} else {
				got = append(got, fmt.Sprintf("%s %g", item.Title, *item.Score))
			}
		}
		if c.query == "" { // which of the two high ones leads depends on the vote weights
			slices.Sort(got)
			slices.Sort(c.want)
		}
		if !slices.Equal(got, c.want) || body.Total != len(c.want) || body.HiddenByVotes != c.hidden || body.ScoreFrom != c.from {
			t.Errorf("%q: %v from %s, %d hidden; want %v from %s, %d hidden", c.query, got, body.ScoreFrom, body.HiddenByVotes, c.want, c.from, c.hidden)
		}
		if !slices.Equal(body.ScoreProviders, []string{"anilist", "kitsu", "mangadex"}) {
			t.Errorf("providers %v", body.ScoreProviders)
		}
	}
}
