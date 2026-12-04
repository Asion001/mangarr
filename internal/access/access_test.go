package access

import (
	"testing"

	"github.com/Asion001/mangarr/internal/model"
)

// TestBundles: "Manage the library" includes the library permissions,
// managing the queue includes seeing it, and the parts stay apart.
func TestBundles(t *testing.T) {
	manager := &Principal{Perms: map[string]bool{LibraryManage: true}}
	for _, p := range []string{LibraryAdd, LibraryEdit, LibraryDelete, QueueManage, ActivityView} {
		if !manager.Can(p) {
			t.Errorf("library.manage lacks %s", p)
		}
	}
	if manager.Can(Admin) || manager.Can(Apps) {
		t.Error("library.manage grants more than the library")
	}
	adder := &Principal{Perms: map[string]bool{LibraryAdd: true}}
	if adder.Can(LibraryEdit) || adder.Can(LibraryDelete) || adder.Can(LibraryManage) || adder.Can(QueueManage) {
		t.Error("adding titles grants more than adding")
	}
	queue := &Principal{Perms: map[string]bool{QueueManage: true}}
	if !queue.Can(ActivityView) || queue.Can(LibraryEdit) {
		t.Error("queue.manage should include activity.view only")
	}
}

// TestContentLimits: a group's hidden genres hide titles.
func TestContentLimits(t *testing.T) {
	sc := Scope{BlockedGenres: []string{"gore"}}
	for _, c := range []struct {
		genres []string
		ok     bool
	}{
		{[]string{"Action"}, true},
		{nil, true},
		{[]string{"Gore"}, false},
		{[]string{"Drama", " gore "}, false},
	} {
		if got := sc.AllowsContent(c.genres); got != c.ok {
			t.Errorf("%v: %v", c.genres, got)
		}
	}
	if !(Scope{}).AllowsContent([]string{"Hentai"}) {
		t.Error("no limit hides something")
	}
	if !sc.Limited() || (Scope{}).Limited() {
		t.Error("Limited")
	}
}

func TestOwnLanguages(t *testing.T) {
	folders := []model.RootFolder{{ID: 1}, {ID: 2, Restricted: true}, {ID: 3}}
	// the group sees library 3 in English and Korean, library 2 not at all
	entries := []model.LibraryAccess{{RootFolderID: 3, GroupID: 9, Languages: []string{"en", "ko"}}}
	ser := func(rf int64, lang string) *model.Series { return &model.Series{RootFolderID: rf, Language: lang} }

	var s Scope
	s.LibraryScope(folders, entries, 5, 9)
	s.OwnLanguages(folders, []string{"ru", "en"}, nil)
	for _, c := range []struct {
		ser  *model.Series
		want bool
	}{
		{ser(1, "ru"), true}, {ser(1, "ja"), false}, // their own languages
		{ser(3, "en"), true}, {ser(3, "ru"), false}, {ser(3, "ko"), false}, // and the library's
		{ser(2, "ru"), false},                       // still hidden
		{ser(4, "ru"), true}, {ser(4, "ja"), false}, // a library made later
	} {
		if got := s.Allows(c.ser); got != c.want {
			t.Errorf("library %d %s: %v, want %v", c.ser.RootFolderID, c.ser.Language, got, c.want)
		}
	}

	// per library: none of their picks allowed hides the library; a library
	// without picks shows all its languages
	s = Scope{}
	s.LibraryScope(folders, entries, 5, 9)
	s.OwnLanguages(folders, nil, map[int64][]string{3: {"ja"}})
	if s.SeesLibrary(3) || !s.Allows(ser(1, "ja")) || !s.Allows(ser(4, "ko")) {
		t.Fatalf("per library: %+v", s)
	}
}
