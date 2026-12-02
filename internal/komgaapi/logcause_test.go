package komgaapi

import (
	"bytes"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// TestFailedRequestLogsCause: a 500 is logged with the message the client
// got, so the log says why it failed.
func TestFailedRequestLogsCause(t *testing.T) {
	var buf bytes.Buffer
	s := &Service{deps: Deps{Log: slog.New(slog.NewTextHandler(&buf, nil))}}
	h := s.logRequests(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		writeError(w, r, http.StatusInternalServerError, "database is locked")
	}))
	h.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest(http.MethodPost, "/api/v1/books/list", nil))
	if !strings.Contains(buf.String(), `err="database is locked"`) {
		t.Fatalf("log = %s", buf.String())
	}
}
