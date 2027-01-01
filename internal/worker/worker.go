// Package worker is mangarr running as a worker: it holds a key, dials the
// server, asks for tasks and does them. It listens on nothing — the server
// never connects to a worker, which is what makes a worker behind someone
// else's NAT (or on a different continent) as easy as one in the same rack.
package worker

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"runtime"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/Asion001/mangarr/internal/crash"
	"github.com/Asion001/mangarr/internal/giveway"
	"github.com/Asion001/mangarr/internal/imageenc"
	"github.com/Asion001/mangarr/internal/moodscore"
	"github.com/Asion001/mangarr/internal/upscaler"
	"github.com/Asion001/mangarr/internal/workerupdate"
	"github.com/Asion001/mangarr/internal/worktasks"
)

// Config is what a worker is started with.
type Config struct {
	// ServerURL is the mangarr server, e.g. http://mangarr:8989.
	ServerURL string
	// Key is this worker's own key (mgw_...).
	Key string
	// Roles it is willing to do; the server narrows this to what it may.
	Roles []string
	// Version, Build and Commit name this build: they are shown in System →
	// Workers, and the server compares them with its own to offer updates.
	Version string
	Build   string
	Commit  string
	// Concurrent is how many tasks it takes at once (0: what the server says).
	Concurrent int
	// Prefetch is how many pages it fetches ahead of its uploads (0: what
	// the server says).
	Prefetch int
	// PageConcurrency is how many pages it fetches at a time when the server
	// leaves it to the worker (0: 4).
	PageConcurrency int
	// SharedStorage says this worker sees the server's data folder at the
	// same path, so it works on the files there instead of trading them
	// over HTTP.
	SharedStorage bool
	// Upscaler is the engine this machine upscales with (nil: it can't).
	Upscaler *upscaler.Server
	// ModelDir keeps the mood model ("" : the data folder, or the user's
	// cache).
	ModelDir string
	// NewScorer makes the mood scorer (nil: ONNX Runtime's, when this
	// build and machine have it; tests set their own).
	NewScorer func(context.Context, moodscore.Config) (moodscore.Scorer, error)
	Log       *slog.Logger
	// HTTP talks to the server; Fetch talks to the manga sites (they are
	// separate so a proxy can be put in front of one and not the other).
	HTTP  *http.Client
	Fetch *http.Client
	// Status keeps what it is doing for a status page (nil: nothing is kept).
	Status *Status
	// AutoUpdate lets it move to the server's version when the server is
	// newer (MANGARR_WORKER_AUTO_UPDATE).
	AutoUpdate bool
	// SelfUpdate says whoever runs the worker can replace its program: Run
	// then stops for an update with an *UpdateError. Without it (a
	// container) the worker only says an update is waiting.
	SelfUpdate bool
	// Skip is a build (Offer.ID) not to move to: one that was rolled back
	// here.
	Skip string
	// Retry holds off a build whose update just failed (its zip may not be
	// published yet) until RetryAt.
	Retry   string
	RetryAt time.Time
	// Connected is called after every successful hello.
	Connected func()
}

// UpdateError is what Run returns when it stopped to move to the server's
// version: it took no new work, finished what it held and said goodbye.
type UpdateError struct{ Offer workerupdate.Offer }

func (e *UpdateError) Error() string { return "stopped to update to " + e.Offer.ID() }

// Worker is the running worker.
type Worker struct {
	cfg     Config
	log     *slog.Logger
	welcome Welcome

	// concurrent and pages are the limits the server gave last: they come
	// with every lease, so a change in System → Workers applies without a
	// restart.
	concurrent atomic.Int64
	pages      atomic.Int64

	// offers is what this machine said at hello it can do; roles is the
	// part of it the server lets it do, as of the last lease. A lease asks
	// for everything offered, so a role given in System → Workers reaches a
	// running worker without a restart.
	offers []string
	roles  atomic.Pointer[[]string]

	// up is the upscaling engine on this machine (nil when it has none).
	up *upscaler.Server
	// enc re-encodes pages for the processing stage.
	enc *imageenc.Encoder

	mu   sync.Mutex
	held map[int64]bool // tasks in progress, for a clean goodbye, and whether each has high priority
	// told is the newer version already logged as waiting.
	told string

	// update is the version it stops to move to, once offered.
	update atomic.Pointer[workerupdate.Offer]

	status *Status

	// gate pauses the processing in hand while a high priority task runs.
	gate giveway.Gate

	// moods scores pages for soundtrack moods (with the moods role).
	moods moodScorer
}

