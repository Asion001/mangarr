package library

import (
	"os"
	"testing"

	"github.com/Asion001/mangarr/internal/db"
	"github.com/Asion001/mangarr/internal/dbtest"
	"github.com/Asion001/mangarr/internal/model"
)

// TestDiskScan: a deleted file is untracked, but an empty root folder is a
// disk that isn't mounted, not a library somebody emptied.
func TestDiskScan(t *testing.T) {
	dbtest.ForEachDialect(t, func(t *testing.T, d *db.DB) {
		l, s, f, path := recycleFixture(t, d)
		ctx := t.Context()
		if res, err := l.DiskScan(ctx, 0); err != nil || res.Checked != 1 || res.Missing != 0 {
			t.Fatalf("whole library: %+v %v", res, err)
		}
		root, err := l.RootFolder(ctx, s.RootFolderID)
		if err != nil {
			t.Fatal(err)
		}
		mounted, away := root.Path, root.Path+"-unmounted"
		if err := os.Rename(mounted, away); err != nil {
			t.Fatal(err)
		}
		if err := os.Mkdir(mounted, 0o755); err != nil {
			t.Fatal(err)
		}
		if res, err := l.DiskScan(ctx, 0); err != nil || res.Missing != 0 {
			t.Fatalf("unmounted: %+v %v", res, err)
		}
		if err := os.Remove(mounted); err != nil {
			t.Fatal(err)
		}
		if err := os.Rename(away, mounted); err != nil {
			t.Fatal(err)
		}
		if err := os.Remove(path); err != nil {
			t.Fatal(err)
		}
		if res, err := l.DiskScan(ctx, s.ID); err != nil || res.Missing != 1 {
			t.Fatalf("deleted file: %+v %v", res, err)
		}
		if n, err := d.NewSelect().Model((*model.ChapterFile)(nil)).Where("id = ?", f.ID).Count(ctx); err != nil || n != 0 {
			t.Fatalf("still tracked: %d %v", n, err)
		}
	})
}
