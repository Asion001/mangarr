// Package comparing runs upscale models on the same few pages, one after
// another and on its own: whoever asked can leave and look at the pictures
// later, from any device. A comparison is a folder with its pages and a
// run.json, so it outlives a restart, which carries on where it stopped.
package comparing

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"
)

// Keep is how many finished comparisons stay; the oldest go first.
const Keep = 10

// States of a model in a comparison.
const (
	Waiting = "waiting"
	Offline = "offline" // waiting for the machine it should run on
	Running = "running"
	Done    = "done"
	Failed  = "failed"
	Stopped = "stopped"
)

// ComparedPage is one of the pages compared.
type ComparedPage struct {
	Index  int    `json:"index" doc:"Its place in the chapter, from 0"`
	Width  int    `json:"width"`
	Height int    `json:"height"`
	Format string `json:"format"`
	// File is the picture, inside the comparison's folder.
	File string `json:"-"`
}

// ComparedPicture is a page as a model made it.
type ComparedPicture struct {
	Width  int    `json:"width"`
	Height int    `json:"height"`
	File   string `json:"-"`
}

// ComparedModel is how one model did.
type ComparedModel struct {
	Model   string  `json:"model"`
	State   string  `json:"state" enum:"waiting,offline,running,done,failed,stopped"`
	Error   string  `json:"error,omitempty"`
	Seconds float64 `json:"seconds" doc:"Time the model worked, without waiting for a worker"`
	// Busy: an upscaler had other work at the same time.
	Busy  bool              `json:"busy"`
	Pages []ComparedPicture `json:"pages"`
}

// Comparison is a run of several models.
type Comparison struct {
	ID        string    `json:"id"`
	CreatedAt time.Time `json:"createdAt"`
	// Running: some model isn't finished yet.
	Running bool `json:"running"`
	// Queued: an entry of the processing queue runs it (see RunQueued);
	// otherwise it runs on its own, as for a file whose title is gone.
	Queued      bool            `json:"queued"`
	SeriesTitle string          `json:"seriesTitle"`
	Chapter     string          `json:"chapter"`
	ChapterID   int64           `json:"chapterId,omitempty"`
	RecycledID  int64           `json:"recycledId,omitempty"`
	Target      int64           `json:"target"`
	Noise       int             `json:"noise"`
	Pages       []ComparedPage  `json:"pages"`
	Results     []ComparedModel `json:"results"`
}

func (c *Comparison) unfinished() int {
	return slices.IndexFunc(c.Results, func(r ComparedModel) bool {
		return r.State == Waiting || r.State == Offline || r.State == Running
	})
}

func (c *Comparison) clone() Comparison {
	out := *c
	out.Running = c.unfinished() >= 0
	out.Pages = append([]ComparedPage{}, c.Pages...)
	out.Results = make([]ComparedModel, len(c.Results))
	for i, r := range c.Results {
		r.Pages = append([]ComparedPicture{}, r.Pages...)
		out.Results[i] = r
	}
	return out
}

// Outcome is what running one model gave; its files are in the folder asked for.
type Outcome struct {
	Pages   []ComparedPicture
	Seconds float64
	Busy    bool
}

// ErrOffline: the machine that should run the model isn't there right now.
var ErrOffline = errors.New("the upscaler is offline")

// ErrNotFound: there is no such comparison (any more).
var ErrNotFound = errors.New("no such comparison")

// RunFunc runs one model on the comparison's pages and leaves the pictures
// in dir; files are full paths, both ways.
type RunFunc func(ctx context.Context, c Comparison, name, dir string) (Outcome, error)

// Service keeps the comparisons and runs them: for an entry of the
// processing queue, or one at a time on its own.
type Service struct {
	Dir string
	Run RunFunc
	// Ready says whether a model could run now: nil, ErrOffline while its
	// machine is away, or why it never will.
	Ready func(ctx context.Context, c Comparison, name string) error
	Log   *slog.Logger
	// Changed is told whenever a comparison changes.
	Changed func()
	// Alive says whether the queue entry of a comparison is still there, and
	// Unqueue takes it out (both only for those with Queued).
	Alive   func(ctx context.Context, id string) bool
	Unqueue func(id string)
	// Patience is how long a model waits for an offline machine, looked for
	// every Retry.
	Patience, Retry time.Duration

	mu      sync.Mutex
	list    []*Comparison                 // oldest first
	cancels map[string]context.CancelFunc // of those running now
	wake    chan struct{}
}

