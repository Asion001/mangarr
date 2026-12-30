package comparing

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"
)

func service(t *testing.T, dir string, run RunFunc) (*Service, context.CancelFunc) {
	t.Helper()
	s := New(dir)
	s.Run, s.Retry = run, 10*time.Millisecond
	s.Ready = func(context.Context, Comparison, string) error { return nil }
	s.Log, s.Changed = slog.New(slog.DiscardHandler), func() {}
	ctx, cancel := context.WithCancel(context.Background())
	t.Cleanup(cancel)
	if err := s.Start(ctx); err != nil {
		t.Fatal(err)
	}
	return s, cancel
}

func add(t *testing.T, s *Service, n int, models ...string) string {
	t.Helper()
	id := fmt.Sprintf("%016x", n)
	dir, err := s.Folder(id)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "0.png"), []byte("page"), 0o644); err != nil {
		t.Fatal(err)
	}
	return s.Add(Comparison{ID: id, Pages: []ComparedPage{{Width: 10, Height: 20, File: "0.png"}}}, models).ID
}

func wait(t *testing.T, s *Service, id string, ok func(Comparison) bool) Comparison {
	t.Helper()
	var c Comparison
	for end := time.Now().Add(5 * time.Second); time.Now().Before(end); time.Sleep(2 * time.Millisecond) {
		if c, _ = s.Get(id); ok(c) {
			return c
		}
	}
	t.Fatalf("never got there: %+v", c)
	return c
}

func finished(c Comparison) bool { return c.ID != "" && !c.Running }

func paint(_ context.Context, c Comparison, name, dir string) (Outcome, error) {
	if name == "bad" {
		return Outcome{}, errors.New("no such model")
	}
	if _, err := os.Stat(c.Pages[0].File); err != nil {
		return Outcome{}, err
	}
	p := filepath.Join(dir, "x.png")
	return Outcome{Seconds: 1, Pages: []ComparedPicture{{Width: 20, Height: 40, File: p}}}, os.WriteFile(p, []byte(name), 0o644)
}

func TestRunsAndRemembers(t *testing.T) {
	dir := t.TempDir()
	s, cancel := service(t, dir, paint)
	id := add(t, s, 1, "a", "bad", "b")
	c := wait(t, s, id, finished)
	if c.Results[0].State != Done || c.Results[1].State != Failed || c.Results[1].Error != "no such model" || c.Results[2].State != Done {
		t.Fatalf("%+v", c.Results)
	}
	cancel()
	// another process shows the same
	s, _ = service(t, dir, func(context.Context, Comparison, string, string) (Outcome, error) {
		t.Error("a finished comparison ran again")
		return Outcome{}, nil
	})
	if c, err := s.Get(id); err != nil || c.Running || c.Results[2].Pages[0].Width != 20 {
		t.Fatalf("%v %+v", err, c)
	}
	path, err := s.File(id, "b", 0)
	if data, _ := os.ReadFile(path); err != nil || string(data) != "b" {
		t.Fatalf("%v %q", err, data)
	}
	if path, err = s.File(id, "", 0); err != nil || filepath.Base(path) != "0.png" {
		t.Fatalf("%v %q", err, path)
	}
	for _, name := range []string{"bad", "c"} {
		if _, err := s.File(id, name, 0); !errors.Is(err, ErrNotFound) {
			t.Errorf("%s: %v", name, err)
		}
	}
}

func TestCarriesOnAfterARestart(t *testing.T) {
	dir := t.TempDir()
	started := make(chan struct{}, 1)
	s, cancel := service(t, dir, func(ctx context.Context, c Comparison, name, out string) (Outcome, error) {
		if name == "slow" {
			started <- struct{}{}
			<-ctx.Done()
			return Outcome{}, ctx.Err()
		}
		return paint(ctx, c, name, out)
	})
	id := add(t, s, 1, "a", "slow", "b")
	<-started
	cancel()
	wait(t, s, id, func(c Comparison) bool { return c.Results[1].State == Waiting })
	var ran atomic.Int32
	s, _ = service(t, dir, func(ctx context.Context, c Comparison, name, out string) (Outcome, error) {
		ran.Add(1)
		return paint(ctx, c, name, out)
	})
	c := wait(t, s, id, finished)
	if c.Results[1].State != Done || c.Results[2].State != Done || ran.Load() != 2 {
		t.Fatalf("ran %d: %+v", ran.Load(), c.Results)
	}
}

func TestStopAndDelete(t *testing.T) {
	started := make(chan struct{}, 2)
	dir := t.TempDir()
	s, _ := service(t, dir, func(ctx context.Context, c Comparison, name, out string) (Outcome, error) {
		if name == "slow" {
			started <- struct{}{}
			<-ctx.Done()
			return Outcome{}, ctx.Err()
		}
		return paint(ctx, c, name, out)
	})
	one, two := add(t, s, 1, "a", "slow", "b"), add(t, s, 2, "slow")
	three := add(t, s, 3, "a")
	<-started
	if err := s.Stop(one); err != nil {
		t.Fatal(err)
	}
	c := wait(t, s, one, finished)
	if c.Results[0].State != Done || c.Results[1].State != Stopped || c.Results[2].State != Stopped {
		t.Fatalf("%+v", c.Results)
	}
	<-started // the next one goes on
	if err := s.Delete(two); err != nil {
		t.Fatal(err)
	}
	wait(t, s, three, finished)
	if _, err := os.Stat(filepath.Join(dir, two)); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("the folder is still there: %v", err)
	}
	if got := s.List(); len(got) != 2 || got[0].ID != three {
		t.Fatalf("%+v", got)
	}
}

func TestWaitsForAnOfflineMachine(t *testing.T) {
	var online atomic.Bool
	s, _ := service(t, t.TempDir(), paint)
	s.Ready = func(context.Context, Comparison, string) error {
		if online.Load() {
			return nil
		}
		return ErrOffline
	}
	id := add(t, s, 1, "a")
	wait(t, s, id, func(c Comparison) bool { return c.Results[0].State == Offline })
	online.Store(true)
	if c := wait(t, s, id, finished); c.Results[0].State != Done {
		t.Fatalf("%+v", c.Results)
	}
}

func TestKeepsTheNewest(t *testing.T) {
	dir := t.TempDir()
	s, _ := service(t, dir, paint)
	for i := range Keep + 3 {
		wait(t, s, add(t, s, i, "a"), finished)
	}
	left, _ := os.ReadDir(dir)
	if got := s.List(); len(got) != Keep || len(left) != Keep || got[0].ID != fmt.Sprintf("%016x", Keep+2) {
		t.Fatalf("%d kept, %d folders", len(got), len(left))
	}
}
