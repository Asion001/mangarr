package api_test

import (
	"context"
	"testing"

	"github.com/Asion001/mangarr/internal/auth"
	"github.com/Asion001/mangarr/internal/model"
)

func TestUIPreferencesIsolation(t *testing.T) {
	srv, a := newServer(t, false)
	for _, name := range []string{"boss", "friend"} {
		if _, err := a.Auth.CreateUser(context.Background(), auth.NewUser{Username: name, Password: "test-password"}); err != nil {
			t.Fatal(err)
		}
	}
	boss := caller{t, login(t, srv.URL, "boss", "test-password"), srv.URL}
	friend := caller{t, login(t, srv.URL, "friend", "test-password"), srv.URL}
	const path = "/api/v1/me/ui-preferences"
	var v model.UIPreferences
	if code := friend.do("GET", path, "", &v); code != 200 || v.Locale != "auto" || v.Mode != "reading" {
		t.Fatalf("defaults: %d %+v", code, v)
	}
	if code := boss.do("PUT", path, `{"locale":"ru","mode":"editing"}`, &v); code != 200 || v.Mode != "editing" {
		t.Fatalf("boss: %d %+v", code, v)
	}
	if code := friend.do("PUT", path, `{"locale":"ua","mode":"editing"}`, &v); code != 200 || v.Locale != "uk" || v.Mode != "reading" {
		t.Fatalf("friend: %d %+v", code, v)
	}
	if code := boss.do("GET", path, "", &v); code != 200 || v.Locale != "ru" || v.Mode != "editing" {
		t.Fatalf("isolation: %d %+v", code, v)
	}
	if code := boss.do("PUT", path, `{"locale":"ru","mode":"editing","options":{"otherLanguageChapters":false}}`, &v); code != 200 || v.Options.OtherLanguageChapters == nil || *v.Options.OtherLanguageChapters {
		t.Fatalf("options: %d %+v", code, v)
	}
	// a save without options keeps them
	if code := boss.do("PUT", path, `{"locale":"en","mode":"editing"}`, &v); code != 200 || v.Options.OtherLanguageChapters == nil {
		t.Fatalf("options kept: %d %+v", code, v)
	}
	if code := boss.do("PUT", path, `{"locale":"en","mode":"editing","options":{"hideReadingOn":["phone"]}}`, &v); code != 200 || len(v.Options.HideReadingOn) != 1 {
		t.Fatalf("hide reading: %d %+v", code, v)
	}
	if code := boss.do("PUT", path, `{"locale":"en","mode":"editing","options":{"hideReadingOn":[]}}`, nil); code != 200 {
		t.Fatalf("show reading: %d", code)
	}
	var after model.UIPreferences
	if code := boss.do("GET", path, "", &after); code != 200 || len(after.Options.HideReadingOn) != 0 {
		t.Fatalf("shown again: %d %+v", code, after)
	}
	if code := boss.do("PUT", path, `{"locale":"en","mode":"editing","options":{"hideReadingOn":["fridge"]}}`, nil); code != 422 {
		t.Fatalf("invalid device: %d", code)
	}
	// how a table is set up is kept for each kind of device
	var tables model.UIPreferences
	if code := boss.do("PUT", path, `{"locale":"en","mode":"editing","options":{"tables":{"computer":{"queue":{"columns":["title","size"],"size":25,"widths":{"title":240}}}}}}`, nil); code != 200 {
		t.Fatalf("save a table: %d", code)
	}
	if code := boss.do("GET", path, "", &tables); code != 200 || tables.Options.Tables["computer"]["queue"].Size != 25 || tables.Options.Tables["computer"]["queue"].Widths["title"] != 240 || tables.Options.Tables["phone"] != nil {
		t.Fatalf("saved table: %d %+v", code, tables.Options.Tables)
	}
	for view, want := range map[string]int{"table": 200, "": 200, "cards": 422} {
		if code := boss.do("PUT", path, `{"locale":"en","mode":"editing","options":{"tables":{"phone":{"discover-popular":{"view":"`+view+`"}}}}}`, nil); code != want {
			t.Fatalf("view %q: %d", view, code)
		}
	}
	if code := boss.do("PUT", path, `{"locale":"xx","mode":"reading"}`, nil); code != 422 {
		t.Fatalf("invalid locale: %d", code)
	}
}
