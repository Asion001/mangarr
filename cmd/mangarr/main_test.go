package main

import (
	"bytes"
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestEndStreamsOnShutdown(t *testing.T) {
	ctx, stop := context.WithCancel(context.Background())
	ended := make(chan string, 2)
	h := endStreamsOn(ctx, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		select {
		case <-r.Context().Done():
			ended <- r.URL.Path + " cut"
		case <-time.After(200 * time.Millisecond):
			ended <- r.URL.Path + " finished"
		}
	}))
	go h.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest(http.MethodGet, "/api/v1/events", nil))
	go h.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest(http.MethodGet, "/api/v1/read/chapters/1/pages/2", nil))
	time.Sleep(20 * time.Millisecond)
	stop()
	got := map[string]bool{<-ended: true, <-ended: true}
	if !got["/api/v1/events cut"] || !got["/api/v1/read/chapters/1/pages/2 finished"] {
		t.Fatalf("shutdown should cut the stream and let the page finish, got %v", got)
	}
}

func TestCheckCommand(t *testing.T) {
	for _, tc := range []struct {
		args   string
		worker bool
		code   int
		done   bool
		out    string // on stdout
		err    string // on stderr
	}{
		{args: ""},
		{args: "", worker: true},
		{args: "version"},
		{args: "healthcheck", worker: true},
		{args: "storage migrate --dry-run"},
		{args: "repair page-order"},
		{args: "env --markdown"},
		{args: "openapi"},
		{args: "bench"},
		{args: "help", done: true, out: "Usage: mangarr"},
		{args: "--help", worker: true, done: true, out: "Usage: mangarr"},
		{args: "hlep", code: 2, done: true, err: `unknown command "hlep"`},
		{args: "--port 1", code: 2, done: true, err: `unknown command "--port"`},
		{args: "serve", worker: true, code: 2, done: true, err: `unknown command "serve"`},
		{args: "storage migrate", worker: true, code: 2, done: true, err: `a worker has no command "storage"`},
	} {
		var out, errOut bytes.Buffer
		code, done := checkCommand(strings.Fields(tc.args), tc.worker, &out, &errOut)
		if code != tc.code || done != tc.done {
			t.Errorf("%q (worker %v): got code %d, done %v", tc.args, tc.worker, code, done)
		}
		if !strings.Contains(out.String(), tc.out) || (tc.out == "" && out.Len() > 0) {
			t.Errorf("%q: stdout %q", tc.args, out.String())
		}
		if !strings.Contains(errOut.String(), tc.err) || (tc.err == "" && errOut.Len() > 0) {
			t.Errorf("%q: stderr %q", tc.args, errOut.String())
		}
	}
}
