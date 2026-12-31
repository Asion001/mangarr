package backup

import (
	"archive/zip"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"time"

	"github.com/Asion001/mangarr/internal/backupimport"
	"github.com/Asion001/mangarr/internal/libraryexport"
)

// TypeLibrary marks a library file: titles, sources and progress for another
// Mangarr server to import. This server can't be restored from it.
const TypeLibrary = "library"

const libraryPrefix = "mangarr_library_"

// CreateLibrary writes a library file next to the backups.
func (s *Service) CreateLibrary(ctx context.Context) (*Backup, error) {
	b, err := libraryexport.Build(ctx, s.db)
	if err != nil {
		return nil, err
	}
	if err := os.MkdirAll(s.dir, 0o775); err != nil {
		return nil, err
	}
	name := libraryPrefix + time.Now().UTC().Format("2006.01.02_15.04.05") + ".zip"
	tmp, err := os.CreateTemp(s.dir, ".library-*.partial")
	if err != nil {
		return nil, err
	}
	defer os.Remove(tmp.Name())
	err = backupimport.WriteLibrary(tmp, b)
	if err := errors.Join(err, tmp.Close()); err != nil {
		return nil, err
	}
	path := filepath.Join(s.dir, name)
	if err := os.Rename(tmp.Name(), path); err != nil {
		return nil, err
	}
	st, err := os.Stat(path)
	if err != nil {
		return nil, err
	}
	return &Backup{Name: name, Type: TypeLibrary, Size: st.Size(), Created: st.ModTime()}, nil
}

// ReadLibrary reads the library in a library file or in a full backup, of
// which nothing else (accounts, keys, settings) is looked at.
func (s *Service) ReadLibrary(ctx context.Context, path string) (*backupimport.Backup, error) {
	zr, err := zip.OpenReader(path)
	if err != nil {
		return nil, backupimport.ErrNoLibrary
	}
	defer zr.Close()
	b, err := backupimport.ReadLibrary(&zr.Reader)
	if !errors.Is(err, backupimport.ErrNoLibrary) {
		return b, err
	}
	for _, f := range zr.File {
		if f.Name != "mangarr.db" {
			continue
		}
		if err := os.MkdirAll(s.dir, 0o775); err != nil {
			return nil, err
		}
		d, cleanup, err := s.openDatabase(ctx, f)
		if err != nil {
			return nil, err
		}
		defer cleanup()
		b, err := libraryexport.Build(ctx, d)
		if err != nil {
			return nil, fmt.Errorf("read the backup's library: %w", err)
		}
		b.CreatedAt = f.Modified.UTC()
		if m := manifestTime(&zr.Reader); !m.IsZero() {
			b.CreatedAt = m
		}
		return b, nil
	}
	return nil, backupimport.ErrNoLibrary
}

// manifestTime is when a backup says it was made (zero when it doesn't).
func manifestTime(zr *zip.Reader) time.Time {
	var m struct {
		Created time.Time `json:"created"`
	}
	f, err := zr.Open("manifest.json")
	if err != nil {
		return time.Time{}
	}
	defer f.Close()
	if err := json.NewDecoder(io.LimitReader(f, 1<<20)).Decode(&m); err != nil {
		return time.Time{}
	}
	return m.Created.UTC()
}
