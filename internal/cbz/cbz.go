// Package cbz writes and reads CBZ archives in the library (see libfs).
// Writes are atomic: on a local disk the archive is written to
// "<name>.cbz.partial" in the destination folder (an extension neither
// Komga nor Kavita scans), fsynced, then renamed over the final path; on
// object storage it is uploaded whole.
package cbz

import (
	"archive/zip"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/Asion001/mangarr/internal/libfs"
)

const PartialSuffix = ".partial"

type Page struct {
	// Name inside the archive, e.g. "0001.jpg".
	Name string
	// Path of the page on disk (used when Data is nil).
	Path string
	Data []byte
}

type Result struct {
	Size   int64
	SHA256 string
}

// Write creates dst atomically with ComicInfo.xml (if non-nil) and pages.
func Write(dst string, pages []Page, comicInfo []byte, mode fs.FileMode, modTime time.Time) (Result, error) {
	if mode == 0 {
		mode = 0o664
	}
	if modTime.IsZero() {
		modTime = time.Now()
	}
	f, err := libfs.Create(dst, mode)
	if err != nil {
		return Result{}, err
	}

	h := sha256.New()
	w := zip.NewWriter(io.MultiWriter(f, h))
	add := func(name string, r io.Reader) error {
		fw, err := w.CreateHeader(&zip.FileHeader{Name: name, Method: zip.Store, Modified: modTime})
		if err != nil {
			return err
		}
		_, err = io.Copy(fw, r)
		return err
	}
	if comicInfo != nil {
		if err := add("ComicInfo.xml", strings.NewReader(string(comicInfo))); err != nil {
			f.Abort()
			return Result{}, err
		}
	}
	sorted := append([]Page(nil), pages...)
	sort.SliceStable(sorted, func(i, j int) bool { return sorted[i].Name < sorted[j].Name })
	for _, p := range sorted {
		var err error
		if p.Data != nil {
			err = add(p.Name, strings.NewReader(string(p.Data)))
		} else {
			var pf *os.File
			pf, err = os.Open(p.Path)
			if err == nil {
				err = add(p.Name, pf)
				_ = pf.Close()
			}
		}
		if err != nil {
			f.Abort()
			return Result{}, fmt.Errorf("add %s: %w", p.Name, err)
		}
	}
	if err := w.Close(); err != nil {
		f.Abort()
		return Result{}, err
	}
	size, err := f.Commit()
	if err != nil {
		return Result{}, err
	}
	return Result{Size: size, SHA256: hex.EncodeToString(h.Sum(nil))}, nil
}

// openZip opens a CBZ from the library, which may be on object storage.
func openZip(path string) (*zip.Reader, *archive, error) {
	f, err := libfs.Open(path)
	if err != nil {
		return nil, nil, err
	}
	st, err := f.Stat()
	if err != nil {
		f.Close()
		return nil, nil, err
	}
	a := &archive{File: f}
	zr, err := zip.NewReader(a, st.Size())
	if err != nil {
		f.Close()
		return nil, nil, fmt.Errorf("%s: %w", path, err)
	}
	return zr, a, nil
}

// archive is an open CBZ that can tell where an entry's header is.
type archive struct {
	libfs.File
	locating bool
	at       int64
}

var errLocating = errors.New("only locating")

func (a *archive) ReadAt(p []byte, off int64) (int, error) {
	if a.locating {
		a.at = off
		return 0, errLocating
	}
	return a.File.ReadAt(p, off)
}

// headerAt is where an entry's header starts, or -1. The archive's directory
// says so and archive/zip keeps it to itself, so this notes where it would
// read the header, without reading it.
func (a *archive) headerAt(f *zip.File) int64 {
	a.locating, a.at = true, -1
	defer func() { a.locating = false }()
	_, _ = f.DataOffset()
	return a.at
}

// Sizes of the fixed part of an entry's header, and of what follows the
// bytes of an entry whose size was only known once it was written.
const (
	zipHeaderLen     = 30
	zipDescriptorLen = 16
	zipDescriptor    = 0x8 // the flag that says there is one
)

