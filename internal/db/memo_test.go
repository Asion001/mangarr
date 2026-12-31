package db_test

import (
	"context"
	"errors"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/uptrace/bun"

	"github.com/Asion001/mangarr/internal/db"
	"github.com/Asion001/mangarr/internal/dbtest"
	"github.com/Asion001/mangarr/internal/model"
)

func TestMemoLastsUntilTheDatabaseChanges(t *testing.T) {
	dbtest.ForEachDialect(t, func(t *testing.T, d *db.DB) {
		ctx := context.Background()
		loads := 0
		count := func() int64 {
			t.Helper()
			n, err := db.Memo(ctx, d, "tags", func(ctx context.Context) (int64, error) {
				loads++
				n, err := d.NewSelect().Model((*model.Tag)(nil)).Count(ctx)
				return int64(n), err
			})
			if err != nil {
				t.Fatal(err)
			}
			return n
		}
		add := func(idb bun.IDB, name string) {
			t.Helper()
			if _, err := idb.NewInsert().Model(&model.Tag{Label: name}).Exec(ctx); err != nil {
				t.Fatal(err)
			}
		}
		if count() != 0 || count() != 0 || loads != 1 {
			t.Fatalf("%d loads for two reads without a change", loads)
		}
		add(d, "a")
		if n := count(); n != 1 {
			t.Fatalf("%d after an insert, want 1", n)
		}
		if _, err := d.NewRaw("UPDATE commands SET name = name").Exec(ctx); err != nil {
			t.Fatal(err)
		}
		if count(); loads != 2 {
			t.Fatalf("a write to the command log dropped the result")
		}
		if err := d.RunInTx(ctx, nil, func(ctx context.Context, tx bun.Tx) error {
			_, err := tx.NewRaw("UPDATE commands SET name = name").Exec(ctx)
			return err
		}); err != nil {
			t.Fatal(err)
		}
		if count(); loads != 2 {
			t.Fatalf("a transaction that changed nothing remembered dropped the result")
		}
		err := d.RunInTx(ctx, nil, func(ctx context.Context, tx bun.Tx) error {
			add(tx, "b")
			if n := count(); n != 1 { // remembered while the change isn't visible yet
				t.Fatalf("%d before the commit, want 1", n)
			}
			return nil
		})
		if err != nil {
			t.Fatal(err)
		}
		if n := count(); n != 2 {
			t.Fatalf("%d after the commit, want 2", n)
		}
		if _, err := d.NewRaw("DELETE FROM tags").Exec(ctx); err != nil {
			t.Fatal(err)
		}
		if n := count(); n != 0 {
			t.Fatalf("%d after a delete, want 0", n)
		}
	})
}

func TestMemoSharesALoadAndForgetsErrors(t *testing.T) {
	d := dbtest.SQLite(t)
	ctx := context.Background()
	var loads atomic.Int32
	var wg sync.WaitGroup
	for range 8 {
		wg.Go(func() {
			n, err := db.Memo(ctx, d, "slow", func(context.Context) (int, error) {
				loads.Add(1)
				time.Sleep(50 * time.Millisecond)
				return 7, nil
			})
			if n != 7 || err != nil {
				t.Errorf("got %d, %v", n, err)
			}
		})
	}
	wg.Wait()
	if loads.Load() != 1 {
		t.Fatalf("%d loads at the same time, want 1", loads.Load())
	}
	boom := errors.New("boom")
	if _, err := db.Memo(ctx, d, "err", func(context.Context) (int, error) { return 0, boom }); !errors.Is(err, boom) {
		t.Fatal(err)
	}
	if n, err := db.Memo(ctx, d, "err", func(context.Context) (int, error) { return 1, nil }); n != 1 || err != nil {
		t.Fatalf("an error was remembered: %d, %v", n, err)
	}
}
