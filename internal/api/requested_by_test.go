package api_test

import (
	"context"
	"net/url"
	"sort"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/Asion001/mangarr/internal/access"
	"github.com/Asion001/mangarr/internal/auth"
	"github.com/Asion001/mangarr/internal/history"
	"github.com/Asion001/mangarr/internal/model"
)

// TestQueueShowsWhoAsked: the queue names who asked for a job to people who
// run it; someone who only watches sees their own name and no one else's.
func TestQueueShowsWhoAsked(t *testing.T) {
	srv, a := newServer(t, false)
	ctx := context.Background()
	now := time.Now().UTC()
	rf := &model.RootFolder{Path: t.TempDir(), CreatedAt: now}
	if _, err := a.DB.NewInsert().Model(rf).Exec(ctx); err != nil {
		t.Fatal(err)
	}
	ser := &model.Series{Title: "S", SortTitle: "s", RootFolderID: rf.ID, Path: "S", ProfileID: 1, Tags: []int64{}, AddedAt: now, UpdatedAt: now}
	if _, err := a.DB.NewInsert().Model(ser).Exec(ctx); err != nil {
		t.Fatal(err)
	}
	boss, err := a.Auth.CreateUser(ctx, auth.NewUser{Username: "boss", DisplayName: "The Boss", Password: "boss-pass-1"})
	if err != nil {
		t.Fatal(err)
	}
	watchers := &model.Group{Name: "Watchers", Permissions: []string{"activity.view"}, IncludeTags: []int64{}, ExcludeTags: []int64{}, CreatedAt: now}
	if _, err := a.DB.NewInsert().Model(watchers).Exec(ctx); err != nil {
		t.Fatal(err)
	}
	wes, err := a.Auth.CreateUser(ctx, auth.NewUser{Username: "wes", Password: "wes-pass-1", GroupID: watchers.ID})
	if err != nil {
		t.Fatal(err)
	}
	for i, by := range []model.RequestedBy{
		access.ByUser(boss.ID, model.ViaManual), access.ByUser(wes.ID, model.ViaReading), access.ByUser(9999, model.ViaRequest),
		{Via: model.ViaAuto}, {Via: model.ViaAPIKey}, {},
	} {
		ch := &model.Chapter{SeriesID: ser.ID, NumberKey: string(rune('1' + i)), NumberSort: float64(i + 1), State: model.ChapterMissing, FirstSeenAt: now, UpdatedAt: now}
		if _, err := a.DB.NewInsert().Model(ch).Exec(ctx); err != nil {
			t.Fatal(err)
		}
		if _, _, err := a.DLQueue.Enqueue(access.WithBy(ctx, by), ser.ID, ch.ID, nil, model.JobKindDownload, false); err != nil {
			t.Fatal(err)
		}
	}
	if err := history.Record(access.WithBy(ctx, access.ByUser(wes.ID, model.ViaReading)), a.DB, ser.ID, nil, model.HistoryImported, "", nil); err != nil {
		t.Fatal(err)
	}

	type list struct {
		Items []struct {
			Chapter     string              `json:"chapter"`
			RequestedBy access.JobRequester `json:"requestedBy"`
		} `json:"items"`
	}
	check := func(who caller, want map[string]access.JobRequester) {
		t.Helper()
		var got list
		if code := who.do("GET", "/api/v1/queue", "", &got); code != 200 || len(got.Items) != len(want) {
			t.Fatalf("queue: %d %+v", code, got)
		}
		for _, it := range got.Items {
			if it.RequestedBy != want[it.Chapter] {
				t.Errorf("chapter %s: %+v, want %+v", it.Chapter, it.RequestedBy, want[it.Chapter])
			}
		}
	}
	bossCall := caller{t, login(t, srv.URL, "boss", "boss-pass-1"), srv.URL}
	check(bossCall, map[string]access.JobRequester{
		"1": {Kind: "user", Name: "The Boss", Via: "manual"}, "2": {Kind: "user", Name: "wes", Via: "reading"},
		"3": {Kind: "deleted", Via: "request"}, "4": {Kind: "auto", Via: "auto"}, "5": {Kind: "apikey", Via: "apikey"}, "6": {Kind: "unknown"},
	})
	check(caller{t, login(t, srv.URL, "wes", "wes-pass-1"), srv.URL}, map[string]access.JobRequester{
		"1": {Kind: "other", Via: "manual"}, "2": {Kind: "user", Name: "wes", Via: "reading"},
		"3": {Kind: "other", Via: "request"}, "4": {Kind: "auto", Via: "auto"}, "5": {Kind: "apikey", Via: "apikey"}, "6": {Kind: "unknown"},
	})
	var hist list
	if code := bossCall.do("GET", "/api/v1/history", "", &hist); code != 200 || len(hist.Items) != 1 || hist.Items[0].RequestedBy.Name != "wes" {
		t.Fatalf("history: %d %+v", code, hist)
	}
}

