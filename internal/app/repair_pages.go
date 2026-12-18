package app

import (
	"context"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"path/filepath"
	"time"

	"github.com/Asion001/mangarr/internal/cbz"
	"github.com/Asion001/mangarr/internal/config"
	"github.com/Asion001/mangarr/internal/db"
	"github.com/Asion001/mangarr/internal/library"
	"github.com/Asion001/mangarr/internal/model"
	"github.com/Asion001/mangarr/internal/settings"
	"github.com/Asion001/mangarr/internal/storage"
)

// PageOrder puts a chapter file's pages in a new order: Order[i] is the
// page (0-based, in the archive's current order) that becomes page i.
// SHA256 is the file as it was when the order was worked out: a file that
// changed since is left alone. SourcePages, when given, replaces the
// file's record of which source page each page came from.
type PageOrder struct {
	FileID      int64  `json:"fileId"`
	SHA256      string `json:"sha256"`
	Order       []int  `json:"order"`
	SourcePages []int  `json:"sourcePages,omitempty"`
}

// RepairPageOrder runs `mangarr repair page-order` on the library the
// server's configuration names: it opens the database, puts every root
// folder on its storage and reorders the files.
func RepairPageOrder(ctx context.Context, cfg *config.Config, orders []PageOrder, dryRun bool, out io.Writer) error {
	d, err := db.Open(ctx, cfg.DB)
	if err != nil {
		return err
	}
	defer d.Close()
	st := settings.NewStore(d)
	if err := storage.New(d, st, filepath.Join(cfg.DataDir, "tmp", "uploads")).MountAll(ctx); err != nil {
		return fmt.Errorf("storages: %w", err)
	}
	lib := library.New(d, st, nil, cfg.DataDir, slog.Default())
	return ReorderPages(ctx, d, lib, orders, dryRun, out)
}

// ReorderPages rewrites each file with its pages in the order given (the
// bytes of every page stay as they are), then records the new archive.
// The page sizes measured for the reader are dropped, to be measured again.
// A file that can't be reordered is reported and skipped.
func ReorderPages(ctx context.Context, d *db.DB, lib *library.Library, orders []PageOrder, dryRun bool, out io.Writer) error {
	var failed int
	for _, o := range orders {
		if err := ctx.Err(); err != nil {
			return err
		}
		msg, err := reorderFile(ctx, d, lib, o, dryRun)
		if err != nil {
			failed++
			fmt.Fprintf(out, "file %d: skipped: %v\n", o.FileID, err)
			continue
		}
		fmt.Fprintf(out, "file %d: %s\n", o.FileID, msg)
	}
	if failed > 0 {
		return fmt.Errorf("%d of %d files skipped", failed, len(orders))
	}
	return nil
}

func reorderFile(ctx context.Context, d *db.DB, lib *library.Library, o PageOrder, dryRun bool) (string, error) {
	var f model.ChapterFile
	if err := d.NewSelect().Model(&f).Where("id = ?", o.FileID).Scan(ctx); err != nil {
		return "", fmt.Errorf("no such file: %w", err)
	}
	if o.SHA256 == "" || f.SHA256 != o.SHA256 {
		return "", errors.New("the file changed since its order was worked out")
	}
	var ser model.Series
	if err := d.NewSelect().Model(&ser).Where("id = ?", f.SeriesID).Scan(ctx); err != nil {
		return "", err
	}
	dir, err := lib.SeriesDir(ctx, &ser)
	if err != nil {
		return "", err
	}
	path := filepath.Join(dir, f.RelativePath)
	pages, comicInfo, err := cbz.Read(path)
	if err != nil {
		return "", err
	}
	if err := checkPermutation(o.Order, len(pages)); err != nil {
		return "", err
	}
	if o.SourcePages != nil && len(o.SourcePages) != len(pages) {
		return "", fmt.Errorf("%d source pages for %d pages", len(o.SourcePages), len(pages))
	}
	moved := 0
	for i, from := range o.Order {
		if i != from {
			moved++
		}
	}
	if moved == 0 {
		return "already in order", nil
	}
	if dryRun {
		return fmt.Sprintf("would move %d of %d pages", moved, len(pages)), nil
	}
	reordered := make([]cbz.Page, len(pages))
	for i, from := range o.Order {
		p := pages[from]
		reordered[i] = cbz.Page{Name: cbz.PageName(i, filepath.Ext(p.Name)), Data: p.Data}
	}
	res, err := cbz.Write(path, reordered, comicInfo, 0, time.Now())
	if err != nil {
		return "", err
	}
	sourcePages := o.SourcePages
	if sourcePages == nil && len(f.SourcePages) == len(pages) {
		sourcePages = make([]int, len(pages))
		for i, from := range o.Order {
			sourcePages[i] = f.SourcePages[from]
		}
	}
	f.SHA256, f.Size = res.SHA256, res.Size
	cols := []string{"sha256", "size"}
	if sourcePages != nil {
		f.SourcePages = sourcePages
		cols = append(cols, "source_pages")
	}
	if _, err := d.NewUpdate().Model(&f).Column(cols...).WherePK().Exec(ctx); err != nil {
		return "", fmt.Errorf("the archive was rewritten but not recorded: %w", err)
	}
	_, _ = d.NewDelete().Model((*model.PageBounds)(nil)).Where("file_id = ?", f.ID).Exec(ctx)
	return fmt.Sprintf("moved %d of %d pages", moved, len(pages)), nil
}

// checkPermutation reports whether order names each of n pages once.
func checkPermutation(order []int, n int) error {
	if len(order) != n {
		return fmt.Errorf("the order names %d pages, the file has %d", len(order), n)
	}
	seen := make([]bool, n)
	for _, i := range order {
		if i < 0 || i >= n || seen[i] {
			return fmt.Errorf("the order isn't one of the file's %d pages each once", n)
		}
		seen[i] = true
	}
	return nil
}
