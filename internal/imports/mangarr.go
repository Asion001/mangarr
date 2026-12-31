package imports

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"

	"github.com/uptrace/bun"

	"github.com/Asion001/mangarr/internal/backupimport"
	"github.com/Asion001/mangarr/internal/metadataagg"
	"github.com/Asion001/mangarr/internal/model"
	"github.com/Asion001/mangarr/internal/readstate"
	"github.com/Asion001/mangarr/internal/series"
)

// ErrDisconnected is returned when chapter files are to be copied but the
// other server's API key isn't known (a file was imported, or the key was
// dropped after everything was copied).
var ErrDisconnected = errors.New("connect to the other server to copy its chapter files, or choose to download them")

// CreateFromMangarr reads the library of another Mangarr server and stores
// it as an import. The key is kept to copy the chapter files later.
func (s *Service) CreateFromMangarr(ctx context.Context, address, key string) (*model.Import, error) {
	r, err := newRemote(address, key)
	if err != nil {
		return nil, err
	}
	b, err := s.remoteLibrary(ctx, r)
	if err != nil {
		return nil, err
	}
	return s.create(ctx, r.host(), b, nil, func(imp *model.Import) {
		imp.RemoteURL, imp.RemoteKey = r.base.String(), r.key
		s.mangarrOptions(ctx, imp, b)
	})
}

// CreateFromLibraryFile stores the library in a library file, or in a full
// backup of another server, as an import.
func (s *Service) CreateFromLibraryFile(ctx context.Context, fileName, path string) (*model.Import, error) {
	b, err := s.ReadLibrary(ctx, path)
	if err != nil {
		return nil, &ParseError{err}
	}
	return s.create(ctx, fileName, b, nil, func(imp *model.Import) { s.mangarrOptions(ctx, imp, b) })
}

// mangarrOptions sets up an import of another Mangarr server: as it is
// there, as far as this server has the same libraries and readers.
func (s *Service) mangarrOptions(ctx context.Context, imp *model.Import, b *backupimport.Backup) {
	imp.Info.Readers = b.Readers
	imp.Info.ReadChapters = map[string]int{}
	for _, e := range b.Entries {
		for _, c := range e.Chapters {
			if c.Mangarr == nil {
				continue
			}
			for _, r := range c.Mangarr.Reads {
				if r.Read {
					imp.Info.ReadChapters[r.Reader]++
				}
			}
		}
		n, size := e.Files()
		imp.Info.Files += n
		imp.Info.FilesSize += size
	}
	o := &imp.Options
	o.OnlyFavorites, o.FindByTitle = false, false
	o.Monitor, o.MonitorNew = model.MonitorKeep, model.MonitorAll
	o.Chapters = model.ChaptersDownload
	if imp.RemoteKey != "" {
		o.Chapters = model.ChaptersCopy
	}

	var roots []model.RootFolder
	_ = s.DB.NewSelect().Model(&roots).Order("id").Scan(ctx)
	o.Categories = map[string]model.ImportCategory{}
	for _, name := range imp.Info.Categories {
		for _, rf := range roots {
			if strings.EqualFold(rf.Name, name) {
				o.Categories[name] = model.ImportCategory{RootFolderID: rf.ID}
				break
			}
		}
	}

	var users []model.User
	_ = s.DB.NewSelect().Model(&users).Column("id", "username").Scan(ctx)
	o.Readers = map[string]int64{}
	for _, name := range b.Readers {
		for _, u := range users {
			if strings.EqualFold(u.Username, name) {
				o.Readers[name] = u.ID
			}
		}
	}
	if len(b.Readers) == 1 && len(o.Readers) == 0 && o.UserID != 0 {
		o.Readers[b.Readers[0]] = o.UserID // one reader there: whoever imports
	}
}