func New(dir string) *Service {
	return &Service{Dir: dir, Patience: 30 * time.Minute, Retry: 15 * time.Second, wake: make(chan struct{}, 1), cancels: map[string]context.CancelFunc{}}
}

// stored: files are kept apart from the API's shape, which doesn't show them.
type stored struct {
	Comparison
	PageFiles   []string   `json:"pageFiles"`
	ResultFiles [][]string `json:"resultFiles"`
}

func (s *Service) save(c *Comparison) {
	st := stored{Comparison: c.clone()}
	for _, p := range c.Pages {
		st.PageFiles = append(st.PageFiles, p.File)
	}
	for _, r := range c.Results {
		files := []string{}
		for _, p := range r.Pages {
			files = append(files, p.File)
		}
		st.ResultFiles = append(st.ResultFiles, files)
	}
	data, err := json.Marshal(st)
	if err == nil {
		path := filepath.Join(s.Dir, c.ID, "run.json")
		if err = os.WriteFile(path+".tmp", data, 0o664); err == nil {
			err = os.Rename(path+".tmp", path)
		}
	}
	if err != nil {
		s.Log.Warn("could not save a comparison of models", "id", c.ID, "err", err)
	}
}

func (s *Service) load(id string) (*Comparison, error) {
	data, err := os.ReadFile(filepath.Join(s.Dir, id, "run.json"))
	if err != nil {
		return nil, err
	}
	var st stored
	if err := json.Unmarshal(data, &st); err != nil {
		return nil, err
	}
	if st.ID != id || len(st.PageFiles) != len(st.Pages) || len(st.ResultFiles) != len(st.Results) {
		return nil, errors.New("run.json doesn't fit its folder")
	}
	c := st.Comparison
	for i := range c.Pages {
		c.Pages[i].File = st.PageFiles[i]
	}
	for i := range c.Results {
		if len(st.ResultFiles[i]) != len(c.Results[i].Pages) {
			return nil, errors.New("run.json doesn't fit its pictures")
		}
		for j := range c.Results[i].Pages {
			c.Results[i].Pages[j].File = st.ResultFiles[i][j]
		}
	}
	return &c, nil
}

// Start reads the comparisons kept and runs those that aren't finished.
func (s *Service) Start(ctx context.Context) error {
	entries, err := os.ReadDir(s.Dir)
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	s.mu.Lock()
	for _, e := range entries {
		if !e.IsDir() || !validID.MatchString(e.Name()) {
			continue
		}
		c, err := s.load(e.Name())
		if err != nil { // cut off while it was made
			s.Log.Info("removing a comparison of models that can't be read", "id", e.Name(), "err", err)
			_ = os.RemoveAll(filepath.Join(s.Dir, e.Name()))
			continue
		}
		for i := range c.Results {
			if c.Results[i].State == Running || c.Results[i].State == Offline {
				c.Results[i].State = Waiting
			}
		}
		s.list = append(s.list, c)
	}
	slices.SortFunc(s.list, func(a, b *Comparison) int { return a.CreatedAt.Compare(b.CreatedAt) })
	s.mu.Unlock()
	go s.loop(ctx)
	return nil
}

var validID = regexp.MustCompile(`^[0-9a-f]{16}$`)

// Folder is where the pages of a new comparison go before Add.
func (s *Service) Folder(id string) (string, error) {
	if !validID.MatchString(id) {
		return "", ErrNotFound
	}
	dir := filepath.Join(s.Dir, id)
	return dir, os.MkdirAll(dir, 0o775)
}

// Add queues a comparison whose page files are already in its Folder.
func (s *Service) Add(c Comparison, models []string) Comparison {
	c.CreatedAt = time.Now().UTC()
	c.Results = nil
	for _, m := range models {
		c.Results = append(c.Results, ComparedModel{Model: m, State: Waiting})
	}
	s.mu.Lock()
	s.save(&c)
	s.list = append(s.list, &c)
	finished := 0
	for i := len(s.list) - 1; i >= 0; i-- {
		if old := s.list[i]; old.unfinished() < 0 {
			if finished++; finished >= Keep {
				_ = os.RemoveAll(filepath.Join(s.Dir, old.ID))
				s.list = slices.Delete(s.list, i, i+1)
			}
		}
	}
	out := c.clone()
	s.mu.Unlock()
	s.signal()
	s.Changed()
	return out
}

func (s *Service) signal() {
	select {
	case s.wake <- struct{}{}:
	default:
	}
}