// Welcome is what the server tells a worker at hello.
type Welcome struct {
	WorkerID         int64    `json:"workerId"`
	Name             string   `json:"name"`
	Roles            []string `json:"roles"`
	LeaseSeconds     int      `json:"leaseSeconds"`
	PollSeconds      int      `json:"pollSeconds"`
	Prefetch         int      `json:"prefetch"`
	Concurrent       int      `json:"concurrent"`
	PageConcurrency  int      `json:"pageConcurrency"`
	OutputChunkBytes int      `json:"outputChunkBytes"`
	ServerTime       string   `json:"serverTime"`
	// Update is the server's version when this worker should move to it.
	Update *workerupdate.Offer `json:"update,omitempty"`
	// Pauses: the server hands a full worker high priority tasks, for which
	// the others pause.
	Pauses bool `json:"pauses"`
}

// Task is one piece of work, as the server hands it over.
type Task struct {
	ID         int64          `json:"id"`
	JobID      int64          `json:"jobId"`
	Kind       string         `json:"kind"`
	Spec       map[string]any `json:"spec"`
	PagesTotal int            `json:"pagesTotal"`
	// HighPriority: the processing in hand pauses for it.
	HighPriority bool `json:"highPriority"`
	// Label names the chapter, for the status page (set from the lease).
	Label string `json:"-"`
}

// PageSpec is one page to fetch, with the request the site expects.
type PageSpec struct {
	Index   int               `json:"index"`
	Name    string            `json:"name"`
	URL     string            `json:"url"`
	Headers map[string]string `json:"headers,omitempty"`
}

// New makes a worker from its configuration.
func New(cfg Config) (*Worker, error) {
	if cfg.ServerURL == "" {
		return nil, errors.New("a worker needs the server's address (MANGARR_SERVER_URL)")
	}
	if cfg.Key == "" {
		return nil, errors.New("a worker needs its own key (MANGARR_WORKER_KEY)")
	}
	if cfg.Log == nil {
		cfg.Log = slog.Default()
	}
	if cfg.HTTP == nil {
		cfg.HTTP = &http.Client{Timeout: 10 * time.Minute}
	}
	if cfg.Fetch == nil {
		cfg.Fetch = &http.Client{Timeout: 2 * time.Minute}
	}
	cfg.ServerURL = strings.TrimRight(cfg.ServerURL, "/")
	if cfg.ModelDir == "" {
		cfg.ModelDir = defaultModelDir()
	}
	w := &Worker{cfg: cfg, log: cfg.Log, held: map[int64]bool{}, enc: imageenc.Detect(), status: cfg.Status}
	if slices.Contains(cfg.Roles, "upscale") && cfg.Upscaler != nil {
		w.up = cfg.Upscaler
	}
	return w, nil
}

// Run says hello and then takes tasks until the context ends.
func (w *Worker) Run(ctx context.Context) error {
	w.status.Set(StateStarting, nil)
	if err := w.hello(ctx); err != nil {
		if ctx.Err() != nil {
			w.status.Set(StateStopped, nil)
			return nil
		}
		w.status.Set(StateFailed, err)
		return err
	}
	w.log.Info("worker ready", "name", w.welcome.Name, "roles", w.Roles(), "server", w.cfg.ServerURL)
	var (
		wg     sync.WaitGroup
		active atomic.Int64
		freed  = make(chan struct{}, 1)
	)
	for {
		if ctx.Err() != nil {
			wg.Wait()
			w.bye()
			w.status.Set(StateStopped, nil)
			return nil
		}
		if o := w.update.Load(); o != nil {
			// take nothing new; what it holds is finished first, so an
			// update never costs a chapter
			if w.status.State() != StateUpdating {
				w.log.Info("the server runs a later build: finishing the tasks in hand, then updating",
					"build", o.ID(), "tasks", active.Load())
				w.status.Set(StateUpdating, nil)
			}
			wg.Wait()
			if ctx.Err() != nil {
				continue
			}
			w.bye()
			return &UpdateError{Offer: *o}
		}
		// a full worker still asks for high priority work, which the rest of
		// what it holds pauses for
		if active.Load() >= int64(w.taskLimit()) && (!w.welcome.Pauses || w.highHeld() >= w.taskLimit()) {
			select {
			case <-ctx.Done():
			case <-freed:
			case <-time.After(10 * time.Second):
			}
			continue
		}
		task, err := w.lease(ctx)
		if err != nil {
			if ctx.Err() != nil {
				continue
			}
			wait := 10 * time.Second
			if switchedOff(err) {
				if w.status.State() != StateOff {
					w.log.Info("switched off in System → Workers; waiting to be switched on")
				}
				w.status.Set(StateOff, nil)
				wait = offPoll
			} else {
				w.log.Warn("could not ask for work", "err", err)
				w.status.Set(StateWaiting, err)
			}
			select {
			case <-ctx.Done():
			case <-time.After(wait):
			}
			continue
		}
		switch w.status.State() {
		case StateOff:
			w.log.Info("switched on again")
			w.status.Set(StateReady, nil)
		case StateWaiting:
			w.status.Set(StateReady, nil)
		}
		if task == nil {
			continue
		}
		active.Add(1)
		wg.Add(1)
		go func(t Task) {
			defer wg.Done()
			defer func() {
				active.Add(-1)
				select {
				case freed <- struct{}{}:
				default:
				}
			}()
			w.do(ctx, t)
		}(*task)
	}
}

