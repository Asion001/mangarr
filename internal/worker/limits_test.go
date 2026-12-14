package worker

import (
	"context"
	"encoding/json"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"testing"
)

// TestLimitsFollowTheServer: the limits set in System → Workers arrive with
// every lease, so a running worker picks up a change without a restart, and
// its own settings only fill in what the server leaves at 0.
func TestLimitsFollowTheServer(t *testing.T) {
	answer := map[string]any{"concurrent": 3, "pageConcurrency": 7}
	srv := httptest.NewServer(http.HandlerFunc(func(rw http.ResponseWriter, r *http.Request) {
		_ = json.NewEncoder(rw).Encode(answer)
	}))
	defer srv.Close()
	w := &Worker{cfg: Config{ServerURL: srv.URL, Key: "test", HTTP: srv.Client(), PageConcurrency: 5}}
	if w.taskLimit() != 1 || w.pageLimit() != 5 {
		t.Fatalf("before any answer: tasks=%d pages=%d, want 1 and 5", w.taskLimit(), w.pageLimit())
	}
	if _, err := w.lease(context.Background()); err != nil {
		t.Fatal(err)
	}
	if w.taskLimit() != 3 || w.pageLimit() != 7 {
		t.Fatalf("after a lease: tasks=%d pages=%d, want 3 and 7", w.taskLimit(), w.pageLimit())
	}
	// 0 for pages hands it back to the worker's own setting
	answer = map[string]any{"concurrent": 2, "pageConcurrency": 0}
	if _, err := w.lease(context.Background()); err != nil {
		t.Fatal(err)
	}
	if w.taskLimit() != 2 || w.pageLimit() != 5 {
		t.Fatalf("after a change: tasks=%d pages=%d, want 2 and 5", w.taskLimit(), w.pageLimit())
	}
	// an older server says nothing: the last limits stay
	answer = map[string]any{}
	if _, err := w.lease(context.Background()); err != nil {
		t.Fatal(err)
	}
	if w.taskLimit() != 2 {
		t.Fatalf("an older server's answer changed the limit: %d", w.taskLimit())
	}
	// the worker's own task limit wins over the server's
	w.cfg.Concurrent = 1
	if w.taskLimit() != 1 {
		t.Fatalf("MANGARR_WORKER_CONCURRENT ignored: %d", w.taskLimit())
	}
}

// TestRolesFollowTheServer: a lease asks for everything the worker offered
// at hello, not only what it was allowed then, so a role given in System →
// Workers while it runs reaches it on the next lease.
func TestRolesFollowTheServer(t *testing.T) {
	var asked []string
	answer := map[string]any{"concurrent": 1, "roles": []string{"upscale", "encode", "download"}}
	srv := httptest.NewServer(http.HandlerFunc(func(rw http.ResponseWriter, r *http.Request) {
		var body struct {
			Kinds []string `json:"kinds"`
		}
		_ = json.NewDecoder(r.Body).Decode(&body)
		asked = body.Kinds
		_ = json.NewEncoder(rw).Encode(answer)
	}))
	defer srv.Close()
	w := &Worker{cfg: Config{ServerURL: srv.URL, Key: "test", HTTP: srv.Client()}, log: slog.New(slog.DiscardHandler)}
	w.welcome.Roles = []string{"upscale", "encode"}
	w.offers = []string{"download", "upscale", "encode"}
	if _, err := w.lease(context.Background()); err != nil {
		t.Fatal(err)
	}
	if len(asked) != 3 {
		t.Fatalf("the lease asked for %v, want everything offered", asked)
	}
	if got := w.Roles(); len(got) != 3 || got[2] != "download" {
		t.Fatalf("roles after the lease: %v", got)
	}
	// an older server says nothing about roles: the last ones stay
	answer = map[string]any{}
	if _, err := w.lease(context.Background()); err != nil {
		t.Fatal(err)
	}
	if got := w.Roles(); len(got) != 3 {
		t.Fatalf("an older server's answer changed the roles: %v", got)
	}
}
