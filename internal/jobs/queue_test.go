package jobs_test

import (
	"context"
	"errors"
	"io"
	"log/slog"
	"sync/atomic"
	"testing"
	"time"

	"github.com/Asion001/mangarr/internal/access"
	"github.com/Asion001/mangarr/internal/db"
	"github.com/Asion001/mangarr/internal/dbtest"
	"github.com/Asion001/mangarr/internal/events"
	"github.com/Asion001/mangarr/internal/jobs"
	"github.com/Asion001/mangarr/internal/model"
)

func TestQueueDedupAndExclusive(t *testing.T) {
	d := dbtest.SQLite(t)
	log := slog.New(slog.NewTextHandler(io.Discard, nil))
	q := jobs.NewQueue(d, events.NewBus(), log, 3)

	release := make(chan struct{})
	var running, maxRunning atomic.Int32
	track := func(ctx context.Context, r *jobs.Run) error {
		n := running.Add(1)
		for {
			m := maxRunning.Load()
			if n <= m || maxRunning.CompareAndSwap(m, n) {
				break
			}
		}
		<-release
		running.Add(-1)
		return nil
	}
	q.Register(jobs.Definition{Name: "Slow", Handler: track})
	q.Register(jobs.Definition{Name: "Other", Handler: track})
	var exclusiveSawOthers atomic.Bool
	q.Register(jobs.Definition{Name: "Exclusive", Exclusive: true, Handler: func(ctx context.Context, r *jobs.Run) error {
		if running.Load() != 0 {
			exclusiveSawOthers.Store(true)
		}
		return nil
	}})

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	if err := q.Start(ctx); err != nil {
		t.Fatal(err)
	}
	a, _ := q.Push(ctx, "Slow", map[string]any{"seriesId": 1}, "manual")
	b, _ := q.Push(ctx, "Slow", map[string]any{"seriesId": 1}, "manual")
	if a.ID != b.ID {
		t.Fatalf("expected dedup, got %d and %d", a.ID, b.ID)
	}
	o, _ := q.Push(ctx, "Other", nil, "manual")
	ex, _ := q.Push(ctx, "Exclusive", nil, "manual")

	time.Sleep(200 * time.Millisecond)
	close(release)

	wctx, wcancel := context.WithTimeout(ctx, 5*time.Second)
	defer wcancel()
	for _, id := range []int64{a.ID, o.ID, ex.ID} {
		c, err := q.Wait(wctx, id)
		if err != nil {
			t.Fatal(err)
		}
		if c.Status != model.CommandCompleted {
			t.Fatalf("command %s status %s err %s", c.Name, c.Status, c.Error)
		}
	}
	if exclusiveSawOthers.Load() {
		t.Fatal("exclusive command ran concurrently with others")
	}
	if maxRunning.Load() != 2 {
		t.Fatalf("expected Slow and Other to run in parallel, max=%d", maxRunning.Load())
	}
}

func TestQueueFailureRecorded(t *testing.T) {
	d := dbtest.SQLite(t)
	q := jobs.NewQueue(d, events.NewBus(), slog.New(slog.NewTextHandler(io.Discard, nil)), 1)
	q.Register(jobs.Definition{Name: "Boom", Handler: func(ctx context.Context, r *jobs.Run) error { panic("kaboom") }})
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	_ = q.Start(ctx)
	c, _ := q.Push(ctx, "Boom", nil, "manual")
	wctx, wcancel := context.WithTimeout(ctx, 5*time.Second)
	defer wcancel()
	got, err := q.Wait(wctx, c.ID)
	if err != nil {
		t.Fatal(err)
	}
	if got.Status != model.CommandFailed || got.Error == "" {
		t.Fatalf("expected failure, got %+v", got)
	}
}

// TestQueueHeldRefusesPush: while the database is replaced nothing may add
// a command row, or the restore's copy clashes with it.
func TestQueueHeldRefusesPush(t *testing.T) {
	d := dbtest.SQLite(t)
	q := jobs.NewQueue(d, events.NewBus(), slog.New(slog.NewTextHandler(io.Discard, nil)), 1)
	q.Register(jobs.Definition{Name: "Noop", Handler: func(context.Context, *jobs.Run) error { return nil }})
	q.Hold(true)
	if _, err := q.Push(t.Context(), "Noop", nil, "manual"); !errors.Is(err, jobs.ErrHeld) {
		t.Fatalf("push while held: %v", err)
	}
	if n, _ := d.NewSelect().Model((*model.Command)(nil)).Count(t.Context()); n != 0 {
		t.Fatalf("%d command rows written while held", n)
	}
	q.Hold(false)
	if _, err := q.Push(t.Context(), "Noop", nil, "manual"); err != nil {
		t.Fatal(err)
	}
}

