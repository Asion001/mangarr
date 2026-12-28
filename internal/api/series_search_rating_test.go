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