// dataOffsets works out where the entries' bytes start from the archive's
// directory alone. Reading each entry's header for it means a request per
// page on object storage, for close to the whole file. A header can be longer
// than the directory suggests, so an entry only counts when it then ends
// exactly where the next one starts; the others are left out.
func (a *archive) dataOffsets(files []*zip.File) map[*zip.File]int64 {
	type placed struct {
		f  *zip.File
		at int64
	}
	order := make([]placed, 0, len(files))
	for _, f := range files {
		if at := a.headerAt(f); at >= 0 {
			order = append(order, placed{f, at})
		}
	}
	sort.Slice(order, func(i, j int) bool { return order[i].at < order[j].at })
	out := make(map[*zip.File]int64, len(order))
	for i := 0; i+1 < len(order); i++ {
		f := order[i].f
		off := order[i].at + zipHeaderLen + int64(len(f.Name)+len(f.Extra))
		end := off + int64(f.CompressedSize64)
		if f.Flags&zipDescriptor != 0 {
			end += zipDescriptorLen
		}
		if end == order[i+1].at {
			out[f] = off
		}
	}
	return out
}

// Read loads all pages (sorted) and ComicInfo.xml from a CBZ.
func Read(path string) (pages []Page, comicInfo []byte, err error) {
	zr, c, err := openZip(path)
	if err != nil {
		return nil, nil, err
	}
	defer c.Close()
	for _, f := range zr.File {
		if f.FileInfo().IsDir() {
			continue
		}
		rc, err := f.Open()
		if err != nil {
			return nil, nil, err
		}
		data, err := ReadLimited(rc, f.Name)
		_ = rc.Close()
		if err != nil {
			return nil, nil, err
		}
		if strings.EqualFold(filepath.Base(f.Name), "ComicInfo.xml") {
			comicInfo = data
			continue
		}
		if isImageName(f.Name) {
			pages = append(pages, Page{Name: filepath.Base(f.Name), Data: data})
		}
	}
	sort.SliceStable(pages, func(i, j int) bool { return pages[i].Name < pages[j].Name })
	return pages, comicInfo, nil
}

func isImageName(name string) bool {
	switch strings.ToLower(filepath.Ext(name)) {
	case ".jpg", ".jpeg", ".png", ".gif", ".webp", ".avif", ".jxl", ".bmp":
		return true
	}
	return false
}

// PageName returns the archive name for page index i (0-based) and extension.
func PageName(i int, ext string) string { return fmt.Sprintf("%04d%s", i+1, ext) }

// Entry is a page image in a CBZ.
type Entry struct {
	// Name is the page's base name; Path its path inside the archive.
	Name string
	Path string
	Size int64
	// one past where a stored (uncompressed) entry's bytes start, so
	// OpenPage can read them without parsing the archive again; 0 when
	// compressed or unknown
	dataAt int64
}

// Offset is where a stored page's bytes start in the archive; false when
// the page is compressed (it can't be read as a plain byte range).
func (e Entry) Offset() (int64, bool) { return e.dataAt - 1, e.dataAt > 0 }

// List lists the page images of a CBZ (sorted like Read) without reading them.
func List(path string) ([]Entry, error) {
	zr, c, err := openZip(path)
	if err != nil {
		return nil, err
	}
	defer c.Close()
	offsets := c.dataOffsets(zr.File)
	var out []Entry
	for _, f := range zr.File {
		if !f.FileInfo().IsDir() && isImageName(f.Name) {
			e := Entry{Name: filepath.Base(f.Name), Path: f.Name, Size: int64(f.UncompressedSize64)}
			if f.Method == zip.Store && f.CompressedSize64 == f.UncompressedSize64 {
				off, ok := offsets[f]
				if !ok {
					off, err = f.DataOffset()
					ok = err == nil
				}
				if ok {
					e.dataAt = off + 1
				}
			}
			out = append(out, e)
		}
	}
	sort.SliceStable(out, func(i, j int) bool { return out[i].Name < out[j].Name })
	return out, nil
}

