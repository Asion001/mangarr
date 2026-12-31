package backupimport

import (
	"archive/zip"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"time"
)

// LibraryVersion is the version of the library file this server writes. It
// goes up only when an older server would misread a newer file.
const LibraryVersion = 1

// LibraryName is the file holding the library inside a library file (.zip).
const LibraryName = "library.json"

// maxLibrary bounds an unpacked library, so a crafted zip can't fill memory.
const maxLibrary = 1 << 30

// ErrNoLibrary is returned for a zip without a library in it.
var ErrNoLibrary = errors.New("not a Mangarr library file or backup")

// MangarrTitle is what another Mangarr server knows about a title besides
// what every backup has.
type MangarrTitle struct {
	Library          string   `json:"library"`
	Language         string   `json:"language,omitempty"`
	ReadingDirection string   `json:"readingDirection,omitempty"`
	Tags             []string `json:"tags,omitempty"`
	Monitored        bool     `json:"monitored,omitempty"`
	MonitorNew       string   `json:"monitorNew,omitempty"`
	// Sources are all of the title's sources, the preferred one first.
	Sources []MangarrSource `json:"sources"`
}

// MangarrSource is one source of a title.
type MangarrSource struct {
	SourceID string `json:"sourceId"`
	Name     string `json:"name"`
	Lang     string `json:"lang,omitempty"`
	URL      string `json:"url"`
	Title    string `json:"title,omitempty"`
	// ModuleID is the module here that has the source, once it was found.
	ModuleID int64 `json:"moduleId,omitempty"`
}

// MangarrChapter is a chapter as the other server keeps it.
type MangarrChapter struct {
	ID          int64      `json:"id"`
	Key         string     `json:"key"`
	Volume      string     `json:"volume,omitempty"`
	Monitored   bool       `json:"monitored,omitempty"`
	Cleaned     bool       `json:"cleaned,omitempty"`
	ReleaseDate *time.Time `json:"releaseDate,omitempty"`
	// File is set when the other server has the chapter.
	File  *MangarrFile  `json:"file,omitempty"`
	Reads []MangarrRead `json:"reads,omitempty"`
}

// MangarrFile describes a chapter file without its place on the other disk.
type MangarrFile struct {
	Size          int64  `json:"size"`
	SHA256        string `json:"sha256,omitempty"`
	Pages         int    `json:"pages,omitempty"`
	AvgWidth      int    `json:"avgWidth,omitempty"`
	Format        string `json:"format,omitempty"`
	Scanlator     string `json:"scanlator,omitempty"`
	SourceName    string `json:"sourceName,omitempty"`
	SourcePages   []int  `json:"sourcePages,omitempty"`
	Upscaled      bool   `json:"upscaled,omitempty"`
	UpscaleModel  string `json:"upscaleModel,omitempty"`
	SizeBefore    int64  `json:"sizeBefore,omitempty"`
	SizeOriginal  int64  `json:"sizeOriginal,omitempty"`
	ProcessParams string `json:"processParams,omitempty"`
}

// MangarrRead is how far one reader is in a chapter.
type MangarrRead struct {
	Reader string `json:"reader"`
	Read   bool   `json:"read,omitempty"`
	// Page is 1-based (0 when not known).
	Page int        `json:"page,omitempty"`
	At   *time.Time `json:"at,omitempty"`
}

// ForReader is the title with only the progress of one of its readers.
func (e BackupManga) ForReader(name string) BackupManga {
	out := e
	out.Chapters = nil
	for _, c := range e.Chapters {
		if c.Mangarr == nil {
			continue
		}
		for _, r := range c.Mangarr.Reads {
			if r.Reader == name {
				c.Read, c.LastPageRead, c.ReadAt = r.Read, max(r.Page-1, 0), r.At
				out.Chapters = append(out.Chapters, c)
			}
		}
	}
	return out
}

// Files counts the chapter files the other server has of the title.
func (e BackupManga) Files() (n int, size int64) {
	for _, c := range e.Chapters {
		if c.Mangarr != nil && c.Mangarr.File != nil {
			n++
			size += c.Mangarr.File.Size
		}
	}
	return n, size
}

// WriteLibrary writes a library file: a zip with the library as JSON.
func WriteLibrary(w io.Writer, b *Backup) error {
	zw := zip.NewWriter(w)
	f, err := zw.Create(LibraryName)
	if err != nil {
		return err
	}
	if err := json.NewEncoder(f).Encode(b); err != nil {
		return err
	}
	return zw.Close()
}

// ReadLibrary reads the library in a library file. It returns ErrNoLibrary
// when the zip has none (a full backup has a database instead).
func ReadLibrary(zr *zip.Reader) (*Backup, error) {
	for _, f := range zr.File {
		if f.Name != LibraryName {
			continue
		}
		rc, err := f.Open()
		if err != nil {
			return nil, err
		}
		defer rc.Close()
		lr := &io.LimitedReader{R: rc, N: maxLibrary + 1}
		var b Backup
		if err := json.NewDecoder(lr).Decode(&b); err != nil {
			if lr.N <= 0 {
				return nil, errors.New("the library is too big to import")
			}
			return nil, fmt.Errorf("the library file is damaged: %w", err)
		}
		if b.Format != FormatMangarr || b.Version < 1 {
			return nil, ErrNoLibrary
		}
		if b.Version > LibraryVersion {
			return nil, errors.New("the library was saved by a newer Mangarr; update this server first")
		}
		kept := b.Entries[:0]
		for _, e := range b.Entries {
			if e.Mangarr != nil && e.Title != "" {
				kept = append(kept, e)
			}
		}
		b.Entries = kept
		return &b, nil
	}
	return nil, ErrNoLibrary
}
