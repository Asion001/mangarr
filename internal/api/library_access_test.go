package api_test

import (
	"context"
	"fmt"
	"slices"
	"strconv"
	"testing"
	"time"

	"github.com/Asion001/mangarr/internal/auth"
	"github.com/Asion001/mangarr/internal/model"
)

// TestLibraryAccess: a restricted library shows only to the groups and
// users on its list, an entry's languages narrow what they see there, a
// user's own entry replaces their group's, and editors see everything.
func TestLibraryAccess(t *testing.T) {
	srv, a := newServer(t, false)
	ctx := context.Background()
	now := time.Now().UTC()
	folder := func() *model.RootFolder {
		rf := &model.RootFolder{Path: t.TempDir(), Language: "en", CreatedAt: now}
		if _, err := a.DB.NewInsert().Model(rf).Exec(ctx); err != nil {
			t.Fatal(err)
		}
		return rf
	}
	manga, adult := folder(), folder()
	mk := func(title, lang string, rf *model.RootFolder) *model.Series {
		s := &model.Series{Title: title, SortTitle: title, RootFolderID: rf.ID, Path: title, ProfileID: 1, Language: lang, Tags: []int64{}, AddedAt: now, UpdatedAt: now}
		if _, err := a.DB.NewInsert().Model(s).Exec(ctx); err != nil {
			t.Fatal(err)
		}
		return s
	}
	mk("English", "en", manga)
	mk("Russian", "ru", manga)
	grown := mk("Grown", "en", adult)
	if _, err := a.Auth.CreateUser(ctx, auth.NewUser{Username: "boss", Password: "boss-pass-1"}); err != nil {
		t.Fatal(err)
	}
	group := func(name string, perms ...string) *model.Group {
		g := &model.Group{Name: name, Permissions: append([]string{}, perms...), IncludeTags: []int64{}, ExcludeTags: []int64{}, BlockedGenres: []string{}, CreatedAt: now}
		if _, err := a.DB.NewInsert().Model(g).Exec(ctx); err != nil {
			t.Fatal(err)
		}
		return g
	}
	readers, editors := group("Readers"), group("Editors", "library.edit")
	user := func(name string, g *model.Group) (*model.User, caller) {
		u, err := a.Auth.CreateUser(ctx, auth.NewUser{Username: name, Password: name + "-pass-1", GroupID: g.ID})
		if err != nil {
			t.Fatal(err)
		}
		return u, caller{t, login(t, srv.URL, name, name+"-pass-1"), srv.URL}
	}
	_, reader := user("reader", readers)
	grownUp, grownUpC := user("grownup", readers)
	_, editor := user("editor", editors)
	boss := caller{t, login(t, srv.URL, "boss", "boss-pass-1"), srv.URL}

	sees := func(who caller, want ...string) {
		t.Helper()
		var list []struct {
			Title string `json:"title"`
		}
		if code := who.do("GET", "/api/v1/series", "", &list); code != 200 {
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
	set := func(rf *model.RootFolder, body string) {
		t.Helper()
		if code := boss.do("PUT", "/api/v1/rootfolders/"+strconv.FormatInt(rf.ID, 10)+"/access", body, nil); code != 200 {
			t.Fatalf("set access: %d", code)
		}
	}
	sees(reader, "English", "Russian", "Grown")

	// the adult library only for one user; the readers group reads English
	set(adult, fmt.Sprintf(`{"restricted":true,"entries":[{"userId":%d,"languages":[]}]}`, grownUp.ID))
	set(manga, fmt.Sprintf(`{"restricted":false,"entries":[{"groupId":%d,"languages":["EN"]},{"userId":%d,"languages":[]}]}`, readers.ID, grownUp.ID))
	sees(reader, "English")
	sees(grownUpC, "English", "Russian", "Grown")
	sees(editor, "English", "Russian", "Grown")
	sees(boss, "English", "Russian", "Grown")
	if code := reader.do("GET", "/api/v1/series/"+strconv.FormatInt(grown.ID, 10), "", nil); code != 404 {
		t.Fatalf("restricted title by id: %d", code)
	}
	if code := reader.do("GET", "/api/v1/updates", "", nil); code != 200 {
		t.Fatalf("updates: %d", code)
	}

	var got struct {
		Restricted bool `json:"restricted"`
		Entries    []struct {
			GroupID   int64    `json:"groupId"`
			Languages []string `json:"languages"`
		} `json:"entries"`
	}
	boss.do("GET", "/api/v1/rootfolders/"+strconv.FormatInt(manga.ID, 10)+"/access", "", &got)
	if got.Restricted || len(got.Entries) != 2 || got.Entries[0].GroupID != readers.ID || !slices.Equal(got.Entries[0].Languages, []string{"en"}) {
		t.Fatalf("access %+v", got)
	}
	for _, bad := range []string{
		fmt.Sprintf(`{"restricted":false,"entries":[{"groupId":%d,"userId":%d,"languages":[]}]}`, readers.ID, grownUp.ID),
		fmt.Sprintf(`{"restricted":false,"entries":[{"groupId":%d,"languages":[]},{"groupId":%d,"languages":[]}]}`, readers.ID, readers.ID),
		`{"restricted":false,"entries":[{"groupId":999999,"languages":[]}]}`,
	} {
		if code := boss.do("PUT", "/api/v1/rootfolders/"+strconv.FormatInt(manga.ID, 10)+"/access", bad, nil); code != 400 {
			t.Fatalf("%s: %d", bad, code)
		}
	}
	if code := reader.do("PUT", "/api/v1/rootfolders/"+strconv.FormatInt(manga.ID, 10)+"/access", `{"restricted":false,"entries":[]}`, nil); code != 403 {
		t.Fatalf("reader set access: %d", code)
	}

	// back to everyone
	set(adult, `{"restricted":false,"entries":[]}`)
	set(manga, `{"restricted":false,"entries":[]}`)
	sees(reader, "English", "Russian", "Grown")
}
