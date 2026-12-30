package api_test

import (
	"encoding/json"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/Asion001/mangarr/internal/model"
)

// The library's search takes the same typed filters as every other list.
func TestLibraryTypedFiltersAndGroups(t *testing.T) {
	srv, app := newServer(t, true)
	ctx := t.Context()
	now := time.Now().UTC()
	put := func(m any) {
		t.Helper()
		if _, err := app.DB.NewInsert().Model(m).Exec(ctx); err != nil {
			t.Fatal(err)
		}
	}
	zoo := &model.RootFolder{Path: t.TempDir(), Name: "Zoo", Languages: []string{"en"}, CreatedAt: now}
	attic := &model.RootFolder{Path: t.TempDir(), Name: "Attic", Languages: []string{"uk"}, CreatedAt: now}
	put(zoo)
	put(attic)
	var profile model.Profile
	if err := app.DB.NewSelect().Model(&profile).Order("id").Limit(1).Scan(ctx); err != nil {
		t.Fatal(err)
	}
	add := func(title string, root *model.RootFolder, status, language string, days, chapters int, md model.SeriesMetadata) {
		s := &model.Series{Title: title, SortTitle: strings.ToLower(title), Status: status, Monitored: title != "Amber", MonitorNew: model.MonitorAll,
			RootFolderID: root.ID, Path: title, ProfileID: profile.ID, Language: language, SourcePriorityMode: "inherit", ReadingDirection: "rtl",
			Tags: []int64{}, Metadata: md, AddedAt: now.Add(-time.Duration(days)*24*time.Hour - time.Hour), UpdatedAt: now}
		put(s)
		for n := range chapters {
			put(&model.Chapter{SeriesID: s.ID, NumberKey: strconv.Itoa(n + 1), NumberSort: float64(n + 1), Monitored: true})
		}
	}
	add("Amber", zoo, "completed", "en", 1, 3, model.SeriesMetadata{Year: 2019, Genres: []string{"Action", "Drama"}})
	add("Birch", attic, "ongoing", "uk", 10, 1, model.SeriesMetadata{Year: 2021, Genres: []string{"Action"}, Tags: []string{"Swords"}})
	add("Cedar", zoo, "ongoing", "en", 40, 0, model.SeriesMetadata{Genres: []string{"Comedy"}})

	find := func(q, more string) string {
		t.Helper()
		res, err := http.Get(srv.URL + "/api/v1/series/search?pageSize=12&q=" + url.QueryEscape(q) + more)
		if err != nil {
			t.Fatal(err)
		}
		defer res.Body.Close()
		var body struct{ Items []struct{ Title string } }
		if err := json.NewDecoder(res.Body).Decode(&body); err != nil || res.StatusCode != 200 {
			t.Fatalf("%s: %d %v", q, res.StatusCode, err)
		}
		out := []string{}
		for _, it := range body.Items {
			out = append(out, it.Title)
		}
		return strings.Join(out, " ")
	}
	for q, want := range map[string]string{
		"status=ongoing":        "Birch Cedar",
		"status!=ongoing":       "Amber",
		"genre=action;drama":    "Amber",
		"genre=drama,comedy":    "Amber Cedar",
		"genre!=action":         "Cedar",
		"genre=swords":          "Birch",
		"birch status=ongoing":  "Birch",
		"amber status=ongoing":  "",
		"year>2019":             "Birch",
		"year!=2019":            "Birch Cedar",
		"chapters>0 chapters<3": "Birch",
		"missing=3":             "Amber",
		"added<7":               "Amber",
		"added>7 added<30":      "Birch",
		"monitored=no":          "Amber",
		"language=uk":           "Birch",
		"language!=uk":          "Amber Cedar",
		"library=" + strconv.FormatInt(zoo.ID, 10): "Amber Cedar",
		"library=attic":     "Birch",
		"reading=unread":    "Amber Birch",
		"reading=unstarted": "Amber Birch Cedar",
		"downloads=missing": "Amber Birch",
		"following=yes":     "",
		"by=none":           "Amber Birch Cedar",
		"score>5":           "",
		"list=planned":      "",
		"list=nonsense":     "",
	} {
		if got := find(q, ""); got != want {
			t.Errorf("%q found %q, want %q", q, got, want)
		}
	}
	for group, want := range map[string]string{
		"":               "Cedar Birch Amber",
		"status":         "Cedar Birch Amber",
		"library":        "Birch Cedar Amber",
		"library,status": "Birch Cedar Amber",
		"year":           "Birch Amber Cedar",
		"monitored":      "Cedar Birch Amber",
		"nonsense":       "Cedar Birch Amber",
	} {
		if got := find("", "&sort=title&order=desc&group="+group); got != want {
			t.Errorf("grouped by %q: %q, want %q", group, got, want)
		}
	}
}
