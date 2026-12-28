package worker

import (
	"context"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"
)

func TestOutputIsSentAgainAfterAHiccup(t *testing.T) {
	old := uploadRetries
	uploadRetries = []time.Duration{0, 0, 0}
	defer func() { uploadRetries = old }()
	for _, tc := range []struct {
		name  string
		fail  int // the status of the first answers
		times int32
		calls int32
		ok    bool
	}{
		{"timeout once", http.StatusRequestTimeout, 1, 2, true},
		{"proxy error twice", http.StatusBadGateway, 2, 3, true},
		{"always timing out", http.StatusRequestTimeout, 99, 4, false},
		{"task taken away", http.StatusConflict, 99, 1, false},
		{"refused", http.StatusUnprocessableEntity, 99, 1, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var calls atomic.Int32
			srv := httptest.NewServer(http.HandlerFunc(func(rw http.ResponseWriter, r *http.Request) {
				if calls.Add(1) <= tc.times {
					rw.WriteHeader(tc.fail)
					return
				}
				rw.WriteHeader(http.StatusNoContent)
			}))
			defer srv.Close()
			w := &Worker{cfg: Config{ServerURL: srv.URL, HTTP: srv.Client()}}
			err := w.output(context.Background(), 1, []byte("pages"))
			if (err == nil) != tc.ok || calls.Load() != tc.calls {
				t.Fatalf("err = %v after %d calls, want ok=%v after %d", err, calls.Load(), tc.ok, tc.calls)
			}
		})
	}
}