// Snapshot is what the worker is doing now, for a status page.
func (w *Worker) Snapshot() Snapshot { return w.status.Snapshot(w.taskLimit()) }

// taskLimit is how many tasks it takes at once: its own setting, or what the
// server said last.
func (w *Worker) taskLimit() int {
	if w.cfg.Concurrent > 0 {
		return w.cfg.Concurrent
	}
	return max(int(w.concurrent.Load()), 1)
}

// pageLimit is how many pages a download fetches at a time: what System →
// Workers says for this worker, or its own setting when that is left at 0.
func (w *Worker) pageLimit() int {
	if n := int(w.pages.Load()); n > 0 {
		return n
	}
	if w.cfg.PageConcurrency > 0 {
		return w.cfg.PageConcurrency
	}
	return 4
}

// hello announces the worker, retrying until the server answers: a worker
// that starts before its server should wait for it, not give up.
func (w *Worker) hello(ctx context.Context) error {
	info := map[string]any{"cpus": runtime.NumCPU(), worktasks.InfoProcess: true, worktasks.InfoPause: true, "sharedStorage": w.cfg.SharedStorage}
	roles := w.cfg.Roles
	var models, devices []string
	if w.up != nil {
		up := w.up.Info()
		for _, m := range up.Models {
			models = append(models, m.Name)
		}
		devices = up.Devices
		info["models"], info["devices"], info["formats"] = up.Models, up.Devices, up.Formats
		if len(up.Models) == 0 {
			// no engine on this machine: don't offer to upscale
			roles = without(roles, "upscale")
			w.up = nil
		}
	} else {
		roles = without(roles, "upscale")
	}
	// finding moods in pages needs ONNX Runtime next to the program
	if ok, why := moodscore.Available(); ok || w.cfg.NewScorer != nil {
		info[worktasks.InfoMoods] = true
	} else {
		if slices.Contains(roles, "moods") {
			w.log.Info("not offering to find moods in pages", "why", why)
		}
		roles = without(roles, "moods")
	}
	body := map[string]any{
		"version": w.cfg.Version, "build": w.cfg.Build, "commit": w.cfg.Commit, "platform": runtime.GOOS + "/" + runtime.GOARCH,
		"roles": roles,
		"info":  info,
	}
	wait := time.Second
	for {
		var out Welcome
		err := w.call(ctx, http.MethodPost, "/api/v1/worker/hello", body, &out)
		if err == nil {
			if len(out.Roles) == 0 {
				// System → Workers lets it do none of what it offers: wait
				// for that to change instead of exiting, which only makes a
				// container restart over and over
				if w.status.State() != StateIdle {
					w.log.Warn("this worker may do none of what it offers here; give it one of these roles in System → Workers, or change MANGARR_WORKER_ROLES; asking again now and then",
						"offers", roles, "asked", w.cfg.Roles)
				}
				w.status.Set(StateIdle, nil)
				select {
				case <-ctx.Done():
					return ctx.Err()
				case <-time.After(offPoll):
				}
				continue
			}
			w.welcome = out
			w.offers = roles
			w.setRoles(out.Roles)
			w.concurrent.Store(int64(out.Concurrent))
			w.pages.Store(int64(out.PageConcurrency))
			w.status.welcome(out, models, devices)
			if w.cfg.Connected != nil {
				w.cfg.Connected()
			}
			w.offered(out.Update)
			return nil
		}
		if ctx.Err() != nil {
			return ctx.Err()
		}
		if switchedOff(err) {
			// not refused, just off for now: ask again now and then
			w.log.Info("switched off in System → Workers; waiting to be switched on")
			w.status.Set(StateOff, nil)
			select {
			case <-ctx.Done():
				return ctx.Err()
			case <-time.After(offPoll):
			}
			continue
		}
		var he *httpError
		if errors.As(err, &he) && (he.Status == http.StatusUnauthorized || he.Status == http.StatusForbidden) {
			return fmt.Errorf("the server refused this worker's key: %w", err)
		}
		w.log.Warn("waiting for the server", "err", err, "retry", wait)
		w.status.Set(StateWaiting, err)
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(wait):
		}
		if wait < time.Minute {
			wait *= 2
		}
	}
}

