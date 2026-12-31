// Package libraryexport describes a server's library (titles with their
// sources, metadata ids, chapters and everyone's reading progress) so
// another Mangarr server can import it. Accounts, keys and settings are not
// part of it.
package libraryexport

import (
	"context"
	"path/filepath"
	"sort"
	"time"

	"github.com/uptrace/bun"

	"github.com/Asion001/mangarr/internal/backupimport"
	"github.com/Asion001/mangarr/internal/model"
	"github.com/Asion001/mangarr/internal/readstate"
)

// LibraryName is what a library is called in the export.
func LibraryName(rf *model.RootFolder) string {
	if rf.Name != "" {
		return rf.Name
	}
	return filepath.Base(rf.Path)
}

type progress struct {
	title int64
	key   string
}

// Build reads the library from a database: this server's, or the one in a
// full backup.
func Build(ctx context.Context, db bun.IDB) (*backupimport.Backup, error) {
	b := &backupimport.Backup{Format: backupimport.FormatMangarr, Version: backupimport.LibraryVersion, CreatedAt: time.Now().UTC(),
		Sources: map[string]string{}, Categories: []string{}, Entries: []backupimport.BackupManga{}}

	var roots []model.RootFolder
	if err := db.NewSelect().Model(&roots).Order("id").Scan(ctx); err != nil {
		return nil, err
	}
	libraries, listed := map[int64]string{}, map[string]bool{}
	for i := range roots {
		name := LibraryName(&roots[i])
		libraries[roots[i].ID] = name
		if !listed[name] {
			listed[name] = true
			b.Categories = append(b.Categories, name)
		}
	}
	var tags []model.Tag
	if err := db.NewSelect().Model(&tags).Scan(ctx); err != nil {
		return nil, err
	}
	labels := map[int64]string{}
	for _, t := range tags {
		labels[t.ID] = t.Label
	}
	reads, err := readProgress(ctx, db)
	if err != nil {
		return nil, err
	}
	var links []model.SeriesSource
	if err := db.NewSelect().Model(&links).Where("enabled = ?", true).Order("priority", "id").Scan(ctx); err != nil {
		return nil, err
	}
	sources := map[int64][]backupimport.MangarrSource{}
	for _, l := range links {
		b.Sources[l.SourceID] = l.SourceName
		sources[l.SeriesID] = append(sources[l.SeriesID],
			backupimport.MangarrSource{SourceID: l.SourceID, Name: l.SourceName, Lang: l.Lang, URL: l.MangaURL, Title: l.Title})
	}

	var all []model.Series
	if err := db.NewSelect().Model(&all).Where("preview = ?", false).Order("sort_title", "id").Scan(ctx); err != nil {
		return nil, err
	}
	readers := map[string]bool{}
	// chapters are read a few titles at a time: there can be very many
	for start := 0; start < len(all); start += 200 {
		part := all[start:min(start+200, len(all))]
		ids := make([]int64, len(part))
		for i := range part {
			ids[i] = part[i].ID
		}
		chapters, err := titleChapters(ctx, db, ids)
		if err != nil {
			return nil, err
		}
		for i := range part {
			e := title(&part[i], libraries[part[i].RootFolderID], sources[part[i].ID], labels)
			titleID := readstate.TitleID(&part[i])
			for _, c := range chapters[part[i].ID] {
				for _, r := range reads[progress{titleID, c.Mangarr.Key}] {
					readers[r.Reader] = true
					read := r.MangarrRead
					if r.chapterID != c.Mangarr.ID {
						read.Page = 0 // a page of another edition
					}
					if !read.Read && read.Page == 0 {
						continue
					}
					c.Mangarr.Reads = append(c.Mangarr.Reads, read)
					c.Read = c.Read || read.Read
					if !read.Read {
						c.LastPageRead = max(c.LastPageRead, read.Page-1)
					}
					if read.At != nil && (c.ReadAt == nil || read.At.After(*c.ReadAt)) {
						c.ReadAt = read.At
					}
				}
				e.Chapters = append(e.Chapters, c)
			}
			b.Entries = append(b.Entries, e)
		}
	}
	for name := range readers {
		b.Readers = append(b.Readers, name)
	}
	sort.Strings(b.Readers)
	return b, nil
}