// TestFindInQueueAndHistory: the lists search by any of a title's names and
// by chapter number, and filter by who asked; someone who only watches can't
// look for another person's.
func TestFindInQueueAndHistory(t *testing.T) {
	srv, a := newServer(t, false)
	ctx := context.Background()
	now := time.Now().UTC()
	rf := &model.RootFolder{Path: t.TempDir(), CreatedAt: now}
	if _, err := a.DB.NewInsert().Model(rf).Exec(ctx); err != nil {
		t.Fatal(err)
	}
	boss, err := a.Auth.CreateUser(ctx, auth.NewUser{Username: "boss", DisplayName: "The Boss", Password: "boss-pass-1"})
	if err != nil {
		t.Fatal(err)
	}
	watchers := &model.Group{Name: "Watchers", Permissions: []string{"activity.view"}, IncludeTags: []int64{}, ExcludeTags: []int64{}, CreatedAt: now}
	if _, err := a.DB.NewInsert().Model(watchers).Exec(ctx); err != nil {
		t.Fatal(err)
	}
	wes, err := a.Auth.CreateUser(ctx, auth.NewUser{Username: "wes", Password: "wes-pass-1", GroupID: watchers.ID})
	if err != nil {
		t.Fatal(err)
	}
	add := func(title string, md model.SeriesMetadata, by model.RequestedBy, chapters ...string) {
		t.Helper()
		ser := &model.Series{Title: title, SortTitle: title, Metadata: md, RootFolderID: rf.ID, Path: title, ProfileID: 1, Tags: []int64{}, AddedAt: now, UpdatedAt: now}
		if _, err := a.DB.NewInsert().Model(ser).Exec(ctx); err != nil {
			t.Fatal(err)
		}
		for i, n := range chapters {
			ch := &model.Chapter{SeriesID: ser.ID, NumberKey: n, NumberSort: float64(i), State: model.ChapterMissing, FirstSeenAt: now, UpdatedAt: now}
			if _, err := a.DB.NewInsert().Model(ch).Exec(ctx); err != nil {
				t.Fatal(err)
			}
			if _, _, err := a.DLQueue.Enqueue(access.WithBy(ctx, by), ser.ID, ch.ID, nil, model.JobKindDownload, false); err != nil {
				t.Fatal(err)
			}
			for _, event := range []string{model.HistoryGrabbed, model.HistoryImported} {
				if err := history.Record(access.WithBy(ctx, by), a.DB, ser.ID, &ch.ID, event, "", nil); err != nil {
					t.Fatal(err)
				}
			}
		}
	}
	add("Paper Lanterns", model.SeriesMetadata{AltTitles: []string{"Бумажные фонари"}}, access.ByUser(boss.ID, model.ViaManual), "8", "9")
	add("Unit No. 8", model.SeriesMetadata{}, access.ByUser(wes.ID, model.ViaReading), "1")
	add("Salt", model.SeriesMetadata{}, model.RequestedBy{Via: model.ViaAuto}, "8")
	if _, err := a.DB.NewUpdate().Model((*model.History)(nil)).Set("created_at = ?", now.AddDate(0, 0, -10)).
		Where("series_id = (SELECT id FROM series WHERE title = 'Salt')").Exec(ctx); err != nil {
		t.Fatal(err)
	}

	bossCall := caller{t, login(t, srv.URL, "boss", "boss-pass-1"), srv.URL}
	wesCall := caller{t, login(t, srv.URL, "wes", "wes-pass-1"), srv.URL}
	found := func(path string) string {
		t.Helper()
		var got struct {
			Items []struct {
				SeriesTitle string `json:"seriesTitle"`
				Chapter     string `json:"chapter"`
			} `json:"items"`
			Total int `json:"total"`
		}
		if code := bossCall.do("GET", path, "", &got); code != 200 || got.Total != len(got.Items) {
			t.Fatalf("%s: %d %+v", path, code, got)
		}
		var out []string
		for _, it := range got.Items {
			out = append(out, it.SeriesTitle+" "+it.Chapter)
		}
		sort.Strings(out)
		return strings.Join(out, ", ")
	}
	bossID, wesID := strconv.FormatInt(boss.ID, 10), strconv.FormatInt(wes.ID, 10)
	for query, want := range map[string]string{
		"q=lanterns":    "Paper Lanterns 8, Paper Lanterns 9",
		"q=paper+8":     "Paper Lanterns 8",
		"q=paper+ch.+9": "Paper Lanterns 9",
		"q=" + url.QueryEscape("БУМАЖНЫЕ"): "Paper Lanterns 8, Paper Lanterns 9",
		"q=8":                      "Paper Lanterns 8, Salt 8, Unit No. 8 1",
		"q=nothing":                "",
		"requestedBy=" + bossID:    "Paper Lanterns 8, Paper Lanterns 9",
		"requestedBy=auto":         "Salt 8",
		"requestedBy=unknown":      "",
		"requestedBy=" + wesID:     "Unit No. 8 1",
		"q=8&requestedBy=" + wesID: "Unit No. 8 1",
	} {
		if got := found("/api/v1/queue?" + query); got != want {
			t.Errorf("queue %s: %q, want %q", query, got, want)
		}
		if got := found("/api/v1/history?skipType=grabbed&" + query); got != want {
			t.Errorf("history %s: %q, want %q", query, got, want)
		}
	}
	if got := found("/api/v1/history?eventType=grabbed,failed&days=7"); got != "Paper Lanterns 8, Paper Lanterns 9, Unit No. 8 1" {
		t.Errorf("history of a week: %q", got)
	}

	options := func(who caller, path string) string {
		t.Helper()
		var got struct {
			Requesters []struct {
				Value string              `json:"value"`
				By    access.JobRequester `json:"by"`
			} `json:"requesters"`
		}
		if code := who.do("GET", path, "", &got); code != 200 {
			t.Fatalf("%s: %d", path, code)
		}
		var out []string
		for _, r := range got.Requesters {
			out = append(out, r.Value+"="+r.By.Kind+":"+r.By.Name)
		}
		return strings.Join(out, " ")
	}
	all := bossID + "=user:The Boss " + wesID + "=user:wes auto=auto:"
	if got := options(bossCall, "/api/v1/queue/filters?kind=download"); got != all {
		t.Errorf("queue filters %q", got)
	}
	if got := options(bossCall, "/api/v1/history/filters"); got != all {
		t.Errorf("history filters %q", got)
	}
	if got := options(wesCall, "/api/v1/queue/filters"); got != wesID+"=user:wes auto=auto:" {
		t.Errorf("a watcher's filters %q", got)
	}
	if code := wesCall.do("GET", "/api/v1/queue?requestedBy="+bossID, "", nil); code != 403 {
		t.Errorf("a watcher looks for someone else's: %d", code)
	}
}