// lease asks for one task. The call itself waits at the server for a while,
// so an idle worker makes one request every half minute or so.
func (w *Worker) lease(ctx context.Context) (*Task, error) {
	var out struct {
		Task            *Task  `json:"task"`
		Label           string `json:"label"`
		Concurrent      *int   `json:"concurrent"`
		PageConcurrency *int   `json:"pageConcurrency"`
		// Roles is what it may do now; an older server leaves it out.
		Roles *[]string `json:"roles"`
		// Update says the server moved to a newer version.
		Update *workerupdate.Offer `json:"update"`
	}
	kinds := w.offers
	if len(kinds) == 0 {
		kinds = w.welcome.Roles
	}
	body := map[string]any{"kinds": kinds}
	if w.welcome.Pauses { // an older server refuses what it doesn't know
		body["limit"] = w.cfg.Concurrent
	}
	if err := w.call(ctx, http.MethodPost, "/api/v1/worker/lease", body, &out); err != nil {
		return nil, err
	}
	if out.Roles != nil {
		if !slices.Equal(*out.Roles, w.Roles()) {
			w.log.Info("roles changed in System → Workers", "roles", *out.Roles)
		}
		w.setRoles(*out.Roles)
	}
	// an older server says nothing about limits: keep the ones from hello
	if out.Concurrent != nil {
		w.concurrent.Store(int64(*out.Concurrent))
	}
	if out.PageConcurrency != nil {
		w.pages.Store(int64(*out.PageConcurrency))
	}
	if out.Task != nil {
		out.Task.Label = out.Label
	}
	w.offered(out.Update)
	return out.Task, nil
}

// Roles is what the server lets this worker do, as of the last word from it.
func (w *Worker) Roles() []string {
	if r := w.roles.Load(); r != nil {
		return *r
	}
	return w.welcome.Roles
}

func (w *Worker) setRoles(r []string) {
	r = slices.Clone(r)
	w.roles.Store(&r)
	w.status.setRoles(r)
}

// offered takes in what the server said about its version: an update this
// worker can apply makes it stop taking work; one it can't is logged once
// and shown on the status page.
func (w *Worker) offered(o *workerupdate.Offer) {
	if o == nil {
		w.status.SetUpdate("")
		return
	}
	id := o.ID()
	w.status.SetUpdate(id)
	if w.update.Load() != nil {
		return
	}
	held := id == w.cfg.Retry && time.Now().Before(w.cfg.RetryAt)
	if w.cfg.SelfUpdate && w.cfg.AutoUpdate && o.URL != "" && id != w.cfg.Skip && !held {
		w.update.Store(o)
		return
	}
	w.mu.Lock()
	first := w.told != id
	w.told = id
	w.mu.Unlock()
	if !first {
		return
	}
	switch {
	case !w.cfg.SelfUpdate:
		w.log.Warn("the server runs a later build; update this worker's image", "build", id, "image", o.Image)
	case id == w.cfg.Skip:
		w.log.Warn("the server runs a later build, which didn't start here before; update this worker by hand", "build", id)
	case held:
		w.log.Info("the update to the server's build failed; trying again later", "build", id, "at", w.cfg.RetryAt.Format(time.Kitchen))
	case o.URL == "":
		w.log.Warn("the server runs a later build, with no worker zip for this platform; update this worker by hand", "build", id)
	default:
		w.log.Info("the server runs a later build; automatic updates are off (MANGARR_WORKER_AUTO_UPDATE)", "build", id)
	}
}

