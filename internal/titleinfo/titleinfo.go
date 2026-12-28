// Package titleinfo finds and remembers what metadata providers say about
// titles that aren't in the library, such as Discover's popular ones.
// Providers allow few requests a minute, so titles are looked up one by one
// in the background and kept in the database.
package titleinfo

import (
	"context"
	"log/slog"
	"strings"
	"sync"
	"time"
	"unicode"

	"github.com/uptrace/bun"

	"github.com/Asion001/mangarr/internal/genres"
	"github.com/Asion001/mangarr/internal/metadataagg"
	"github.com/Asion001/mangarr/internal/model"
)

const (
	// freshFor is how long an answer is used before the title is looked up
	// again; the old one shows meanwhile.
	freshFor = 7 * 24 * time.Hour
	// keepFor is how long answers for titles nobody sees anymore are kept.
	keepFor = 30 * 24 * time.Hour
	// retryAfter is the pause after a provider failed to answer.
	retryAfter = 10 * time.Minute
	// lookupTimeout is the time one title gets, waiting for a provider's
	// rate limit included.
	lookupTimeout = 45 * time.Second
	// maxQueued is how many titles wait at most; the oldest are dropped.
	maxQueued = 300
	maxTags   = 40
)

// Title is a catalog's title to look up.
type Title struct {
	Name     string
	SourceID string
	URL      string
}

// Service looks titles up and remembers the answers.
type Service struct {
	DB  bun.IDB
	Log *slog.Logger
	// Lookup asks the providers: nil without an error when none has it.
	Lookup func(ctx context.Context, link model.SeriesSource, name string) (*metadataagg.Candidate, error)

	mu      sync.Mutex
	queue   []Title // next first
	working string  // the key being looked up
	failed  map[string]time.Time
	wake    chan struct{}
}

// New makes the service; Start begins the background lookups.
func New(db bun.IDB, agg *metadataagg.Aggregator, log *slog.Logger) *Service {
	return &Service{DB: db, Log: log, Lookup: agg.FindTitle, failed: map[string]time.Time{}, wake: make(chan struct{}, 1)}
}

// Key is a title's name without case and punctuation; empty when nothing is
// left of it.
func Key(name string) string {
	var out strings.Builder
	space := false
	for _, r := range strings.ToLower(strings.TrimSpace(name)) {
		if !unicode.IsLetter(r) && !unicode.IsNumber(r) {
			space = true
			continue
		}
		if space && out.Len() > 0 {
			out.WriteByte(' ')
		}
		space = false
		out.WriteRune(r)
	}
	return out.String()
}

// Known returns what is remembered, by Key. A nil value is a title no
// provider has; a missing one was never looked up.
func (s *Service) Known(ctx context.Context, names []string) (map[string]*model.TitleInfo, error) {
	rows, err := s.rows(ctx, names)
	if err != nil {
		return nil, err
	}
	out := make(map[string]*model.TitleInfo, len(rows))
	for key, row := range rows {
		out[key] = row.Info
	}
	return out, nil
}

func (s *Service) rows(ctx context.Context, names []string) (map[string]model.TitleLookup, error) {
	keys := make([]string, 0, len(names))
	for _, n := range names {
		if k := Key(n); k != "" {
			keys = append(keys, k)
		}
	}
	out := map[string]model.TitleLookup{}
	if len(keys) == 0 {
		return out, nil
	}
	var rows []model.TitleLookup
	if err := s.DB.NewSelect().Model(&rows).Where("title_key IN (?)", bun.List(keys)).Scan(ctx); err != nil {
		return nil, err
	}
	for _, r := range rows {
		out[r.TitleKey] = r
	}
	return out, nil
}

