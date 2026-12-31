package komgaapi

import (
	"math"
	"net/http/httptest"
	"strconv"
	"testing"
)

// TestPagesPastTheEnd: a page number that overflows when multiplied is an
// empty page, not a crash.
func TestPagesPastTheEnd(t *testing.T) {
	list := []int{1, 2, 3}
	for _, page := range []int{1, 2, math.MaxInt/2000 + 1, math.MaxInt / 3, math.MaxInt} {
		if p := paginate(list, pageReq{Page: page, Size: 2000}); len(p.Content) != 0 || !p.Last {
			t.Errorf("paginate %d: %+v", page, p)
		}
		if got := pageOf(list, page, 100); page > 1 && len(got) != 0 {
			t.Errorf("pageOf %d: %v", page, got)
		}
		for _, q := range []string{"_page=", "_start="} {
			r := httptest.NewRequest("GET", "/opds?_count=100&"+q+strconv.Itoa(page+1), nil)
			if start, end := pageBounds(r, len(list)); start < 0 || end < start || end > len(list) {
				t.Errorf("pageBounds %s%d: %d-%d", q, page, start, end)
			}
		}
	}
	if p := paginate(list, pageReq{Page: 1, Size: 2}); len(p.Content) != 1 || p.Number != 1 || p.Pageable.Offset != 2 {
		t.Errorf("the second page: %+v", p)
	}
	if got := pageOf(list, 2, 2); len(got) != 1 || got[0] != 3 {
		t.Errorf("pageOf the second page: %v", got)
	}
}