// work does a task's own work; a bug that panics fails the task, not the worker.
func (w *Worker) work(ctx context.Context, t Task) (res result, err error) {
	defer crash.Into(&err)
	switch t.Kind {
	case "download":
		return w.download(ctx, t)
	case "upscale":
		return w.upscale(ctx, t)
	case "encode":
		return w.process(ctx, t)
	case "moods":
		return w.scoreMoods(ctx, t)
	}
	return res, fmt.Errorf("this worker doesn't know how to %q", t.Kind)
}

// gateMode is how a task stands to the others here. Fetching a chapter's
// pages leaves the GPU alone, so a high priority one stops nobody.
func gateMode(kind string, high bool) giveway.Mode {
	switch {
	case !high:
		return giveway.Normal
	case kind == "download":
		return giveway.Free
	}
	return giveway.High
}

// setHigh takes in that a task in hand got high priority, or lost it.
func (w *Worker) setHigh(t Task, high bool) {
	w.mu.Lock()
	was, ok := w.held[t.ID]
	if ok {
		w.held[t.ID] = high
	}
	w.mu.Unlock()
	if ok && was != high {
		w.gate.Set(t.ID, gateMode(t.Kind, high))
	}
}

// highHeld is how many of the tasks in hand have high priority.
func (w *Worker) highHeld() int {
	w.mu.Lock()
	defer w.mu.Unlock()
	n := 0
	for _, high := range w.held {
		if high {
			n++
		}
	}
	return n
}

// do performs one task and tells the server how it went.
func (w *Worker) do(ctx context.Context, t Task) {
	w.mu.Lock()
	w.held[t.ID] = t.HighPriority
	w.mu.Unlock()
	w.gate.Begin(t.ID, gateMode(t.Kind, t.HighPriority))
	ctx = w.gate.With(ctx, t.ID)
	defer w.gate.End(t.ID)
	defer func() {
		w.mu.Lock()
		delete(w.held, t.ID)
		w.mu.Unlock()
	}()

	started := time.Now()
	var err error
	var res result
	w.status.begin(t)
	defer func() {
		if ctx.Err() == nil {
			w.status.end(t, res, started, err)
		}
	}()
	res, err = w.work(ctx, t)
	if err != nil {
		if ctx.Err() != nil {
			return // shutting down: the lease runs out and someone else takes it
		}
		w.log.Warn("task failed", "task", t.ID, "kind", t.Kind, "err", err)
		_ = w.call(context.WithoutCancel(ctx), http.MethodPost, fmt.Sprintf("/api/v1/worker/tasks/%d/fail", t.ID),
			withRequests(map[string]any{"reason": err.Error(), "pages": res.Pages}, res.Requests), nil)
		return
	}
	if res.Reported {
		// a direct download told the server itself (finishDirect)
		w.log.Info("task done", "task", t.ID, "kind", t.Kind, "pages", res.Pages, "seconds", fmt.Sprintf("%.1f", time.Since(started).Seconds()))
		return
	}
	done := withRequests(map[string]any{"pages": res.Pages, "bytesIn": res.BytesIn, "bytesOut": res.BytesOut, "gpu": res.GPU}, res.Requests)
	if res.Waited > 0 && w.welcome.Pauses {
		done["waited"] = res.Waited.Seconds()
	}
	if res.Moods != nil {
		done["moods"] = res.Moods
	}
	if err = w.call(ctx, http.MethodPost, fmt.Sprintf("/api/v1/worker/tasks/%d/complete", t.ID), done, nil); err != nil {
		w.log.Warn("could not report a finished task", "task", t.ID, "err", err)
		err = fmt.Errorf("could not report it: %w", err)
		return
	}
	w.log.Info("task done", "task", t.ID, "kind", t.Kind, "pages", res.Pages,
		"mb", fmt.Sprintf("%.1f", float64(res.BytesIn)/(1<<20)), "seconds", fmt.Sprintf("%.1f", time.Since(started).Seconds()))
}

// withRequests adds the site requests to a report, when there are any.
func withRequests(body map[string]any, reqs []siteRequest) map[string]any {
	if len(reqs) > 0 {
		body["requests"] = reqs
	}
	return body
}

// result is what a task did.
type result struct {
	Pages    int
	BytesIn  int64
	BytesOut int64
	GPU      string
	// Waited is how long it stood by until the other tasks had paused.
	Waited time.Duration
	// Requests made to a site since the last heartbeat (a download).
	Requests []siteRequest
	// Moods are a moods task's page scores.
	Moods []moodscore.Scores
	// Reported: the task already told the server how it ended.
	Reported bool
}

