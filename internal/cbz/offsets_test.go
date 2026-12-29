package cbz

import (
	"archive/zip"
	"bytes"
	"fmt"
	"io"
	"path/filepath"
	"testing"
	"time"

	"github.com/Asion001/mangarr/internal/libfs"
	"github.com/Asion001/mangarr/internal/libfs/libfstest"
)

func pageOf(i, size int) []byte { return bytes.Repeat([]byte{byte(i + 1)}, size) }

// checkPages reads every page through its offset.
func checkPages(t *testing.T, path string, n, size int) {
	t.Helper()
	entries, err := List(path)
	if err != nil || len(entries) != n {
		t.Fatalf("%d entries, %v", len(entries), err)
	}
	for i, e := range entries {
		if _, ok := e.Offset(); !ok {
			t.Fatalf("%s has no offset", e.Name)
		}
		rc, _, err := OpenPage(path, e)
		if err != nil {
			t.Fatal(err)
		}
		got, err := io.ReadAll(rc)
		rc.Close()
		if err != nil || !bytes.Equal(got, pageOf(i, size)) {
			t.Fatalf("%s: wrong bytes (%d of %d, %v)", e.Name, len(got), size, err)
		}
	}
}

// Listing a chapter on object storage must not read its pages.
func TestListReadsOnlyTheDirectory(t *testing.T) {
	srv := libfstest.NewServer(t)
	s3, err := libfs.NewS3(srv.Config(t))
	if err != nil {
		t.Fatal(err)
	}
	dir := t.TempDir()
	libfs.MountOn(dir, s3)
	t.Cleanup(func() { libfs.MountOn(dir, nil) })
	path := filepath.Join(dir, "c.cbz")
	const n, size = 40, 300 << 10
	pages := make([]Page, n)
	for i := range pages {
		pages[i] = Page{Name: PageName(i, ".jpg"), Data: pageOf(i, size)}
	}
	if _, err := Write(path, pages, []byte("<ComicInfo/>"), 0, time.Time{}); err != nil {
		t.Fatal(err)
	}
	before := srv.Requests("GET")
	if _, err := List(path); err != nil {
		t.Fatal(err)
	}
	if got := srv.Requests("GET") - before; got > 2 {
		t.Errorf("listing took %d reads, want at most 2", got)
	}
	checkPages(t, path, n, size)
}

// Archives other programs wrote may have headers the directory doesn't
// describe; their pages must still come back whole.
func TestOffsetsOfOtherArchives(t *testing.T) {
	const n, size = 5, 4000
	for _, c := range []struct {
		name         string
		local, extra int // extra bytes in the header, and in the directory
		junk         int // bytes in front of the archive
	}{{"plain", 0, 0, 0}, {"same extra", 9, 9, 0}, {"longer header", 28, 24, 0}, {"shorter header", 0, 9, 0}, {"something in front", 0, 0, 100}} {
		t.Run(c.name, func(t *testing.T) {
			path := filepath.Join(t.TempDir(), "c.cbz")
			var buf bytes.Buffer
			buf.Write(make([]byte, c.junk))
			w := zip.NewWriter(&buf)
			for i := range n {
				h := &zip.FileHeader{Name: fmt.Sprintf("%04d.jpg", i+1), Method: zip.Store, Extra: extraField(c.local),
					CompressedSize64: size, UncompressedSize64: size}
				fw, err := w.CreateRaw(h)
				if err != nil {
					t.Fatal(err)
				}
				_, _ = fw.Write(pageOf(i, size))
				h.Extra = extraField(c.extra) // what the directory will say
			}
			if err := w.Close(); err != nil {
				t.Fatal(err)
			}
			if err := libfs.WriteFile(path, buf.Bytes(), 0o644); err != nil {
				t.Fatal(err)
			}
			checkPages(t, path, n, size)
		})
	}
}

// extraField is n bytes of a well-formed extra field nobody knows.
func extraField(n int) []byte {
	if n == 0 {
		return nil
	}
	b := make([]byte, n)
	b[0], b[1], b[2] = 0xfe, 0xca, byte(n-4)
	return b
}
