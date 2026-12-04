package api_test

import (
	"context"
	"slices"
	"strconv"
	"testing"
	"time"

	"github.com/Asion001/mangarr/internal/auth"
	"github.com/Asion001/mangarr/internal/model"
)

// TestMyLanguages: a user picks the languages they read, in every library
// or per library; other editions are hidden for them, within what the
// libraries let them see. Editors keep seeing everything.
func TestMyLanguages(t *testing.T) {
	srv, a := newServer(t, false)
	ctx := context.Background()
	now := time.Now().UTC()
	folder := func(name string) *model.RootFolder {
		rf := &model.RootFolder{Path: t.TempDir(), Name: name, CreatedAt: now}
		if _, err := a.DB.NewInsert().Model(rf).Exec(ctx); err != nil {
			t.Fatal(err)
		}
		return rf
	}
	manga, webtoons := folder("Manga"), folder("Webtoons")
	mk := func(title, lang string, rf *model.RootFolder) {
		s := &model.Series{Title: title, SortTitle: title, RootFolderID: rf.ID, Path: title, ProfileID: 1, Language: lang, Tags: []int64{}, AddedAt: now, UpdatedAt: now}
		if _, err := a.DB.NewInsert().Model(s).Exec(ctx); err != nil {
			t.Fatal(err)
		}
	}
	mk("Manga EN", "en", manga)
	mk("Manga RU", "ru", manga)
	mk("Webtoon KO", "ko", webtoons)
	mk("Webtoon EN", "en", webtoons)
	if _, err := a.Auth.CreateUser(ctx, auth.NewUser{Username: "boss", Password: "boss-pass-1"}); err != nil {
		t.Fatal(err)
	}
	readers := &model.Group{Name: "Readers", Permissions: []string{}, IncludeTags: []int64{}, ExcludeTags: []int64{}, BlockedGenres: []string{}, CreatedAt: now}
	if _, err := a.DB.NewInsert().Model(readers).Exec(ctx); err != nil {
		t.Fatal(err)
	}
	// the group sees Webtoons in Korean only
	if _, err := a.DB.NewInsert().Model(&model.LibraryAccess{RootFolderID: webtoons.ID, GroupID: readers.ID, Languages: []string{"ko"}, CreatedAt: now}).Exec(ctx); err != nil {
		t.Fatal(err)
	}
	if _, err := a.Auth.CreateUser(ctx, auth.NewUser{Username: "reader", Password: "reader-pass-1", GroupID: readers.ID}); err != nil {
		t.Fatal(err)
	}
	reader := caller{t, login(t, srv.URL, "reader", "reader-pass-1"), srv.URL}
	sees := func(want ...string) {
		t.Helper()
		var list []struct {
			Title string `json:"title"`
		}
		if code := reader.do("GET", "/api/v1/series", "", &list); code != 200 {
			t.Fatalf("series list: %d", code)
		}
		got := []string{}
		for _, s := range list {
			got = append(got, s.Title)
		}
		slices.Sort(got)
		slices.Sort(want)
		if !slices.Equal(got, want) {
			t.Fatalf("sees %v, want %v", got, want)
		}
	}
	sees("Manga EN", "Manga RU", "Webtoon KO")

	var mine struct {
		PerLibrary bool     `json:"perLibrary"`
		Languages  []string `json:"languages"`
		SeesAll    bool     `json:"seesAll"`
		Libraries  []struct {
			ID        int64 `json:"id"`
			Available []struct {
				Language string `json:"language"`
			} `json:"available"`
		} `json:"libraries"`
	}
	if code := reader.do("GET", "/api/v1/me/languages", "", &mine); code != 200 || mine.SeesAll || len(mine.Libraries) != 2 {
		t.Fatalf("my languages: %d %+v", code, mine)
	}
	for _, l := range mine.Libraries {
		if l.ID == webtoons.ID && (len(l.Available) != 1 || l.Available[0].Language != "ko") {
			t.Fatalf("webtoons offers %+v, want only what the group may see", l.Available)
		}
	}

	// English everywhere: Webtoons only allows Korean, so it disappears
	if code := reader.do("PUT", "/api/v1/me/languages", `{"perLibrary":false,"languages":["EN"],"libraries":[]}`, &mine); code != 200 || !slices.Equal(mine.Languages, []string{"en"}) {
		t.Fatalf("save: %d %+v", code, mine)
	}
	sees("Manga EN")

	// per library: Russian in Manga, all of Webtoons they may see
	body := `{"perLibrary":true,"languages":["en"],"libraries":[{"id":` + strconv.FormatInt(manga.ID, 10) + `,"languages":["ru"]}]}`
	if code := reader.do("PUT", "/api/v1/me/languages", body, nil); code != 200 {
		t.Fatalf("save per library: %d", code)
	}
	sees("Manga RU", "Webtoon KO")

	// the boss sees everything whatever they pick
	boss := caller{t, login(t, srv.URL, "boss", "boss-pass-1"), srv.URL}
	if code := boss.do("PUT", "/api/v1/me/languages", `{"perLibrary":false,"languages":["ko"],"libraries":[]}`, &mine); code != 200 || !mine.SeesAll {
		t.Fatalf("boss: %d %+v", code, mine)
	}
	var all []struct{}
	if boss.do("GET", "/api/v1/series", "", &all); len(all) != 4 {
		t.Fatalf("boss sees %d titles, want 4", len(all))
	}
}
