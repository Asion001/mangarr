package api_test

import (
	"context"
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