// setMangarrOptions saves the options of a Mangarr import. What happens to
// the chapters decides which titles can be imported at all.
func (s *Service) setMangarrOptions(ctx context.Context, imp *model.Import, opts model.ImportOptions) (*model.Import, error) {
	before := imp.Options
	imp.Options, imp.UpdatedAt = opts, time.Now().UTC()
	var entries []model.ImportEntry
	if err := s.DB.NewSelect().Model(&entries).Where("import_id = ? AND state NOT IN (?)", imp.ID,
		bun.List([]string{model.EntryImported, model.EntryPending})).Scan(ctx); err != nil {
		return nil, err
	}
	err := s.DB.RunInTx(ctx, nil, func(ctx context.Context, tx bun.Tx) error {
		if _, err := tx.NewUpdate().Model(imp).Column("options", "updated_at").WherePK().Exec(ctx); err != nil {
			return err
		}
		for i := range entries {
			e := &entries[i]
			state, message, selected := e.State, e.Message, e.Selected
			if e.State != model.EntryFailed {
				mangarrState(e, opts)
			}
			importable := e.State == model.EntryReady || e.State == model.EntryLibrary || e.State == model.EntryFailed
			e.Selected = importable && selectedByDefault(e.Data, opts)
			// what someone chose by hand stays, unless the title's library was
			// let in or left out, or the choice about the chapters changed
			// whether it can be imported
			if state == e.State && selectedByDefault(e.Data, opts) == selectedByDefault(e.Data, before) {
				e.Selected = importable && selected
			}
			if e.State == state && e.Message == message && e.Selected == selected {
				continue
			}
			if _, err := tx.NewUpdate().Model(e).Column("state", "message", "selected").WherePK().Exec(ctx); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	s.Bus.Changed("import", "updated", imp.ID)
	return imp, nil
}

// editionKey tells a title's editions in several languages apart: they share
// the ids at metadata providers.
func editionKey(provider, id, lang string) string {
	return provider + ":" + id + "|" + strings.ToLower(strings.TrimSpace(lang))
}

// editionKeys are a title's keys, leaving out providers whose ids aren't
// one per title (like series.findByExternal).
func editionKeys(d backupimport.BackupManga) []string {
	var out []string
	for p, id := range d.Trackers {
		if p != backupimport.TrackerMAL && id != "" {
			out = append(out, editionKey(p, id, d.Mangarr.Language))
		}
	}
	slices.Sort(out)
	return out
}

// mapMangarr finds a title's sources here (the catalogs have the same ids on
// every server) and whether the title is here already.
func (m *mapper) mapMangarr(ctx context.Context, e *model.ImportEntry) {
	t := e.Data.Mangarr
	manual := e.Source != nil && e.Source.How == model.MatchManual
	if !manual {
		e.Source = nil
	}
	if e.Metadata != nil && e.Metadata.How != model.MatchManual {
		e.Metadata = nil
	}
	e.Extension, e.Message, e.SeriesID = nil, "", nil
	for i := range t.Sources {
		src := &t.Sources[i]
		src.ModuleID = 0
		if cs := m.byID[src.SourceID]; len(cs) > 0 {
			src.ModuleID = cs[0].ModuleID
			if e.Source == nil {
				e.Source = m.source(cs[0], e.Data, src.URL, model.MatchExact)
			}
			if id, ok := m.links[linkKey{src.ModuleID, src.SourceID, src.URL}]; ok && e.SeriesID == nil && strings.EqualFold(m.langOf[id], t.Language) {
				e.SeriesID = &id
			}
		}
	}
	if e.Source == nil {
		for _, src := range t.Sources {
			if e.Extension = m.findExtension(src.Name, src.Lang); e.Extension != nil {
				break
			}
		}
		if m.opts.FindByTitle && e.Extension == nil {
			m.findByTitle(ctx, e)
		}
	}
	for _, k := range editionKeys(e.Data) {
		if id, ok := m.byExternal[k]; ok && e.SeriesID == nil {
			e.SeriesID = &id
		}
	}
	if e.SeriesID == nil && m.opts.MatchMetadata && e.Metadata == nil && len(e.Data.Trackers) > 0 {
		e.Metadata = m.matchMetadata(ctx, e.Data, e.Source)
	}
	mangarrState(e, m.opts)
	e.Selected = selectedByDefault(e.Data, m.opts) && (e.State == model.EntryReady || e.State == model.EntryLibrary)
}

// mangarrState says whether a mapped title can be imported: a title without
// a source here can when its chapter files are copied.
func mangarrState(e *model.ImportEntry, opts model.ImportOptions) {
	files, _ := e.Data.Files()
	copied := opts.Chapters == model.ChaptersCopy && files > 0
	unsure := e.Source != nil && e.Source.How == model.MatchTitle
	switch {
	case e.SeriesID != nil:
		e.State, e.Message = model.EntryLibrary, "already in the library: only what is missing here is added"
	case e.Source != nil && !unsure:
		e.State, e.Message = model.EntryReady, ""
	case unsure:
		e.State, e.Message = model.EntryReview, fmt.Sprintf("best title match is %.0f%%; check it or pick another", e.Source.Score*100)
	case copied && e.Extension != nil:
		e.State, e.Message = model.EntryReady, "its chapters are copied; for new ones, install the "+e.Extension.Name+" extension and link it"
	case copied:
		e.State, e.Message = model.EntryReady, "its chapters are copied; for new ones, link a source: none of its sources is here"
	case e.Extension != nil:
		e.State, e.Message = model.EntryExtension, "install the "+e.Extension.Name+" extension"
	default:
		e.State, e.Message = model.EntryReview, "none of its sources is here; pick a source"
	}
}

// mangarrLinks are the sources to link: the matched or picked one first.
func mangarrLinks(e *model.ImportEntry) []model.ImportSource {
	var out []model.ImportSource
	add := func(src model.ImportSource) {
		for _, h := range out {
			if h.ModuleID == src.ModuleID && h.SourceID == src.SourceID && h.URL == src.URL {
				return
			}
		}
		out = append(out, src)
	}
	if e.Source != nil {
		add(*e.Source)
	}
	for _, src := range e.Data.Mangarr.Sources {
		if src.ModuleID != 0 {
			add(model.ImportSource{ModuleID: src.ModuleID, SourceID: src.SourceID, SourceName: src.Name, Lang: src.Lang, URL: src.URL,
				Title: firstNonEmpty(src.Title, e.Data.Title)})
		}
	}
	return out
}

func sourceLink(src model.ImportSource) series.SourceLink {
	return series.SourceLink{ModuleID: src.ModuleID, SourceID: src.SourceID, URL: src.URL, Title: src.Title, SourceName: src.SourceName, Lang: src.Lang}
}

// runMangarr adds (or merges) one title of another Mangarr server.
func (s *Service) runMangarr(ctx context.Context, imp *model.Import, e *model.ImportEntry, tags, added map[string]int64) (bool, int, error) {
	d, opts := e.Data, imp.Options
	links := mangarrLinks(e)
	files, _ := d.Files()
	if len(links) == 0 && (opts.Chapters != model.ChaptersCopy || files == 0) {
		return false, 0, errors.New("no source picked")
	}
	var target int64
	if e.SeriesID != nil {
		target = *e.SeriesID
	}
	keys := editionKeys(d)
	for _, k := range keys {
		if target == 0 {
			target = added[k]
		}
	}
	merged := target != 0
	if !merged {
		ser, err := s.addMangarr(ctx, e, links, opts, tags)
		var exists series.ExistsError
		switch {
		case errors.As(err, &exists):
			target, merged = exists.SeriesID, true
		case err != nil:
			return false, 0, err
		default:
			target = ser.ID
		}
	}
	for _, k := range keys {
		added[k] = target
	}
	e.SeriesID = &target
	// the chapters and what is copied are known before the sources are
	// asked, so no chapter is downloaded that a copy is on its way for
	downloads, err := s.mangarrChapters(ctx, imp, target, d, merged)
	if err != nil {
		return merged, 0, err
	}
	if merged {
		e.Message = "merged into an existing series"
		for _, src := range links {
			if err := s.linkMissing(ctx, target, src); err != nil {
				return true, 0, err
			}
		}
	} else if s.Sidecars != nil {
		if err := s.Sidecars(ctx, target); err != nil {
			s.Log.Warn("write the cover of an imported title", "title", d.Title, "err", err)
		}
	}
	if len(links) > 0 {
		if err := s.Sync(ctx, target); err != nil {
			e.Message = "added; its sources couldn't be read yet (" + err.Error() + ")"
		} else if len(downloads) > 0 && s.Grab != nil {
			if err := s.Grab(ctx, target, downloads); err != nil {
				e.Message = "added; its chapters couldn't be queued (" + err.Error() + ")"
			}
		}
	}
	n, err := s.mangarrProgress(ctx, opts, target, d)
	s.Bus.Changed("series", "updated", target)
	return merged, n, err
}

func (s *Service) addMangarr(ctx context.Context, e *model.ImportEntry, links []model.ImportSource, opts model.ImportOptions, tags map[string]int64) (*model.Series, error) {
	d, t := e.Data, e.Data.Mangarr
	req := series.AddRequest{Title: d.Title, RootFolderID: opts.RootFolderID, ProfileID: opts.ProfileID, Monitor: model.MonitorNone, MonitorNew: opts.MonitorNew,
		Tags: []int64{}, Language: t.Language, NoRefresh: true, MetadataLater: true, NoSource: true}
	switch t.ReadingDirection {
	case "rtl", "ltr", "vertical", "webtoon":
		req.ReadingDirection = t.ReadingDirection
	}
	if rule := opts.Categories[t.Library]; rule != (model.ImportCategory{}) {
		req.RootFolderID, req.ProfileID = firstID(rule.RootFolderID, req.RootFolderID), firstID(rule.ProfileID, req.ProfileID)
	}
	for _, src := range links {
		req.Sources = append(req.Sources, sourceLink(src))
	}
	for _, name := range t.Tags {
		if id, ok := tags[name]; ok {
			req.Tags = append(req.Tags, id)
		}
	}
	if opts.BlockScanlators {
		req.BlockedScanlators = d.ExcludedScanlators
	}
	keep := opts.Monitor == model.MonitorKeep
	if keep && (t.MonitorNew == model.MonitorAll || t.MonitorNew == model.MonitorNone) {
		req.MonitorNew = t.MonitorNew
	}
	if e.Metadata != nil {
		req.Metadata = &metadataagg.Ref{ModuleID: e.Metadata.ModuleID, Provider: e.Metadata.Provider, ID: e.Metadata.ID}
	}
	ser, err := s.Series.Add(ctx, req)
	if err != nil && req.Metadata != nil && !errors.Is(err, series.ErrExists) && strings.HasPrefix(err.Error(), "metadata:") {
		s.Log.Warn("import without metadata", "title", d.Title, "err", err)
		e.Message = "added without metadata (" + err.Error() + ")"
		req.Metadata = nil
		ser, err = s.Series.Add(ctx, req)
	}
	if err != nil {
		return nil, err
	}
	// the other server's chapters say what is monitored, not the add options
	ser.AddOptions = model.AddOptions{}
	if keep {
		ser.Monitored = t.Monitored
	}
	if len(links) == 0 && req.Metadata == nil {
		// nothing else will ever describe it
		ser.Metadata = model.SeriesMetadata{AltTitles: d.AltTitles, Description: d.Description, Genres: d.Genres, CoverURL: d.ThumbnailURL, ExternalIDs: d.Trackers}
		if d.Author != "" {
			ser.Metadata.Authors = []string{d.Author}
		}
		if d.Artist != "" {
			ser.Metadata.Artists = []string{d.Artist}
		}
		ser.Status = firstNonEmpty(d.Status, ser.Status)
	}
	_, err = s.DB.NewUpdate().Model(ser).Column("add_options", "monitored", "metadata", "status").WherePK().Exec(ctx)
	return ser, err
}

func firstID(ids ...int64) int64 {
	for _, id := range ids {
		if id != 0 {
			return id
		}
	}
	return 0
}

// linkMissing links a source to a series here unless it has it.
func (s *Service) linkMissing(ctx context.Context, seriesID int64, src model.ImportSource) error {
	n, err := s.DB.NewSelect().Model((*model.SeriesSource)(nil)).
		Where("series_id = ? AND module_id = ? AND source_id = ? AND manga_url = ?", seriesID, src.ModuleID, src.SourceID, src.URL).Count(ctx)
	if err != nil || n > 0 {
		return err
	}
	_, err = s.Series.LinkSource(ctx, seriesID, sourceLink(src))
	return err
}

// mangarrChapters creates the title's chapters here as the other server has
// them, and plans the copies of its files. It returns the chapters whose
// files are to be downloaded from the sources instead.
func (s *Service) mangarrChapters(ctx context.Context, imp *model.Import, seriesID int64, d backupimport.BackupManga, merged bool) ([]int64, error) {
	opts := imp.Options
	monitored := monitoring(opts, d)
	now := time.Now().UTC()
	var downloads []int64
	err := s.DB.RunInTx(ctx, nil, func(ctx context.Context, tx bun.Tx) error {
		var have []model.Chapter
		if err := tx.NewSelect().Model(&have).Where("series_id = ?", seriesID).Scan(ctx); err != nil {
			return err
		}
		byKey := map[string]*model.Chapter{}
		for i := range have {
			byKey[have[i].NumberKey] = &have[i]
		}
		var copies []model.ImportFile
		for _, c := range d.Chapters {
			r := c.Mangarr
			if r == nil || r.Key == "" {
				continue
			}
			ch := byKey[r.Key]
			if ch == nil {
				ch = &model.Chapter{SeriesID: seriesID, NumberKey: r.Key, NumberSort: c.Number, Volume: r.Volume, Title: c.Name, Monitored: monitored(c),
					State: model.ChapterMissing, ReleaseDate: r.ReleaseDate, FirstSeenAt: now, UpdatedAt: now}
				if r.Cleaned && r.File == nil {
					// read and removed there: not to be downloaded again here
					ch.State, ch.CleanedAt = model.ChapterCleaned, &now
				}
				if _, err := tx.NewInsert().Model(ch).Exec(ctx); err != nil {
					return err
				}
				byKey[r.Key] = ch
			} else if !merged && ch.Monitored != monitored(c) {
				// a preview of the title was here before
				ch.Monitored = monitored(c)
				if _, err := tx.NewUpdate().Model(ch).Column("monitored").WherePK().Exec(ctx); err != nil {
					return err
				}
			}
			if r.File == nil || ch.FileID != nil || ch.State == model.ChapterCleaned {
				continue
			}
			switch opts.Chapters {
			case model.ChaptersCopy:
				copies = append(copies, model.ImportFile{ImportID: imp.ID, SeriesID: seriesID, ChapterID: ch.ID, RemoteID: r.ID, Size: r.File.Size, File: *r.File,
					State: model.CopyWaiting, UpdatedAt: now})
			case model.ChaptersDownload:
				downloads = append(downloads, ch.ID)
			}
		}
		for start := 0; start < len(copies); start += 200 {
			chunk := copies[start:min(start+200, len(copies))]
			if _, err := tx.NewInsert().Model(&chunk).On("CONFLICT (import_id, chapter_id) DO UPDATE").
				Set("state = EXCLUDED.state, attempts = 0, error = '', remote_id = EXCLUDED.remote_id, size = EXCLUDED.size, file = EXCLUDED.file, updated_at = EXCLUDED.updated_at").
				Exec(ctx); err != nil {
				return err
			}
		}
		return nil
	})
	return downloads, err
}

// monitoring decides which of the other server's chapters are monitored here.
func monitoring(opts model.ImportOptions, d backupimport.BackupManga) func(backupimport.BackupChapter) bool {
	if opts.Chapters == model.ChaptersNone {
		// titles only: nothing old is downloaded until someone asks for it
		return func(backupimport.BackupChapter) bool { return false }
	}
	switch opts.Monitor {
	case model.MonitorKeep:
		return func(c backupimport.BackupChapter) bool { return c.Mangarr.Monitored }
	case model.MonitorAll:
		return func(backupimport.BackupChapter) bool { return true }
	case "unread", "":
		from, ok := d.ResumeFrom()
		return func(c backupimport.BackupChapter) bool { return !ok || c.Number >= from }
	}
	return func(backupimport.BackupChapter) bool { return false }
}

// mangarrProgress gives each reader's progress to the user picked for them.
// Progress here that is further along is kept.
func (s *Service) mangarrProgress(ctx context.Context, opts model.ImportOptions, seriesID int64, d backupimport.BackupManga) (int, error) {
	if !opts.ReadState {
		return 0, nil
	}
	names := make([]string, 0, len(opts.Readers))
	for name, id := range opts.Readers {
		if id != 0 {
			names = append(names, name)
		}
	}
	slices.Sort(names)
	total := 0
	now := time.Now().UTC()
	for _, name := range names {
		theirs := d.ForReader(name)
		if len(theirs.Chapters) == 0 {
			continue
		}
		n, err := ImportReadState(ctx, s.DB, opts.Readers[name], seriesID, theirs, now)
		total += n
		if err != nil {
			return total, fmt.Errorf("progress of %s: %w", name, err)
		}
	}
	if total == 0 {
		return 0, nil
	}
	if _, err := readstate.FinishLastPages(ctx, s.DB, seriesID, now); err != nil {
		return total, err
	}
	if opts.PushProgress && s.Push != nil {
		_ = s.Push(ctx, "RestoreProgress", map[string]any{"seriesId": seriesID})
	}
	return total, nil
}