// Want returns what is remembered about titles, as Known, and queues the
// ones that are new or old. They go before titles wanted earlier.
func (s *Service) Want(ctx context.Context, titles []Title) (map[string]*model.TitleInfo, error) {
	names := make([]string, len(titles))
	for i, t := range titles {
		names[i] = t.Name
	}
	rows, err := s.rows(ctx, names)
	if err != nil {
		return nil, err
	}
	out := make(map[string]*model.TitleInfo, len(rows))
	for key, row := range rows {
		out[key] = row.Info
	}
	now := time.Now()
	s.mu.Lock()
	defer s.mu.Unlock()
	for key, at := range s.failed {
		if now.Sub(at) >= retryAfter {
			delete(s.failed, key)
		}
	}
	next := make([]Title, 0, len(titles)+len(s.queue))
	queued := map[string]bool{"": true, s.working: true}
	for _, t := range titles {
		key := Key(t.Name)
		row, known := rows[key]
		_, failed := s.failed[key]
		if queued[key] || failed || (known && now.Sub(row.FetchedAt) < freshFor) {
			continue
		}
		queued[key] = true
		next = append(next, t)
	}
	if len(next) == 0 {
		return out, nil
	}
	for _, t := range s.queue {
		if !queued[Key(t.Name)] {
			next = append(next, t)
		}
	}
	s.queue = next[:min(len(next), maxQueued)]
	select {
	case s.wake <- struct{}{}:
	default:
	}
	return out, nil
}

// Pending reports which titles, by Key, are waiting to be looked up.
func (s *Service) Pending() map[string]bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := make(map[string]bool, len(s.queue)+1)
	for _, t := range s.queue {
		out[Key(t.Name)] = true
	}
	if s.working != "" {
		out[s.working] = true
	}
	return out
}

// Find returns what is remembered about a title, or looks it up now. It is
// nil without an error when no provider has it.
func (s *Service) Find(ctx context.Context, t Title) (*model.TitleInfo, error) {
	key := Key(t.Name)
	if key == "" {
		return nil, nil
	}
	known, err := s.Known(ctx, []string{t.Name})
	if err != nil {
		return nil, err
	}
	if info, ok := known[key]; ok {
		return info, nil
	}
	return s.lookUp(ctx, key, t)
}

func (s *Service) lookUp(ctx context.Context, key string, t Title) (*model.TitleInfo, error) {
	c, err := s.Lookup(ctx, model.SeriesSource{SourceID: t.SourceID, MangaURL: t.URL}, t.Name)
	if err != nil {
		return nil, err
	}
	row := &model.TitleLookup{TitleKey: key, FetchedAt: time.Now().UTC()}
	if c != nil {
		tags := genres.Normalize(c.Tags)
		row.Info = &model.TitleInfo{ModuleID: c.ModuleID, Provider: c.Provider, ID: c.ID, Format: c.Format, Year: c.Year, Status: c.Status,
			Genres: genres.Normalize(c.Genres), Tags: tags[:min(len(tags), maxTags)], Adult: c.Adult, Rating: c.Rating}
	}
	_, err = s.DB.NewInsert().Model(row).On("CONFLICT (title_key) DO UPDATE").
		Set("info = EXCLUDED.info").Set("fetched_at = EXCLUDED.fetched_at").Exec(ctx)
	return row.Info, err
}

// Start looks queued titles up, one at a time, until ctx ends.
func (s *Service) Start(ctx context.Context) error {
	go func() {
		for {
			t, ok := s.next()
			if !ok {
				select {
				case <-ctx.Done():
					return
				case <-s.wake:
				}
				continue
			}
			s.work(ctx, t)
			if ctx.Err() != nil {
				return
			}
		}
	}()
	return nil
}

func (s *Service) next() (Title, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if len(s.queue) == 0 {
		return Title{}, false
	}
	t := s.queue[0]
	s.queue = s.queue[1:]
	s.working = Key(t.Name)
	return t, true
}

func (s *Service) work(ctx context.Context, t Title) {
	key := Key(t.Name)
	lctx, cancel := context.WithTimeout(ctx, lookupTimeout)
	defer cancel()
	_, err := s.lookUp(lctx, key, t)
	s.mu.Lock()
	defer s.mu.Unlock()
	s.working = ""
	if err != nil && ctx.Err() == nil {
		s.failed[key] = time.Now()
		s.Log.Debug("title lookup failed", "title", t.Name, "err", err)
	}
}

// Purge forgets titles nobody has asked about for a while.
func (s *Service) Purge(ctx context.Context) error {
	_, err := s.DB.NewDelete().Model((*model.TitleLookup)(nil)).Where("fetched_at < ?", time.Now().UTC().Add(-keepFor)).Exec(ctx)
	return err
}
