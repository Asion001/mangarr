package api

import (
	"encoding/json"
	"fmt"
	"net/http"
	"sync/atomic"
	"time"

	"github.com/Asion001/mangarr/internal/access"
	"github.com/Asion001/mangarr/internal/downloads"
	"github.com/Asion001/mangarr/internal/events"
	"github.com/Asion001/mangarr/internal/version"
)

// buildID names the running build. The web app compares it across
// reconnects and offers a reload when the server comes back as a new build.
func buildID() string {
	return version.Version + "+" + version.Build + "+" + version.Commit
}

// eventsPing is how often an idle event stream is kept open, and how soon
// one ends after its account loses access.
var eventsPing = 25 * time.Second

// handleEvents streams bus events to the UI as Server-Sent Events.
func (s *Server) handleEvents(w http.ResponseWriter, r *http.Request) {
	flusher, ok := w.(http.Flusher)
	if !ok {
		http.Error(w, "streaming unsupported", http.StatusInternalServerError)
		return
	}
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", cacheStream)
	w.Header().Set("Connection", "keep-alive")
	w.Header().Set("X-Accel-Buffering", "no")

	ch := make(chan events.Event, 256)
	// people who aren't admins only get cache invalidation (no titles of
	// series outside what they may see, no system events), and the queue's
	// live progress when they may watch it (it carries only numbers)
	who := access.From(r.Context())
	admin := who.IsAdmin()
	watches := who.Can(access.ActivityView)
	// a client too slow for a burst misses events: it is told to refetch
	// everything once it catches up
	var dropped atomic.Bool
	unsub := s.app.Bus.Subscribe(func(e events.Event) {
		if !admin && e.Type != events.ResourceChanged && (!watches || e.Type != downloads.EventProgress) {
			return
		}
		select {
		case ch <- e:
		default:
			dropped.Store(true)
		}
	})
	defer unsub()

	fmt.Fprint(w, "retry: 3000\n\n")
	// hello carries the build, for every user, on every (re)connect
	if b, err := json.Marshal(events.Event{Type: "hello", Time: time.Now(), Payload: map[string]string{"build": buildID()}}); err == nil {
		fmt.Fprintf(w, "event: hello\ndata: %s\n\n", b)
	}
	flusher.Flush()
	ping := time.NewTicker(eventsPing)
	defer ping.Stop()
	for {
		select {
		case <-r.Context().Done():
			return
		case <-ping.C:
			// signed out, switched off or given other rights since the stream
			// opened: it ends, and the page reconnects as who it is now
			if now := s.app.Auth.Authenticate(r); now == nil || now.UserID != who.UserID || now.IsAdmin() != admin || now.Can(access.ActivityView) != watches {
				return
			}
			fmt.Fprint(w, ": ping\n\n")
			flusher.Flush()
		case e := <-ch:
			b, err := json.Marshal(e)
			if err != nil {
				continue
			}
			fmt.Fprintf(w, "event: %s\ndata: %s\n\n", e.Type, b)
			if len(ch) == 0 && dropped.Swap(false) {
				fmt.Fprint(w, "event: resync\ndata: {}\n\n")
			}
			flusher.Flush()
		}
	}
}
