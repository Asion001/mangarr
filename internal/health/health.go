// Package health runs Sonarr-style health checks and publishes
// health.issue / health.restored events on transitions.
package health

import (
	"context"
	"fmt"
	"log/slog"
	"net/url"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/Asion001/mangarr/internal/db"
	"github.com/Asion001/mangarr/internal/events"
	"github.com/Asion001/mangarr/internal/fsutil"
	"github.com/Asion001/mangarr/internal/model"
	"github.com/Asion001/mangarr/internal/modules"
	"github.com/Asion001/mangarr/internal/modules/metadata"
	"github.com/Asion001/mangarr/internal/modules/source"
	"github.com/Asion001/mangarr/internal/settings"
	"github.com/Asion001/mangarr/internal/textcut"
)

const (
	Notice  = "notice"
	Warning = "warning"
	Error   = "error"
)

type Check struct {
	Source  string `json:"source"`
	Type    string `json:"type"`
	Message string `json:"message"`
	Link    string `json:"link,omitempty"`
	// Action names what Link opens (e.g. "Show 7 failed downloads").
	Action string `json:"action,omitempty"`
	// Items are the things the check is about (e.g. series), with links.
	Items []CheckItem `json:"items,omitempty"`
	// Key (optional) identifies the check across runs when its message
	// changes (e.g. carries a count), so a new count is not a new issue.
	Key string `json:"-"`
	// Grace (optional) holds back a failure that may pass by itself: until
	// the check has failed for this long it shows as a notice and notifies
	// nobody.
	Grace time.Duration `json:"-"`
}

// CheckItem is one thing a check is about.
type CheckItem struct {
	Label string `json:"label"`
	Link  string `json:"link,omitempty"`
	// Detail explains the item's problem (e.g. the last error).
	Detail string `json:"detail,omitempty"`
}

func (c Check) key() string {
	if c.Key != "" {
		return c.Source + "|" + c.Key
	}
	return c.Source + "|" + c.Message
}

// Text is the message with the items' labels, for notifications.
func (c Check) Text() string {
	if len(c.Items) == 0 {
		return c.Message
	}
	labels := make([]string, 0, len(c.Items))
	for _, it := range c.Items {
		labels = append(labels, it.Label)
	}
	return c.Message + ": " + strings.Join(first(labels, 5), "; ")
}

// moduleLink is the settings page of a module kind.
func moduleLink(kind string) string {
	switch kind {
	case "source":
		return "/settings/sources"
	case "metadata":
		return "/settings/metadata"
	case "library":
		return "/settings/library"
	case "notify":
		return "/settings/notifications"
	case "upscale":
		return "/settings/upscalers"
	}
	return ""
}

// ReliabilityLink opens one catalog on the Sources → Reliability page.
func ReliabilityLink(moduleID int64, sourceID string) string {
	return "/sources/reliability?source=" + url.QueryEscape(fmt.Sprintf("%d:%s", moduleID, sourceID))
}

// AccountLink opens one catalog's account on the Sources page.
func AccountLink(moduleID int64, sourceID string) string {
	return "/sources/catalogs?account=" + url.QueryEscape(fmt.Sprintf("%d:%s", moduleID, sourceID))
}

func seriesItem(id int64, title, detail string) CheckItem {
	return CheckItem{Label: title, Link: fmt.Sprintf("/series/%d", id), Detail: textcut.Ellipsis(detail, 300)}
}

// StatusProvider exposes failing instances of a subsystem (notifications, rescans).
type StatusProvider interface {
	Status() map[int64]string
}

type Checker struct {
	db       *db.DB
	bus      *events.Bus
	mods     *modules.Manager
	settings *settings.Store
	log      *slog.Logger
	// Extra status sources, keyed by label.
	statuses map[string]func() map[int64]string
	// Extra checks registered by other packages.
	checks []func(ctx context.Context) []Check

	mu      sync.Mutex
	results []Check
	last    map[string]Check
	at      time.Time
	// since is when each current check first appeared; alerted holds those
	// that published an issue (and so will publish a restore).
	since   map[string]time.Time
	alerted map[string]bool
	// restored is set once the issues announced before a restart are back
	// in alerted (see loadAlerted).
	restored bool
	// now is replaced in tests.
	now func() time.Time
}

// outageGrace is how long a provider may stay unreachable before it is a
// health issue anyone hears about.
const outageGrace = 30 * time.Minute

