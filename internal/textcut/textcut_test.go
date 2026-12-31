package textcut

import "testing"

func TestCut(t *testing.T) {
	for _, c := range []struct {
		in   string
		n    int
		want string
	}{
		{"short", 10, "short"},
		{"манга", 5, "ма"},
		{"漫画", 3, "漫"},
		{"漫画", 2, ""},
		{"a\x00b\xffc", 10, "ab\uFFFDc"},
	} {
		if got := Cut(c.in, c.n); got != c.want {
			t.Errorf("Cut(%q, %d) = %q, want %q", c.in, c.n, got, c.want)
		}
	}
	if got := Ellipsis("манга", 5); got != "ма…" {
		t.Errorf("Ellipsis: %q", got)
	}
	if got := Ellipsis("манга", 10); got != "манга" {
		t.Errorf("nothing was cut, but Ellipsis gave %q", got)
	}
}