// TestTitlePeople: a title's page and its "New title" update name who asked
// for it and who added it to people who manage requests; a reader hears only
// about themselves.
func TestTitlePeople(t *testing.T) {
	srv, a := newServer(t, false)
	ctx := context.Background()
	now := time.Now().UTC()
	rf := &model.RootFolder{Path: t.TempDir(), CreatedAt: now}
	if _, err := a.DB.NewInsert().Model(rf).Exec(ctx); err != nil {
		t.Fatal(err)
	}
	boss, err := a.Auth.CreateUser(ctx, auth.NewUser{Username: "boss", Password: "boss-pass-1"})
	if err != nil {
		t.Fatal(err)
	}
	ann, _ := a.Auth.CreateUser(ctx, auth.NewUser{Username: "ann", Password: "ann-pass-1"})
	if _, err := a.Auth.CreateUser(ctx, auth.NewUser{Username: "bob", Password: "bob-pass-1"}); err != nil {
		t.Fatal(err)
	}
	work := &model.Work{Title: "Night Ferry", SortTitle: "night ferry", CreatedAt: now, UpdatedAt: now}
	if _, err := a.DB.NewInsert().Model(work).Exec(ctx); err != nil {
		t.Fatal(err)
	}
	ser := &model.Series{Title: "Night Ferry", SortTitle: "night ferry", WorkID: work.ID, RootFolderID: rf.ID, Path: "N", ProfileID: 1, Tags: []int64{},
		AddedAt: now, UpdatedAt: now, AddedBy: &boss.ID, AddedVia: model.ViaManual}
	if _, err := a.DB.NewInsert().Model(ser).Exec(ctx); err != nil {
		t.Fatal(err)
	}
	asked := now.Add(-time.Hour)
	req := &model.Request{Title: "Night Ferry", Status: model.RequestApproved, SeriesID: &ser.ID, CreatedAt: asked, UpdatedAt: asked}
	if _, err := a.DB.NewInsert().Model(req).Exec(ctx); err != nil {
		t.Fatal(err)
	}
	if _, err := a.DB.NewInsert().Model(&model.RequestUser{RequestID: req.ID, UserID: ann.ID, CreatedAt: asked}).Exec(ctx); err != nil {
		t.Fatal(err)
	}
	type people struct {
		RequestedBy []struct{ Name string } `json:"requestedBy"`
		AddedBy     *access.JobRequester    `json:"addedBy"`
	}
	check := func(user string, requested, added bool) {
		t.Helper()
		who := caller{t, login(t, srv.URL, user, user+"-pass-1"), srv.URL}
		var page people
		if code := who.do("GET", "/api/v1/series/"+strconv.FormatInt(ser.ID, 10), "", &page); code != 200 {
			t.Fatalf("%s: title %d", user, code)
		}
		var updates struct{ Items []people }
		if code := who.do("GET", "/api/v1/updates?kind=series", "", &updates); code != 200 || len(updates.Items) != 1 {
			t.Fatalf("%s: updates %d %+v", user, code, updates)
		}
		for where, p := range map[string]people{"title": page, "update": updates.Items[0]} {
			if (len(p.RequestedBy) == 1 && p.RequestedBy[0].Name == "ann") != requested || (p.AddedBy != nil && p.AddedBy.Name == "boss") != added || !added && p.AddedBy != nil {
				t.Errorf("%s sees on the %s: %+v", user, where, p)
			}
		}
	}
	check("boss", true, true)
	check("ann", true, false)
	check("bob", false, false)
}