func New(d *db.DB, bus *events.Bus, mods *modules.Manager, st *settings.Store, log *slog.Logger) *Checker {
	return &Checker{db: d, bus: bus, mods: mods, settings: st, log: log, statuses: map[string]func() map[int64]string{}, last: map[string]Check{},
		since: map[string]time.Time{}, alerted: map[string]bool{}, now: time.Now}
}

// AddCheck registers an extra check.
func (c *Checker) AddCheck(fn func(ctx context.Context) []Check) { c.checks = append(c.checks, fn) }

// AddStatus registers a subsystem whose failing instances become warnings.
func (c *Checker) AddStatus(label string, fn func() map[int64]string) { c.statuses[label] = fn }

// Results returns the latest results.
func (c *Checker) Results() ([]Check, time.Time) {
	c.mu.Lock()
	defer c.mu.Unlock()
	return append([]Check(nil), c.results...), c.at
}

// Run executes every check and publishes transitions.
func (c *Checker) Run(ctx context.Context) []Check {
	var out []Check
	add := func(ch Check) { out = append(out, ch) }

	c.checkModules(ctx, add)
	c.checkRootFolders(ctx, add)
	c.checkSources(ctx, add)
	c.checkQueue(ctx, add)
	c.checkLibraryAccounts(ctx, add)
	c.checkUpscale(ctx, add)
	for _, fn := range c.checks {
		for _, ch := range fn(ctx) {
			add(ch)
		}
	}
	for label, fn := range c.statuses {
		for id, msg := range fn() {
			name, link := fmt.Sprintf("#%d", id), ""
			if l, ok := c.mods.Get(id); ok {
				name, link = l.Def.Name, moduleLink(l.Def.Kind)
			}
			add(Check{Source: label, Type: Warning, Message: name + ": " + msg, Link: link})
		}
	}
	return c.record(out)
}

// alertedKey is the setting that remembers which issues were announced, so
// a restart doesn't announce them all again.
const alertedKey = "health_alerted"

// announced is an issue that was announced: enough to say it is restored.
type announced struct {
	Source string `json:"source"`
	Text   string `json:"text"`
}