// bye hands back whatever this worker still holds, so a restart doesn't
// leave chapters waiting for a lease to run out.
func (w *Worker) bye() {
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	w.mu.Lock()
	ids := make([]int64, 0, len(w.held))
	for id := range w.held {
		ids = append(ids, id)
	}
	w.mu.Unlock()
	if err := w.call(ctx, http.MethodPost, "/api/v1/worker/bye", map[string]any{"taskIds": ids}, nil); err != nil {
		w.log.Debug("goodbye didn't reach the server", "err", err)
	}
}

// ---- talking to the server --------------------------------------------------

// httpError is a server answer that isn't a success.
type httpError struct {
	Status int
	Body   string
}

func (e *httpError) Error() string { return fmt.Sprintf("the server said %d: %s", e.Status, e.Body) }

// offPoll is how often a worker that is switched off asks again.
var offPoll = 30 * time.Second

// switchedOff reports whether the server says this worker is switched off
// (System → Workers), which it waits out rather than giving up.
func switchedOff(err error) bool {
	var he *httpError
	return errors.As(err, &he) && he.Status == http.StatusForbidden && strings.Contains(he.Body, "switched off")
}

// gone reports whether the server has taken the task away (409): the worker
// drops what it was doing and asks for something else.
func gone(err error) bool {
	var he *httpError
	return errors.As(err, &he) && he.Status == http.StatusConflict
}

func (w *Worker) call(ctx context.Context, method, path string, body, out any) error {
	var rdr io.Reader
	if body != nil {
		data, err := json.Marshal(body)
		if err != nil {
			return err
		}
		rdr = bytes.NewReader(data)
	}
	req, err := http.NewRequestWithContext(ctx, method, w.cfg.ServerURL+path, rdr)
	if err != nil {
		return err
	}
	req.Header.Set("X-Api-Key", w.cfg.Key)
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	resp, err := w.cfg.HTTP.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		msg, _ := io.ReadAll(io.LimitReader(resp.Body, 2<<10))
		return &httpError{Status: resp.StatusCode, Body: strings.TrimSpace(string(msg))}
	}
	if out == nil {
		_, _ = io.Copy(io.Discard, resp.Body)
		return nil
	}
	return json.NewDecoder(resp.Body).Decode(out)
}

// uploadRetries are the waits before a failed upload is sent again.
var uploadRetries = []time.Duration{2 * time.Second, 10 * time.Second, 30 * time.Second}

// retryUpload runs send again after a hiccup of the connection or the
// server, so finished work isn't lost to one. Uploads can be repeated
// safely.
func (w *Worker) retryUpload(ctx context.Context, send func() error) error {
	err := send()
	for _, wait := range uploadRetries {
		if err == nil || !worthResending(err) {
			return err
		}
		select {
		case <-ctx.Done():
			return err
		case <-time.After(wait):
		}
		err = send()
	}
	return err
}

// worthResending reports whether an upload failed for a reason that may
// pass: no answer, a timeout, too many requests or a server error, but not
// a refusal.
func worthResending(err error) bool {
	var he *httpError
	if !errors.As(err, &he) {
		return !errors.Is(err, context.Canceled)
	}
	return he.Status == http.StatusRequestTimeout || he.Status == http.StatusTooManyRequests || he.Status >= 500
}

// upload sends one finished page.
func (w *Worker) upload(ctx context.Context, taskID int64, number int, data []byte) error {
	url := fmt.Sprintf("%s/api/v1/worker/tasks/%d/pages/%d", w.cfg.ServerURL, taskID, number)
	req, err := http.NewRequestWithContext(ctx, http.MethodPut, url, bytes.NewReader(data))
	if err != nil {
		return err
	}
	req.Header.Set("X-Api-Key", w.cfg.Key)
	req.Header.Set("Content-Type", "application/octet-stream")
	resp, err := w.cfg.HTTP.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		msg, _ := io.ReadAll(io.LimitReader(resp.Body, 2<<10))
		return &httpError{Status: resp.StatusCode, Body: strings.TrimSpace(string(msg))}
	}
	_, _ = io.Copy(io.Discard, resp.Body)
	return nil
}

// without is a role list with one role left out.
func without(roles []string, role string) []string {
	out := make([]string, 0, len(roles))
	for _, r := range roles {
		if r != role {
			out = append(out, r)
		}
	}
	return out
}
