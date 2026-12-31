package db

import (
	"context"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"
	"unicode"

	"github.com/uptrace/bun"
	"golang.org/x/sync/singleflight"
)

// memoMaxAge bounds how long a remembered result is used, for changes made
// by another process (a repair command, psql).
const memoMaxAge = 5 * time.Minute

// memoMaxEntries bounds how many results are remembered.
const memoMaxEntries = 128

// memos remembers query results until something in the database changes.
type memos struct {
	// gen counts the changes: a result is only used while it stays the same.
	gen   atomic.Uint64
	group singleflight.Group

	mu      sync.Mutex
	entries map[string]memoEntry
}

type memoEntry struct {
	gen   uint64
	at    time.Time
	value any
}

// Memo returns what load returned the last time it ran for key, and runs it
// only when the database changed since. It is for the counts over the whole
// library, which many requests ask for while nothing changes. key must name
// everything the result depends on besides the database, and the result is
// shared: callers must not change it. load must not write, and must read
// through d, not a transaction.
func Memo[T any](ctx context.Context, d *DB, key string, load func(context.Context) (T, error)) (T, error) {
	m := d.memos
	if m == nil {
		return load(ctx)
	}
	// read before loading: a change made meanwhile makes the result stale
	gen := m.gen.Load()
	if v, ok := m.get(key, gen); ok {
		return v.(T), nil
	}
	// requests for the same thing at the same time share one load, which
	// goes on when the first of them is given up
	v, err, _ := m.group.Do(key+"\x00"+strconv.FormatUint(gen, 10), func() (any, error) {
		if v, ok := m.get(key, gen); ok {
			return v, nil
		}
		v, err := load(context.WithoutCancel(ctx))
		if err == nil {
			m.put(key, gen, v)
		}
		return v, err
	})
	out, _ := v.(T)
	return out, err
}

func (m *memos) get(key string, gen uint64) (any, bool) {
	m.mu.Lock()
	defer m.mu.Unlock()
	e, ok := m.entries[key]
	if !ok || e.gen != gen || time.Since(e.at) > memoMaxAge {
		return nil, false
	}
	return e.value, true
}

func (m *memos) put(key string, gen uint64, v any) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.entries == nil || len(m.entries) >= memoMaxEntries {
		m.entries = map[string]memoEntry{}
	}
	m.entries[key] = memoEntry{gen: gen, at: time.Now(), value: v}
}

// changeHook tells memos about every statement that may change what they
// remember. It watches the statements themselves, so no code that writes
// has to remember to.
type changeHook struct{ m *memos }

// txStart is the context key for the count of changes when a transaction
// began (bun hands its COMMIT the context its BEGIN made).
type txStart struct{}

func (h changeHook) BeforeQuery(ctx context.Context, e *bun.QueryEvent) context.Context {
	if e.Query == "BEGIN" {
		return context.WithValue(ctx, txStart{}, h.m.gen.Load())
	}
	return ctx
}

func (h changeHook) AfterQuery(ctx context.Context, e *bun.QueryEvent) {
	// a transaction's writes count when they are made and again on COMMIT,
	// when others see them. One that changed nothing remembered (workers
	// asking for tasks do that all the time) doesn't count.
	if e.Query == "COMMIT" {
		if began, ok := ctx.Value(txStart{}).(uint64); ok && began == h.m.gen.Load() {
			return
		}
	}
	if changes(e.Query) {
		h.m.gen.Add(1)
	}
}

// busyTables are written all the time and hold nothing Memo is used for.
var busyTables = map[string]bool{"worker_tasks": true, "workers": true, "commands": true, "scheduled_tasks": true,
	"download_jobs": true, "download_queue_order": true, "history": true, "sessions": true, "source_stats": true,
	"page_bounds": true, "page_moods": true, "soundtracks": true, "soundtrack_cues": true,
	"read_events": true, "reading_sessions": true, "reader_prefs": true, "update_seen": true, "update_seen_items": true}

// changes reports whether a statement may change something remembered;
// anything it doesn't know may.
func changes(query string) bool {
	word, rest := nextWord(query)
	switch strings.ToUpper(word) {
	case "SELECT", "BEGIN", "ROLLBACK", "SAVEPOINT", "RELEASE", "EXPLAIN":
		return false
	case "INSERT", "DELETE":
		_, rest = nextWord(rest) // INTO, FROM
	case "UPDATE":
	default:
		return true
	}
	table, _ := nextWord(rest)
	return !busyTables[strings.Trim(table, `"`)]
}

// nextWord cuts the first word off s.
func nextWord(s string) (word, rest string) {
	s = strings.TrimLeftFunc(s, unicode.IsSpace)
	if i := strings.IndexFunc(s, func(r rune) bool { return unicode.IsSpace(r) || r == '(' }); i >= 0 {
		return s[:i], s[i:]
	}
	return s, ""
}