// loadAlerted brings back what the last run announced (once per run).
func (c *Checker) loadAlerted() {
	c.mu.Lock()
	done := c.restored
	c.restored = true
	c.mu.Unlock()
	if done || c.settings == nil {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	saved := map[string]announced{}
	if err := c.settings.Get(ctx, alertedKey, &saved); err != nil {
		if c.log != nil {
			c.log.Warn("can't read the announced health issues", "err", err)
		}
		return
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	for k, a := range saved {
		if _, ok := c.last[k]; !ok {
			c.last[k] = Check{Source: a.Source, Type: Warning, Message: a.Text}
		}
		c.alerted[k] = true
	}
}

func (c *Checker) saveAlerted(alerted map[string]bool, checks map[string]Check) {
	if c.settings == nil {
		return
	}
	saved := map[string]announced{}
	for k := range alerted {
		saved[k] = announced{Source: checks[k].Source, Text: checks[k].Text()}
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	if err := c.settings.Set(ctx, alertedKey, saved); err != nil && c.log != nil {
		c.log.Warn("can't save the announced health issues", "err", err)
	}
}

// record stores a run's results and publishes what changed.
func (c *Checker) record(out []Check) []Check {
	c.loadAlerted()
	now := c.now()
	c.mu.Lock()
	since := map[string]time.Time{}
	for i, ch := range out {
		k := ch.key()
		at, ok := c.since[k]
		if !ok {
			at = now
		}
		since[k] = at
		if ch.Grace > 0 && now.Sub(at) < ch.Grace {
			out[i].Type = Notice
		}
	}
	sort.SliceStable(out, func(i, j int) bool { return rank(out[i].Type) > rank(out[j].Type) })
	next := map[string]Check{}
	for _, ch := range out {
		next[ch.key()] = ch
	}
	prev, wasAlerted := c.last, c.alerted
	alerted := map[string]bool{}
	var issues, restored []Check
	for k, ch := range next {
		switch {
		case wasAlerted[k]:
			alerted[k] = true // still failing: said once is enough
		case ch.Type != Notice:
			alerted[k] = true
			issues = append(issues, ch)
		}
	}
	for k, ch := range prev {
		if _, ok := next[k]; !ok && wasAlerted[k] {
			restored = append(restored, ch)
		}
	}
	c.results, c.last, c.at, c.since, c.alerted = out, next, now.UTC(), since, alerted
	c.mu.Unlock()
	if !sameKeys(wasAlerted, alerted) {
		c.saveAlerted(alerted, next)
	}

	for _, ch := range issues {
		c.bus.Publish(events.Event{Type: events.HealthIssue, Payload: events.MessagePayload{Title: "Health issue: " + ch.Source, Message: ch.Text()}})
	}
	for _, ch := range restored {
		c.bus.Publish(events.Event{Type: events.HealthRestored, Payload: events.MessagePayload{Title: "Health restored: " + ch.Source, Message: ch.Text()}})
	}
	c.bus.Changed("health", "sync", 0)
	return out
}

func rank(t string) int {
	switch t {
	case Error:
		return 2
	case Warning:
		return 1
	}
	return 0
}

func (c *Checker) checkModules(ctx context.Context, add func(Check)) {
	if len(c.mods.Active(modules.KindSource)) == 0 {
		add(Check{Source: "Sources", Type: Warning, Message: "No source module is configured; add one under Settings → Sources", Link: moduleLink("source")})
	}
	// No metadata module or library server is a choice, not a fault: mangarr
	// works from source metadata and serves reading apps itself. The setup
	// checklist on the Series page offers both.
	for _, l := range c.mods.All("") {
		if !l.Def.Enabled || l.Def.UserID != nil {
			continue // users' own targets are theirs to fix
		}
		label := strings.ToUpper(l.Def.Kind[:1]) + l.Def.Kind[1:]
		if l.Err != nil {
			add(Check{Source: label, Type: Error, Message: fmt.Sprintf("%s is misconfigured: %v", l.Def.Name, l.Err), Link: moduleLink(l.Def.Kind)})
			continue
		}
		if l.Def.Kind == string(modules.KindNotify) {
			continue // Test() would send a message; failures come from the dispatcher status
		}
		cctx, cancel := context.WithTimeout(ctx, 30*time.Second)
		var warn string
		var err error
		if hc, ok := modules.As[modules.HealthChecker](l); ok {
			warn, err = hc.HealthCheck(cctx)
		} else {
			err = l.Instance.Test(cctx)
		}
		cancel()
		switch {
		case err != nil && metadata.Retryable(err):
			// down on its side (an outage, a timeout): calls back off, and
			// it is an issue only when it doesn't come back
			add(Check{Source: label, Type: Error, Message: fmt.Sprintf("%s is unavailable: %v", l.Def.Name, err), Link: moduleLink(l.Def.Kind),
				Key: fmt.Sprintf("unavailable-%d", l.Def.ID), Grace: outageGrace})
		case err != nil:
			add(Check{Source: label, Type: Error, Message: fmt.Sprintf("%s is unavailable: %v", l.Def.Name, err), Link: moduleLink(l.Def.Kind),
				Key: fmt.Sprintf("unavailable-%d", l.Def.ID)})
		case warn != "":
			add(Check{Source: label, Type: Warning, Message: fmt.Sprintf("%s: %s", l.Def.Name, warn), Link: moduleLink(l.Def.Kind)})
		}
	}
}

func (c *Checker) checkRootFolders(ctx context.Context, add func(Check)) {
	var roots []model.RootFolder
	if err := c.db.NewSelect().Model(&roots).Scan(ctx); err != nil {
		return
	}
	if len(roots) == 0 {
		add(Check{Source: "Libraries", Type: Warning, Message: "No library is set up", Link: "/settings/media"})
	}
	mm, _ := c.settings.MediaManagement(ctx)
	for _, r := range roots {
		if err := fsutil.Writable(r.Path); err != nil {
			add(Check{Source: "Libraries", Type: Error, Message: fmt.Sprintf("%s is not writable: %v", r.Path, err), Link: "/settings/media"})
			continue
		}
		if free, err := fsutil.FreeSpace(r.Path); err == nil && mm.MinFreeSpaceMB > 0 && free < uint64(mm.MinFreeSpaceMB)*2<<20 {
			add(Check{Source: "Libraries", Type: Warning, Message: fmt.Sprintf("%s is low on space (%d MB free)", r.Path, free>>20), Link: "/settings/media"})
		}
	}
}

func (c *Checker) checkSources(ctx context.Context, add func(Check)) {
	type row struct {
		SeriesID   int64  `bun:"series_id"`
		Title      string `bun:"title"`
		ModuleID   int64  `bun:"module_id"`
		SourceID   string `bun:"source_id"`
		SourceName string `bun:"source_name"`
		Failures   int    `bun:"consecutive_failures"`
		LastError  string `bun:"last_error"`
	}
	var failing []row
	_ = c.db.NewSelect().TableExpr("series_sources AS ss").ColumnExpr("ss.series_id, s.title, ss.module_id, ss.source_id, ss.source_name, ss.consecutive_failures, ss.last_error").
		Join("JOIN series AS s ON s.id = ss.series_id").Where("ss.enabled = ? AND ss.consecutive_failures >= 3", true).
		Where("ss.fail_kind = ''").
		// an unmonitored series is never checked again, so its last failure
		// would stay on the list long after the site came back
		Where("s.monitored = ?", true).
		OrderExpr("ss.consecutive_failures DESC").Limit(50).Scan(ctx, &failing)
	// by catalog, not by name: two modules can have catalogs of the same name
	bySource := map[string][]CheckItem{}
	names := map[string]string{}
	links := map[string]string{}
	var order []string
	for _, f := range failing {
		k := fmt.Sprintf("%d:%s", f.ModuleID, f.SourceID)
		if _, ok := bySource[k]; !ok {
			order = append(order, k)
			names[k] = f.SourceName
			links[k] = ReliabilityLink(f.ModuleID, f.SourceID)
		}
		bySource[k] = append(bySource[k], seriesItem(f.SeriesID, f.Title,
			fmt.Sprintf("%d failed checks in a row: %s", f.Failures, f.LastError)))
	}
	for _, k := range order {
		items, src := bySource[k], names[k]
		add(Check{Source: "Sources", Type: Warning, Message: fmt.Sprintf("%s keeps failing for %d series", src, len(items)), Items: items,
			Link: links[k], Action: "Show " + src + " reliability"})
	}
	c.checkHidden(ctx, add)
	var orphans []model.Series
	_ = c.db.NewSelect().Model(&orphans).Column("id", "title").
		Where("monitored = ? AND NOT EXISTS (SELECT 1 FROM series_sources ss WHERE ss.series_id = series.id AND ss.enabled = ?)", true, true).
		Order("title").Limit(20).Scan(ctx)
	if len(orphans) > 0 {
		items := make([]CheckItem, 0, len(orphans))
		for _, o := range orphans {
			items = append(items, seriesItem(o.ID, o.Title, "no enabled source: link or enable one"))
		}
		add(Check{Source: "Series", Type: Warning, Message: fmt.Sprintf("%d monitored series have no enabled source", len(orphans)), Items: items})
	}
}

// checkHidden reports titles their site doesn't give us although it works:
// the ones it no longer has, and the ones it shows to signed-in accounts
// only. An ended sign-in is one error, however many series wait for it.
func (c *Checker) checkHidden(ctx context.Context, add func(Check)) {
	var rows []struct {
		SeriesID   int64  `bun:"series_id"`
		Title      string `bun:"title"`
		ModuleID   int64  `bun:"module_id"`
		SourceID   string `bun:"source_id"`
		SourceName string `bun:"source_name"`
		FailKind   string `bun:"fail_kind"`
	}
	_ = c.db.NewSelect().TableExpr("series_sources AS ss").ColumnExpr("ss.series_id, s.title, ss.module_id, ss.source_id, ss.source_name, ss.fail_kind").
		Join("JOIN series AS s ON s.id = ss.series_id").Where("ss.enabled = ? AND s.monitored = ?", true, true).
		// one "not found" can be the site having a bad moment
		Where("ss.fail_kind = ? OR (ss.fail_kind = ? AND ss.consecutive_failures >= 3)", model.FailNeedsAccount, model.FailGone).
		OrderExpr("s.title, ss.id").Scan(ctx, &rows)
	type catalog struct {
		moduleID     int64
		sourceID     string
		name         string
		hidden, gone []CheckItem
	}
	by := map[string]*catalog{}
	var order []string
	get := func(moduleID int64, sourceID, name string) *catalog {
		k := fmt.Sprintf("%d:%s", moduleID, sourceID)
		if by[k] == nil {
			by[k] = &catalog{moduleID: moduleID, sourceID: sourceID, name: name}
			order = append(order, k)
		}
		return by[k]
	}
	for _, r := range rows {
		cat := get(r.ModuleID, r.SourceID, r.SourceName)
		if r.FailKind == model.FailGone {
			cat.gone = append(cat.gone, seriesItem(r.SeriesID, r.Title, "removed from the site"))
		} else {
			cat.hidden = append(cat.hidden, seriesItem(r.SeriesID, r.Title, "needs an account"))
		}
	}
	signIns := map[string]source.SignIn{}
	for _, l := range c.mods.Active(modules.KindSource) {
		m, _, err := modules.GetAs[source.SignIns](c.mods, l.Def.ID)
		if err != nil {
			continue
		}
		for _, in := range m.SignIns(ctx) {
			signIns[fmt.Sprintf("%d:%s", l.Def.ID, in.SourceID)] = in
			if in.State == source.SignInExpired {
				get(l.Def.ID, in.SourceID, in.Name)
			}
		}
	}
	for _, k := range order {
		cat := by[k]
		n, in := len(cat.hidden), signIns[k]
		// the catalogs' names carry their language ("MangaLib (RU)"), the
		// site's own is what people know it by
		name := cat.name
		if in.Name != "" {
			name = in.Name
		}
		hidden := Check{Source: "Sources", Items: cat.hidden, Link: AccountLink(cat.moduleID, cat.sourceID), Key: "account-" + k}
		switch {
		case in.State == source.SignInExpired:
			hidden.Type, hidden.Action = Error, "Sign in again"
			hidden.Message = name + " sign-in expired. It works as a guest until you sign in again."
			if n > 0 {
				hidden.Message = fmt.Sprintf("%s sign-in expired. %d series %s for it.", name, n, plural(n, "waits", "wait"))
			}
			add(hidden)
		case n > 0 && in.State == source.SignInOK:
			hidden.Type, hidden.Action = Warning, "Show the "+name+" account"
			hidden.Message = fmt.Sprintf("%s doesn't show %d series to the signed-in account", name, n)
			add(hidden)
		case n > 0:
			hidden.Type, hidden.Action = Warning, "Sign in to "+name
			hidden.Message = fmt.Sprintf("%s hides %d series from guests. Sign in to open %s.", name, n, plural(n, "it", "them"))
			add(hidden)
		}
		if g := len(cat.gone); g > 0 {
			add(Check{Source: "Sources", Type: Warning, Message: fmt.Sprintf("%s no longer has %d series", name, g), Items: cat.gone,
				Link: ReliabilityLink(cat.moduleID, cat.sourceID), Action: "Show " + name + " reliability", Key: "gone-" + k})
		}
	}
}

func plural(n int, one, many string) string {
	if n == 1 {
		return one
	}
	return many
}

func (c *Checker) checkQueue(ctx context.Context, add func(Check)) {
	n, _ := c.db.NewSelect().Model((*model.DownloadJob)(nil)).Where("status = ?", model.JobFailed).
		Where("updated_at > ?", time.Now().UTC().Add(-24*time.Hour)).Count(ctx)
	if n > 0 {
		action := fmt.Sprintf("Show %d failed downloads", n)
		if n == 1 {
			action = "Show the failed download"
		}
		add(Check{Source: "Downloads", Type: Warning, Message: fmt.Sprintf("%d downloads failed in the last 24 hours", n), Link: "/activity/downloads?status=failed", Action: action})
	}
}

func (c *Checker) checkLibraryAccounts(ctx context.Context, add func(Check)) {
	var bad []struct {
		Name      string `bun:"name"`
		LastError string `bun:"last_error"`
	}
	_ = c.db.NewSelect().TableExpr("library_accounts AS a").ColumnExpr("COALESCE(NULLIF(u.display_name, ''), u.username) AS name, a.last_error").
		Join("JOIN users AS u ON u.id = a.user_id").Where("a.last_error <> ''").Scan(ctx, &bad)
	for _, b := range bad {
		add(Check{Source: "Progress sync", Type: Warning, Message: fmt.Sprintf("progress sync for %s fails: %s", b.Name, b.LastError), Link: "/settings/users"})
	}
}

func (c *Checker) checkUpscale(ctx context.Context, add func(Check)) {
	var profiles []model.Profile
	if err := c.db.NewSelect().Model(&profiles).Scan(ctx); err != nil {
		return
	}
	for _, p := range profiles {
		if p.Config.Upscale.Enabled && len(c.mods.Active(modules.KindUpscale)) == 0 {
			add(Check{Source: "Upscaling", Type: Warning, Message: fmt.Sprintf("profile %q enables upscaling but no upscaler module is configured", p.Name), Link: moduleLink("upscale")})
		}
	}
}

func first(xs []string, n int) []string {
	if len(xs) > n {
		return append(xs[:n:n], "…")
	}
	return xs
}

func sameKeys(a, b map[string]bool) bool {
	if len(a) != len(b) {
		return false
	}
	for k := range a {
		if !b[k] {
			return false
		}
	}
	return true
}
