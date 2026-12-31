package api_test

import (
	"bufio"
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/Asion001/mangarr/internal/api"
	"github.com/Asion001/mangarr/internal/model"
)

// TestEventsHello: the stream opens with a hello event naming the build,
// which the web app uses to spot a server update.
func TestEventsHello(t *testing.T) {
	srv, _ := newServer(t, true)
	resp, err := http.Get(srv.URL + "/api/v1/events")
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	sc := bufio.NewScanner(resp.Body)
	var event string
	for sc.Scan() {
		line := sc.Text()
		if v, ok := strings.CutPrefix(line, "event: "); ok {
			event = v
		}
		if v, ok := strings.CutPrefix(line, "data: "); ok {
			if event != "hello" {
				t.Fatalf("first event is %q, want hello", event)
			}
			var e struct {
				Payload struct {
					Build string `json:"build"`
				} `json:"payload"`
			}
			if err := json.Unmarshal([]byte(v), &e); err != nil || e.Payload.Build == "" {
				t.Fatalf("hello payload %s: %v", v, err)
			}
			return
		}
	}
	t.Fatal("stream ended before hello")
}

// TestEventsEndWithTheSession: an open stream doesn't outlive the sign-in it
// was opened with.
func TestEventsEndWithTheSession(t *testing.T) {
	defer api.SetEventsPing(20 * time.Millisecond)()
	srv, a := newServer(t, false)
	c := session(t, srv.URL)
	req, _ := http.NewRequest(http.MethodGet, srv.URL+"/api/v1/events", nil)
	req.AddCookie(c)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	ended := make(chan struct{})
	go func() {
		_, _ = io.Copy(io.Discard, resp.Body)
		close(ended)
	}()
	select {
	case <-ended:
		t.Fatal("the stream ended while signed in")
	case <-time.After(200 * time.Millisecond):
	}
	if _, err := a.DB.NewDelete().Model((*model.Session)(nil)).Where("1 = 1").Exec(t.Context()); err != nil {
		t.Fatal(err)
	}
	a.Auth.Invalidate()
	select {
	case <-ended:
	case <-time.After(5 * time.Second):
		t.Fatal("the stream stays open after signing out")
	}
}
