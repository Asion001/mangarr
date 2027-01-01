// Package giveway lets heavy work on a machine pause for work that is more
// urgent. A task goes through its machine's Gate before every piece of work
// (a batch of pages on the GPU, a page to encode): while a high priority
// task is there, the pieces of the others wait, and carry on afterwards with
// everything they had finished.
package giveway

import (
	"context"
	"sync"
	"time"
)

// Mode is how a task stands to the others at a gate.
type Mode int

const (
	// Normal work pauses while there is High work.
	Normal Mode = iota
	// High work makes the rest pause.
	High
	// Free work neither pauses nor makes anything pause.
	Free
)

// Gate is where one machine's tasks give way to each other. The zero value
// is ready, and a nil gate never holds anything up.
type Gate struct {
	// Changed (optional) is called when the gate closes for normal work and
	// when it opens again.
	Changed func()

	mu      sync.Mutex
	tasks   map[int64]Mode
	working int           // pieces of normal work going on
	moved   chan struct{} // closed on the next change
	closed  time.Time     // since when normal work waits (zero: it doesn't)
	total   time.Duration // how long it waited before that
}

// Begin registers a task.
func (g *Gate) Begin(id int64, m Mode) { g.set(id, m, true) }

// Set changes a registered task's mode.
func (g *Gate) Set(id int64, m Mode) { g.set(id, m, false) }

func (g *Gate) set(id int64, m Mode, add bool) {
	if g == nil {
		return
	}
	g.update(func() {
		if g.tasks == nil {
			g.tasks = map[int64]Mode{}
		}
		if _, ok := g.tasks[id]; ok || add {
			g.tasks[id] = m
		}
	})
}

// End forgets a task.
func (g *Gate) End(id int64) {
	if g != nil {
		g.update(func() { delete(g.tasks, id) })
	}
}

func (g *Gate) update(change func()) {
	g.mu.Lock()
	change()
	high := false
	for _, m := range g.tasks {
		high = high || m == High
	}
	turned := high == g.closed.IsZero()
	if turned && high {
		g.closed = time.Now()
	} else if turned {
		g.total += time.Since(g.closed)
		g.closed = time.Time{}
	}
	g.wake()
	g.mu.Unlock()
	if turned && g.Changed != nil {
		g.Changed()
	}
}

// wake lets everyone waiting look again (g.mu held).
func (g *Gate) wake() {
	if g.moved != nil {
		close(g.moved)
		g.moved = nil
	}
}

// next is closed on the next change (g.mu held).
func (g *Gate) next() <-chan struct{} {
	if g.moved == nil {
		g.moved = make(chan struct{})
	}
	return g.moved
}

// Paused reports whether a task has to wait now.
func (g *Gate) Paused(id int64) bool {
	if g == nil {
		return false
	}
	g.mu.Lock()
	defer g.mu.Unlock()
	return !g.closed.IsZero() && g.tasks[id] == Normal
}

// Closed reports whether normal work waits now.
func (g *Gate) Closed() bool {
	if g == nil {
		return false
	}
	g.mu.Lock()
	defer g.mu.Unlock()
	return !g.closed.IsZero()
}

// enter waits until the task may do a piece of work. The caller calls leave
// when that piece is done, and must not enter again before.
func (g *Gate) enter(ctx context.Context, id int64) (leave func(), err error) {
	g.mu.Lock()
	for {
		if err := ctx.Err(); err != nil {
			g.mu.Unlock()
			return nil, context.Cause(ctx)
		}
		if g.tasks[id] != Normal {
			g.mu.Unlock()
			return func() {}, nil
		}
		if g.closed.IsZero() {
			break
		}
		next := g.next()
		g.mu.Unlock()
		select {
		case <-next:
		case <-ctx.Done():
		}
		g.mu.Lock()
	}
	g.working++
	g.mu.Unlock()
	var once sync.Once
	return func() {
		once.Do(func() {
			g.mu.Lock()
			g.working--
			g.wake()
			g.mu.Unlock()
		})
	}, nil
}

// Clear waits until the pieces of normal work that were going on are done,
// so a high priority task has the machine to itself, and says how long that
// took. It gives up waiting after most.
func (g *Gate) Clear(ctx context.Context, most time.Duration) time.Duration {
	if g == nil {
		return 0
	}
	started := time.Now()
	ctx, cancel := context.WithTimeout(ctx, most)
	defer cancel()
	g.mu.Lock()
	for g.working > 0 && ctx.Err() == nil {
		next := g.next()
		g.mu.Unlock()
		select {
		case <-next:
		case <-ctx.Done():
		}
		g.mu.Lock()
	}
	g.mu.Unlock()
	return time.Since(started)
}

// waited is how long normal work has waited at the gate so far.
func (g *Gate) waited() time.Duration {
	g.mu.Lock()
	defer g.mu.Unlock()
	if g.closed.IsZero() {
		return g.total
	}
	return g.total + time.Since(g.closed)
}

type key struct{}

type pass struct {
	g  *Gate
	id int64
}

// With returns a context whose work goes through the gate as the task's.
func (g *Gate) With(ctx context.Context, id int64) context.Context {
	if g == nil {
		return ctx
	}
	return context.WithValue(ctx, key{}, pass{g, id})
}

// Enter waits until the context's task may do its next piece of work; leave
// says that it is done. Pieces must not be nested.
func Enter(ctx context.Context) (leave func(), err error) {
	p, ok := ctx.Value(key{}).(pass)
	if !ok {
		return func() {}, nil
	}
	return p.g.enter(ctx, p.id)
}

// Waited is how long normal work has waited at the context's gate so far:
// the difference between two calls is not time spent working.
func Waited(ctx context.Context) time.Duration {
	p, ok := ctx.Value(key{}).(pass)
	if !ok || p.g.mode(p.id) != Normal {
		return 0
	}
	return p.g.waited()
}

func (g *Gate) mode(id int64) Mode {
	g.mu.Lock()
	defer g.mu.Unlock()
	return g.tasks[id]
}
