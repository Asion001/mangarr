package giveway

import (
	"context"
	"errors"
	"testing"
	"time"
)

func TestNormalWorkWaitsForHigh(t *testing.T) {
	var g Gate
	g.Begin(1, Normal)
	ctx := g.With(t.Context(), 1)
	leave, err := Enter(ctx)
	if err != nil {
		t.Fatal(err)
	}
	g.Begin(2, High)
	if !g.Paused(1) || g.Paused(2) {
		t.Fatal("only the normal task pauses")
	}

	// the high one waits for the piece that was going on
	clear := make(chan time.Duration)
	go func() { clear <- g.Clear(t.Context(), time.Minute) }()
	select {
	case <-clear:
		t.Fatal("the machine was not clear yet")
	case <-time.After(20 * time.Millisecond):
	}
	leave()
	leave() // harmless
	<-clear

	entered := make(chan error, 1)
	go func() {
		leave, err := Enter(ctx)
		if err == nil {
			leave()
		}
		entered <- err
	}()
	select {
	case <-entered:
		t.Fatal("normal work went on next to high work")
	case <-time.After(20 * time.Millisecond):
	}
	if leave, err := Enter(g.With(t.Context(), 2)); err != nil {
		t.Fatal(err)
	} else {
		leave()
	}
	g.End(2)
	if err := <-entered; err != nil {
		t.Fatal(err)
	}
	if Waited(ctx) < 20*time.Millisecond {
		t.Fatalf("waited %s", Waited(ctx))
	}
}

func TestPausedTaskCanBeStoppedOrRaised(t *testing.T) {
	var g Gate
	g.Begin(1, Normal)
	g.Begin(2, High)
	ctx, cancel := context.WithCancel(g.With(t.Context(), 1))
	entered := make(chan error, 1)
	enter := func(ctx context.Context) { _, err := Enter(ctx); entered <- err }
	go enter(ctx)
	cancel()
	if err := <-entered; !errors.Is(err, context.Canceled) {
		t.Fatal(err)
	}
	go enter(g.With(t.Context(), 1))
	g.Set(1, High)
	if err := <-entered; err != nil {
		t.Fatal(err)
	}
	g.Set(7, High) // not there: changes nothing
	g.End(1)
	g.End(2)
	if g.Closed() {
		t.Fatal("nothing high is left")
	}
}

func TestClearGivesUp(t *testing.T) {
	var g Gate
	g.Begin(1, Normal)
	if _, err := Enter(g.With(t.Context(), 1)); err != nil {
		t.Fatal(err)
	}
	g.Clear(t.Context(), 10*time.Millisecond)
}