// List is every comparison kept, newest first.
func (s *Service) List() []Comparison {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := make([]Comparison, 0, len(s.list))
	for i := len(s.list) - 1; i >= 0; i-- {
		out = append(out, s.list[i].clone())
	}
	return out
}

func (s *Service) find(id string) *Comparison {
	i := slices.IndexFunc(s.list, func(c *Comparison) bool { return c.ID == id })
	if i < 0 {
		return nil
	}
	return s.list[i]
}

func (s *Service) Get(id string) (Comparison, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if c := s.find(id); c != nil {
		return c.clone(), nil
	}
	return Comparison{}, ErrNotFound
}

// File is the path of a page's picture: the original with model "", or as
// the model made it.
func (s *Service) File(id, name string, page int) (string, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	c := s.find(id)
	if c == nil || page < 0 || page >= len(c.Pages) {
		return "", ErrNotFound
	}
	if name == "" {
		return filepath.Join(s.Dir, id, c.Pages[page].File), nil
	}
	for _, r := range c.Results {
		if r.Model == name && page < len(r.Pages) {
			return filepath.Join(s.Dir, id, r.Pages[page].File), nil
		}
	}
	return "", ErrNotFound
}

// Stop ends a comparison; the models that are done keep their pictures.
func (s *Service) Stop(id string) error {
	s.mu.Lock()
	c := s.find(id)
	if c == nil {
		s.mu.Unlock()
		return ErrNotFound
	}
	s.stop(c)
	s.save(c)
	s.mu.Unlock()
	s.unqueue(c)
	s.Changed()
	return nil
}

func (s *Service) unqueue(c *Comparison) {
	if c.Queued && s.Unqueue != nil {
		s.Unqueue(c.ID)
	}
}

// Dropped ends a comparison whose queue entry was removed.
func (s *Service) Dropped(id string) {
	s.mu.Lock()
	c := s.find(id)
	ended := c != nil && c.unfinished() >= 0
	if ended {
		s.stop(c)
		s.save(c)
	}
	s.mu.Unlock()
	if ended {
		s.Changed()
	}
}

// lost ends the comparisons whose queue entry went without a word, with its
// title say.
func (s *Service) lost(ctx context.Context) {
	if s.Alive == nil {
		return
	}
	s.mu.Lock()
	var ids []string
	for _, c := range s.list {
		if c.Queued && c.unfinished() >= 0 && time.Since(c.CreatedAt) > time.Minute {
			ids = append(ids, c.ID)
		}
	}
	s.mu.Unlock()
	for _, id := range ids {
		if !s.Alive(ctx, id) {
			s.Dropped(id)
		}
	}
}

func (s *Service) stop(c *Comparison) {
	for i := range c.Results {
		switch c.Results[i].State {
		case Waiting, Offline, Running:
			c.Results[i].State = Stopped
		}
	}
	if cancel := s.cancels[c.ID]; cancel != nil {
		cancel()
	}
}

// Delete stops a comparison and removes it with its pictures.
func (s *Service) Delete(id string) error {
	s.mu.Lock()
	c := s.find(id)
	if c == nil {
		s.mu.Unlock()
		return ErrNotFound
	}
	s.stop(c)
	s.list = slices.DeleteFunc(s.list, func(o *Comparison) bool { return o == c })
	err := os.RemoveAll(filepath.Join(s.Dir, id))
	s.mu.Unlock()
	s.unqueue(c)
	s.Changed()
	return err
}

func (s *Service) loop(ctx context.Context) {
	look := time.NewTicker(time.Minute)
	defer look.Stop()
	for ctx.Err() == nil {
		if s.next(ctx) {
			continue
		}
		select {
		case <-ctx.Done():
		case <-s.wake:
		case <-look.C:
			s.lost(ctx)
		}
	}
}

// next runs one model of the oldest comparison that runs on its own and
// isn't finished, and reports whether there was one.
func (s *Service) next(ctx context.Context) bool {
	s.mu.Lock()
	for _, c := range s.list {
		if n := c.unfinished(); n >= 0 && !c.Queued {
			s.runModel(ctx, c, n)
			return true
		}
	}
	s.mu.Unlock()
	return false
}