// ReadEntry reads one file of a CBZ by its path inside the archive.
func ReadEntry(path, name string) ([]byte, error) {
	rc, _, err := OpenEntry(path, name)
	if err != nil {
		return nil, err
	}
	defer rc.Close()
	return ReadLimited(rc, name)
}

// maxEntry is the largest file read out of an archive: a small one can
// unpack to far more than there is memory for.
const maxEntry = 128 << 20

// ReadLimited reads a file of an archive, refusing one too large.
func ReadLimited(r io.Reader, name string) ([]byte, error) {
	data, err := io.ReadAll(io.LimitReader(r, maxEntry+1))
	if err == nil && len(data) > maxEntry {
		return nil, fmt.Errorf("%s is larger than %d MB", name, maxEntry>>20)
	}
	return data, err
}

// OpenEntry opens one file of a CBZ for reading and reports its size, so a
// page can be streamed to a reader instead of being held in memory. Closing
// the reader closes the archive.
func OpenEntry(path, name string) (io.ReadCloser, int64, error) {
	zr, c, err := openZip(path)
	if err != nil {
		return nil, 0, err
	}
	for _, f := range zr.File {
		if f.Name != name {
			continue
		}
		rc, err := f.Open()
		if err != nil {
			c.Close()
			return nil, 0, err
		}
		return entryReader{rc, c}, int64(f.UncompressedSize64), nil
	}
	c.Close()
	return nil, 0, fs.ErrNotExist
}

// OpenPage opens an entry from Entries or List. Page images are usually
// stored uncompressed, and those are read straight from the file at their
// offset, without parsing the archive's directory again.
func OpenPage(path string, e Entry) (io.ReadCloser, int64, error) {
	if e.dataAt == 0 {
		return OpenEntry(path, e.Path)
	}
	rc, err := libfs.OpenRange(path, e.dataAt-1, e.Size)
	if err != nil {
		return nil, 0, err
	}
	return rc, e.Size, nil
}

// entryReader closes the archive with the entry.
type entryReader struct {
	io.ReadCloser
	zr io.Closer
}

func (e entryReader) Close() error {
	err := e.ReadCloser.Close()
	if zerr := e.zr.Close(); err == nil {
		err = zerr
	}
	return err
}

// listCache remembers the page list of recently read archives, so serving a
// page opens the file once instead of once to list it and once to read it.
var listCache = struct {
	sync.Mutex
	m map[string]cachedList
}{m: map[string]cachedList{}}

type cachedList struct {
	entries []Entry
	mod     time.Time
	size    int64
	used    time.Time
}

const listCacheMax = 256

var listHits, listMisses atomic.Int64

// ListCacheCounts reports how often Entries found an archive's page list
// already read, since start.
func ListCacheCounts() (hits, misses int64) { return listHits.Load(), listMisses.Load() }

// Entries is List with a cache keyed by the file's size and modification
// time, so a rewritten archive (an upgrade, a re-encode) is read again.
func Entries(path string) ([]Entry, error) {
	st, err := libfs.Stat(path)
	if err != nil {
		return nil, err
	}
	listCache.Lock()
	if c, ok := listCache.m[path]; ok && c.mod.Equal(st.ModTime()) && c.size == st.Size() {
		c.used = time.Now()
		listCache.m[path] = c
		listCache.Unlock()
		listHits.Add(1)
		return c.entries, nil
	}
	listCache.Unlock()
	listMisses.Add(1)

	entries, err := List(path)
	if err != nil {
		return nil, err
	}
	listCache.Lock()
	defer listCache.Unlock()
	if len(listCache.m) >= listCacheMax {
		oldest, at := "", time.Now()
		for k, c := range listCache.m {
			if c.used.Before(at) {
				oldest, at = k, c.used
			}
		}
		delete(listCache.m, oldest)
	}
	listCache.m[path] = cachedList{entries: entries, mod: st.ModTime(), size: st.Size(), used: time.Now()}
	return entries, nil
}
