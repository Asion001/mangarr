package libfs

import (
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestSweepUploads(t *testing.T) {
	dir := t.TempDir()
	old := time.Now().Add(-48 * time.Hour)
	for name, at := range map[string]time.Time{uploadPrefix + "1": old, uploadPrefix + "2": time.Now(), "other": old} {
		p := filepath.Join(dir, name)
		if err := os.WriteFile(p, nil, 0o600); err != nil {
			t.Fatal(err)
		}
		if err := os.Chtimes(p, at, at); err != nil {
			t.Fatal(err)
		}
	}
	if n := SweepUploads(dir, 24*time.Hour); n != 1 {
		t.Fatalf("deleted %d", n)
	}
	if _, err := os.Stat(filepath.Join(dir, uploadPrefix+"1")); !os.IsNotExist(err) {
		t.Fatal("the leftover is still there")
	}
	if n := SweepUploads(filepath.Join(dir, "missing"), 0); n != 0 {
		t.Fatalf("missing folder: %d", n)
	}
}