// RunQueued runs the models of a comparison that are left, for its entry in
// the queue, and reports after each how many are done. Stopped with ctx, the
// model it was on runs again next time.
func (s *Service) RunQueued(ctx context.Context, id string, done func(models, total int)) error {
	for ctx.Err() == nil {
		s.mu.Lock()
		c := s.find(id)
		if c == nil {
			s.mu.Unlock()
			return ErrNotFound
		}
		n := c.unfinished()
		if n < 0 {
			s.mu.Unlock()
			return nil
		}
		total := len(c.Results)
		s.mu.Unlock()
		done(n, total)
		s.mu.Lock()
		if c.Results[n].State == Stopped {
			s.mu.Unlock()
			return nil
		}
		s.runModel(ctx, c, n)
	}
	return ctx.Err()
}

// runModel runs model n of c and keeps what came of it. s.mu is held when
// it is called, and not any more when it returns.
func (s *Service) runModel(ctx context.Context, c *Comparison, n int) {
	c.Results[n].State = Running
	rctx, cancel := context.WithCancel(ctx)
	defer cancel()
	s.cancels[c.ID] = cancel
	s.save(c)
	snap := c.clone()
	s.mu.Unlock()
	s.Changed()

	for i := range snap.Pages {
		snap.Pages[i].File = filepath.Join(s.Dir, snap.ID, snap.Pages[i].File)
	}
	name := snap.Results[n].Model
	dir := filepath.Join(s.Dir, snap.ID, fmt.Sprintf("m%d", n))
	out, err := s.attempt(rctx, c, n, snap, name, dir)

	s.mu.Lock()
	delete(s.cancels, c.ID)
	r := &c.Results[n]
	kept := s.find(c.ID) == c
	switch {
	case !kept: // deleted meanwhile
		_ = os.RemoveAll(filepath.Join(s.Dir, snap.ID))
	case r.State == Stopped:
		_ = os.RemoveAll(dir)
	case ctx.Err() != nil:
		r.State = Waiting // paused, or the server stops: it runs again later
	case err != nil:
		r.State, r.Error = Failed, err.Error()
		_ = os.RemoveAll(dir)
	default:
		r.State, r.Seconds, r.Busy, r.Pages = Done, out.Seconds, out.Busy, out.Pages
		for i := range r.Pages {
			if rel, err := filepath.Rel(filepath.Join(s.Dir, snap.ID), r.Pages[i].File); err == nil {
				r.Pages[i].File = filepath.ToSlash(rel)
			}
		}
	}
	if kept {
		s.save(c)
	}
	s.mu.Unlock()
	if err != nil && ctx.Err() == nil && rctx.Err() == nil {
		s.Log.Warn("a model of a comparison failed", "model", name, "err", err)
	}
	s.Changed()
}

// attempt runs a model once its machine is there, and again when that goes
// away meanwhile.
func (s *Service) attempt(ctx context.Context, c *Comparison, n int, snap Comparison, name, dir string) (out Outcome, err error) {
	defer func() {
		if r := recover(); r != nil {
			err = fmt.Errorf("panic: %v", r)
		}
	}()
	until := time.Now().Add(s.Patience)
	for {
		if err = s.Ready(ctx, snap, name); err == nil {
			s.state(ctx, c, n, Running)
			_ = os.RemoveAll(dir)
			if err = os.MkdirAll(dir, 0o775); err != nil {
				return out, err
			}
			out, err = s.Run(ctx, snap, name, dir)
			if err == nil && len(out.Pages) != len(snap.Pages) {
				return out, fmt.Errorf("the upscaler returned %d of %d pages", len(out.Pages), len(snap.Pages))
			}
			if err == nil || !errors.Is(s.Ready(ctx, snap, name), ErrOffline) {
				return out, err
			}
		} else if !errors.Is(err, ErrOffline) {
			return out, err
		}
		if time.Now().After(until) {
			return out, err
		}
		s.state(ctx, c, n, Offline)
		select {
		case <-ctx.Done():
			return out, ctx.Err()
		case <-time.After(s.Retry):
		}
	}
}

func (s *Service) state(ctx context.Context, c *Comparison, n int, state string) {
	s.mu.Lock()
	changed := ctx.Err() == nil && c.Results[n].State != state && c.Results[n].State != Stopped
	if changed {
		c.Results[n].State = state
	}
	s.mu.Unlock()
	if changed {
		s.Changed()
	}
}

// SafeName is a page's file name without any folder in it.
func SafeName(i int, format string) string {
	return fmt.Sprintf("%d.%s", i, strings.ToLower(regexp.MustCompile(`[^a-zA-Z0-9]`).ReplaceAllString(format, "")))
}