func title(ser *model.Series, library string, sources []backupimport.MangarrSource, labels map[int64]string) backupimport.BackupManga {
	m := ser.Metadata
	e := backupimport.BackupManga{Title: ser.Title, AltTitles: m.AltTitles, Description: m.Description, Genres: m.Genres, Status: ser.Status,
		ThumbnailURL: m.CoverURL, Favorite: true, AddedAt: ser.AddedAt, Categories: []string{library}, Trackers: map[string]string{},
		ExcludedScanlators: ser.BlockedScanlators, Lang: ser.Language,
		Mangarr: &backupimport.MangarrTitle{Library: library, Language: ser.Language, ReadingDirection: ser.ReadingDirection,
			Monitored: ser.Monitored, MonitorNew: ser.MonitorNew, Sources: sources}}
	if e.Mangarr.Sources == nil {
		e.Mangarr.Sources = []backupimport.MangarrSource{}
	}
	for k, v := range m.ExternalIDs {
		if v != "" {
			e.Trackers[k] = v
		}
	}
	if len(m.Authors) > 0 {
		e.Author = m.Authors[0]
	}
	if len(m.Artists) > 0 {
		e.Artist = m.Artists[0]
	}
	for _, id := range ser.Tags {
		if l := labels[id]; l != "" {
			e.Mangarr.Tags = append(e.Mangarr.Tags, l)
		}
	}
	if len(sources) > 0 {
		e.SourceID, e.SourceName, e.URL = sources[0].SourceID, sources[0].Name, sources[0].URL
	}
	return e
}

func titleChapters(ctx context.Context, db bun.IDB, seriesIDs []int64) (map[int64][]backupimport.BackupChapter, error) {
	var files []model.ChapterFile
	if err := db.NewSelect().Model(&files).Where("series_id IN (?)", bun.List(seriesIDs)).Scan(ctx); err != nil {
		return nil, err
	}
	byChapter := map[int64]*backupimport.MangarrFile{}
	for i := range files {
		byChapter[files[i].ChapterID] = File(&files[i])
	}
	var chapters []model.Chapter
	if err := db.NewSelect().Model(&chapters).Where("series_id IN (?)", bun.List(seriesIDs)).Order("number_sort").Scan(ctx); err != nil {
		return nil, err
	}
	out := map[int64][]backupimport.BackupChapter{}
	for _, c := range chapters {
		out[c.SeriesID] = append(out[c.SeriesID], backupimport.BackupChapter{Name: c.Title, Number: c.NumberSort,
			Mangarr: &backupimport.MangarrChapter{ID: c.ID, Key: c.NumberKey, Volume: c.Volume, Monitored: c.Monitored,
				Cleaned: c.State == model.ChapterCleaned, ReleaseDate: c.ReleaseDate, File: byChapter[c.ID]}})
	}
	return out, nil
}

// File describes a chapter file for another server.
func File(f *model.ChapterFile) *backupimport.MangarrFile {
	return &backupimport.MangarrFile{Size: f.Size, SHA256: f.SHA256, Pages: f.PageCount, AvgWidth: f.AvgWidth, Format: f.Format,
		Scanlator: f.Scanlator, SourceName: f.SourceName, SourcePages: f.SourcePages, Upscaled: f.Upscaled, UpscaleModel: f.UpscaleModel,
		SizeBefore: f.SizeBefore, SizeOriginal: f.SizeOriginal, ProcessParams: f.ProcessParams}
}

type readerProgress struct {
	backupimport.MangarrRead
	chapterID int64
}

func readProgress(ctx context.Context, db bun.IDB) (map[progress][]readerProgress, error) {
	var users []model.User
	if err := db.NewSelect().Model(&users).Column("id", "username").Scan(ctx); err != nil {
		return nil, err
	}
	names := map[int64]string{}
	for _, u := range users {
		names[u.ID] = u.Username
	}
	var states []model.TitleReadState
	if err := db.NewSelect().Model(&states).Order("user_id").Scan(ctx); err != nil {
		return nil, err
	}
	out := map[progress][]readerProgress{}
	for _, st := range states {
		name := names[st.UserID]
		if name == "" || (!st.Completed && st.Page <= 0) {
			continue
		}
		k := progress{st.TitleID, st.NumberKey}
		out[k] = append(out[k], readerProgress{MangarrRead: backupimport.MangarrRead{Reader: name, Read: st.Completed, Page: st.Page, At: st.ReadAt},
			chapterID: st.ChapterID})
	}
	return out, nil
}