// TestExclusiveNotStarved: commands queued behind an exclusive one wait for
// it, so a steady stream of work can't keep a backup from ever running.
func TestExclusiveNotStarved(t *testing.T) {
	d := dbtest.SQLite(t)
	q := jobs.NewQueue(d, events.NewBus(), slog.New(slog.NewTextHandler(io.Discard, nil)), 3)
	release := make(chan struct{})
	var exclusiveDone atomic.Bool
	var startedAfter atomic.Int32
	q.Register(jobs.Definition{Name: "Busy", Handler: func(ctx context.Context, r *jobs.Run) error {
		<-release
		return nil
	}})
	q.Register(jobs.Definition{Name: "Later", Handler: func(ctx context.Context, r *jobs.Run) error {
		if !exclusiveDone.Load() {
			startedAfter.Add(1)
		}
		return nil
	}})
	q.Register(jobs.Definition{Name: "Backup", Exclusive: true, Handler: func(ctx context.Context, r *jobs.Run) error {
		exclusiveDone.Store(true)
		return nil
	}})
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	if err := q.Start(ctx); err != nil {
		t.Fatal(err)
	}
	busy, _ := q.Push(ctx, "Busy", nil, "manual")
	backup, _ := q.Push(ctx, "Backup", nil, "manual")
	var later []int64
	for i := range 3 {
		c, _ := q.Push(ctx, "Later", map[string]any{"n": i}, "manual")
		later = append(later, c.ID)
	}
	time.Sleep(200 * time.Millisecond)
	if n := startedAfter.Load(); n != 0 {
		t.Fatalf("%d commands queued behind the exclusive one started first", n)
	}
	close(release)
	wctx, wcancel := context.WithTimeout(ctx, 5*time.Second)
	defer wcancel()
	for _, id := range append([]int64{busy.ID, backup.ID}, later...) {
		if c, err := q.Wait(wctx, id); err != nil || c.Status != model.CommandCompleted {
			t.Fatalf("command %d: %v %+v", id, err, c)
		}
	}
	if startedAfter.Load() != 0 {
		t.Fatal("a later command ran before the exclusive one")
	}
}

// TestCommandsKeepWhoAsked: what a command queues is for whoever pushed it,
// and that survives the wait in the queue.
func TestCommandsKeepWhoAsked(t *testing.T) {
	dbtest.ForEachDialect(t, func(t *testing.T, d *db.DB) {
		ctx, cancel := context.WithCancel(context.Background())
		defer cancel()
		q := jobs.NewQueue(d, events.NewBus(), slog.New(slog.DiscardHandler), 1)
		got := make(chan model.RequestedBy, 2)
		who := jobs.Definition{Name: "Who", Handler: func(ctx context.Context, _ *jobs.Run) error {
			got <- access.ByFrom(ctx)
			return nil
		}}
		q.Register(who)
		asked := access.With(ctx, &access.Principal{Kind: access.KindUser, UserID: 7})
		if _, err := q.Push(asked, "Who", map[string]any{"n": 1}, "manual"); err != nil {
			t.Fatal(err)
		}
		if _, err := q.Push(ctx, "Who", map[string]any{"n": 2}, "scheduled"); err != nil {
			t.Fatal(err)
		}
		// started again: the commands come back from the database
		again := jobs.NewQueue(d, events.NewBus(), slog.New(slog.DiscardHandler), 1)
		again.Register(who)
		if err := again.Start(ctx); err != nil {
			t.Fatal(err)
		}
		if by := <-got; by.UserID == nil || *by.UserID != 7 || by.Via != model.ViaManual {
			t.Fatalf("pushed by a user: %+v", by)
		}
		if by := <-got; by.UserID != nil || by.Via != model.ViaAuto {
			t.Fatalf("scheduled: %+v", by)
		}
	})
}
