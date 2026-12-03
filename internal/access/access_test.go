package access

import "testing"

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
