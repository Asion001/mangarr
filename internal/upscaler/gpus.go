package upscaler

import (
	"context"
	"slices"
	"sync"
	"time"
)

// sidelineFor is how long a GPU gets no batches of a model that failed on
// it and worked on another one. It is tried again after that: it may only
// have been short of memory while something else used it.
const sidelineFor = time.Hour

// gpus hands out the configured GPUs, each to one batch at a time.
type gpus struct {
	all []string

	mu    sync.Mutex
	free  []string
	freed chan struct{} // closed when a GPU comes back
	// sidelined is until when a GPU gets no batches of a model.
	sidelined map[string]time.Time
}

func newGPUs(devices []string) *gpus {
	return &gpus{all: devices, free: slices.Clone(devices), freed: make(chan struct{}), sidelined: map[string]time.Time{}}
}

// allowed are the GPUs a model may run on besides those tried already: the
// ones that aren't sidelined for it, or every one when all are.
func (g *gpus) allowed(model string, tried []string) []string {
	var left, good []string
	for _, d := range g.all {
		if slices.Contains(tried, d) {
			continue
		}
		left = append(left, d)
		if time.Now().After(g.sidelined[model+"|"+d]) {
			good = append(good, d)
		}
	}
	if len(good) > 0 {
		return good
	}
	return left
}

// more reports whether there is a GPU that wasn't tried yet.
func (g *gpus) more(tried []string) bool { return len(tried) < len(g.all) }

func (g *gpus) sideline(model, device string) {
	g.mu.Lock()
	defer g.mu.Unlock()
	g.sidelined[model+"|"+device] = time.Now().Add(sidelineFor)
}

// acquire waits for a free GPU for the model and returns it with the
// function that frees it again (safe to call twice).
func (g *gpus) acquire(ctx context.Context, model string, tried []string) (string, func(), error) {
	for {
		g.mu.Lock()
		allowed := g.allowed(model, tried)
		if i := slices.IndexFunc(g.free, func(d string) bool { return slices.Contains(allowed, d) }); i >= 0 {
			device := g.free[i]
			g.free = slices.Delete(g.free, i, i+1)
			g.mu.Unlock()
			return device, sync.OnceFunc(func() { g.release(device) }), nil
		}
		freed := g.freed
		g.mu.Unlock()
		select {
		case <-freed:
		case <-ctx.Done():
			return "", nil, ctx.Err()
		}
	}
}

func (g *gpus) release(device string) {
	g.mu.Lock()
	defer g.mu.Unlock()
	g.free = append(g.free, device)
	close(g.freed)
	g.freed = make(chan struct{})
}
