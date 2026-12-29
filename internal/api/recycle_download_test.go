package api

import (
	"archive/zip"
	"bytes"
	"context"
	"io"
	"os"
	"path/filepath"
	"testing"
)

func TestRecycleZip(t *testing.T) {
	dir := t.TempDir()
	write := func(rel, body string) string {
		p := filepath.Join(dir, rel)
		if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(p, []byte(body), 0o644); err != nil {
			t.Fatal(err)
		}
		return p
	}
	at := func(p string) func(context.Context, func(string) error) error {
		return func(_ context.Context, use func(string) error) error { return use(p) }
	}
	write("stamp-Amber/0002.cbz", "two")
	write("stamp-Amber/extras/cover.jpg", "cover")
	var buf bytes.Buffer
	err := writeRecycleZip(context.Background(), &buf, []recycleItem{
		{folder: "Amber", name: "0001.cbz", find: at(write("new", "newest"))},
		{folder: "Amber", name: "0001.cbz", find: at(write("old", "oldest"))},
		{folder: "Amber", name: "0009.cbz", find: at(filepath.Join(dir, "gone"))},
		{folder: "Amber", name: "Amber", dir: true, find: at(filepath.Join(dir, "stamp-Amber"))},
		{folder: "Birch", name: "Birch", dir: true, find: at(filepath.Join(dir, "gone-folder"))},
	})
	if err != nil {
		t.Fatal(err)
	}
	zr, err := zip.NewReader(bytes.NewReader(buf.Bytes()), int64(buf.Len()))
	if err != nil {
		t.Fatal(err)
	}
	want := map[string]string{
		"Amber/0001.cbz": "newest", "Amber/0001 (2).cbz": "oldest", "Amber/0002.cbz": "two", "Amber/extras/cover.jpg": "cover",
		"Missing files.txt": "These files are no longer on the disk:\nAmber/0009.cbz\nBirch/Birch\n",
	}
	if len(zr.File) != len(want) {
		t.Errorf("%d entries, want %d", len(zr.File), len(want))
	}
	for _, f := range zr.File {
		r, err := f.Open()
		if err != nil {
			t.Fatal(err)
		}
		b, _ := io.ReadAll(r)
		if body, ok := want[f.Name]; !ok || body != string(b) {
			t.Errorf("%s: %q", f.Name, b)
		}
	}
}
