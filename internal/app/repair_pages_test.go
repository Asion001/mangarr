package app_test

import (
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/Asion001/mangarr/internal/app"
	"github.com/Asion001/mangarr/internal/cbz"
	"github.com/Asion001/mangarr/internal/dbtest"
	"github.com/Asion001/mangarr/internal/model"
)

// TestReorderPages: a chapter saved with its pages shuffled is put back in
// order in place, its ComicInfo kept and its record updated; a file that
// changed since the order was worked out, or an order that isn't the
// file's pages each once, is left alone.
func TestReorderPages(t *testing.T) {
	e := newTestApp(t, dbtest.DSNs(t)["sqlite"])
	now := time.Now().UTC()
	ser := &model.Series{Title: "Shuffled", SortTitle: "Shuffled", Status: model.StatusOngoing, RootFolderID: e.RFID, Path: "Shuffled",
		ProfileID: 1, Tags: []int64{}, AddedAt: now, UpdatedAt: now}
	if _, err := e.App.DB.NewInsert().Model(ser).Exec(e.Ctx); err != nil {
		t.Fatal(err)
	}
	dir, err := e.App.Library.SeriesDir(e.Ctx, ser)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	// stored as C, A, D, B (page "A" came from source page 0, ...)
	stored := []string{"C", "A", "D", "B"}
	pages := make([]cbz.Page, len(stored))
	for i, s := range stored {
		pages[i] = cbz.Page{Name: cbz.PageName(i, ".png"), Data: []byte(s)}
	}
	path := filepath.Join(dir, "Shuffled Ch.1.cbz")
	res, err := cbz.Write(path, pages, []byte("<ComicInfo/>"), 0, now)
	if err != nil {
		t.Fatal(err)
	}
	ch := &model.Chapter{SeriesID: ser.ID, NumberKey: "1", NumberSort: 1, State: model.ChapterImported, FirstSeenAt: now, UpdatedAt: now}
	if _, err := e.App.DB.NewInsert().Model(ch).Exec(e.Ctx); err != nil {
		t.Fatal(err)
	}
	f := &model.ChapterFile{ChapterID: ch.ID, SeriesID: ser.ID, RelativePath: "Shuffled Ch.1.cbz", Size: res.Size, SHA256: res.SHA256,
		PageCount: 4, SourcePages: []int{0, 1, 2, 3}, ImportedAt: now}
	if _, err := e.App.DB.NewInsert().Model(f).Exec(e.Ctx); err != nil {
		t.Fatal(err)
	}
	if _, err := e.App.DB.NewInsert().Model(&model.PageBounds{FileID: f.ID, Page: 1, SHA256: res.SHA256, Width: 10, Height: 10}).Exec(e.Ctx); err != nil {
		t.Fatal(err)
	}
	read := func() string {
		got, ci, err := cbz.Read(path)
		if err != nil {
			t.Fatal(err)
		}
		if string(ci) != "<ComicInfo/>" {
			t.Fatalf("ComicInfo %q", ci)
		}
		var s []string
		for _, p := range got {
			s = append(s, string(p.Data))
		}
		return strings.Join(s, "")
	}

	// not the pages each once, or for a file that has changed: left alone
	bad := []app.PageOrder{{FileID: f.ID, SHA256: res.SHA256, Order: []int{1, 1, 0, 2}}, {FileID: f.ID, SHA256: "other", Order: []int{1, 3, 0, 2}}}
	if err := app.ReorderPages(e.Ctx, e.App.DB, e.App.Library, bad, false, io.Discard); err == nil || read() != "CADB" {
		t.Fatalf("bad orders: %v, file %s", err, read())
	}
	// a dry run writes nothing
	good := []app.PageOrder{{FileID: f.ID, SHA256: res.SHA256, Order: []int{1, 3, 0, 2}, SourcePages: []int{0, 1, 2, 3}}}
	if err := app.ReorderPages(e.Ctx, e.App.DB, e.App.Library, good, true, io.Discard); err != nil || read() != "CADB" {
		t.Fatalf("dry run: %v, file %s", err, read())
	}

	if err := app.ReorderPages(e.Ctx, e.App.DB, e.App.Library, good, false, io.Discard); err != nil {
		t.Fatal(err)
	}
	if got := read(); got != "ABCD" {
		t.Fatalf("pages %s, want ABCD", got)
	}
	var after model.ChapterFile
	if err := e.App.DB.NewSelect().Model(&after).Where("id = ?", f.ID).Scan(e.Ctx); err != nil {
		t.Fatal(err)
	}
	st, _ := os.Stat(path)
	if after.SHA256 == res.SHA256 || after.Size != st.Size() || len(after.SourcePages) != 4 {
		t.Fatalf("record not updated: %+v", after)
	}
	if n, _ := e.App.DB.NewSelect().Model((*model.PageBounds)(nil)).Where("file_id = ?", f.ID).Count(e.Ctx); n != 0 {
		t.Fatalf("%d page sizes kept for the old order", n)
	}
	// the same order again would scramble it: the file changed, so no
	if err := app.ReorderPages(e.Ctx, e.App.DB, e.App.Library, good, false, io.Discard); err == nil || read() != "ABCD" {
		t.Fatalf("second run: %v, file %s", err, read())
	}
}
