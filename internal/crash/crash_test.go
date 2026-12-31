package crash

import (
	"strings"
	"testing"
)

func TestInto(t *testing.T) {
	fn := func(list []int, i int) (n int, err error) {
		defer Into(&err)
		return list[i], nil
	}
	if n, err := fn([]int{7}, 0); n != 7 || err != nil {
		t.Fatalf("%d, %v", n, err)
	}
	if _, err := fn(nil, 3); err == nil || !strings.Contains(err.Error(), "out of range") {
		t.Fatalf("a panic became %v", err)
	}
}
