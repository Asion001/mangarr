package imagedeliver

import (
	"context"
	"errors"
	"testing"
	"time"
)

// TestResizesAreCapped: no more than maxResizes pages are resized at once;
// the next one waits for a slot, and gives up when its request does.
func TestResizesAreCapped(t *testing.T) {
	d := New(nil, nil)
	ctx := context.Background()
	var releases []func()
	for i := 0; i < maxResizes; i++ {
		release, err := d.slot(ctx)
		if err != nil {
			t.Fatal(err)
		}
		releases = append(releases, release)
	}

	short, cancel := context.WithTimeout(ctx, 20*time.Millisecond)
	defer cancel()
	if _, err := d.slot(short); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("a resize past the cap got a slot: %v", err)
	}

	got := make(chan error, 1)
	go func() {
		release, err := d.slot(ctx)
		if err == nil {
			release()
		}
		got <- err
	}()
	releases[0]()
	select {
	case err := <-got:
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(time.Second):
		t.Fatal("a freed slot was not handed to the waiting resize")
	}
}
