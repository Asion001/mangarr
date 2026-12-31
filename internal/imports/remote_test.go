package imports

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/Asion001/mangarr/internal/backupimport"
	"github.com/Asion001/mangarr/internal/model"
)

// TestRemoteKeyStaysWithItsServer: the key gives full control of the other
// server, so a redirect never takes it anywhere else.
func TestRemoteKeyStaysWithItsServer(t *testing.T) {
	leaked := false
	elsewhere := httptest.NewServer(http.HandlerFunc(func(_ http.ResponseWriter, r *http.Request) { leaked = true }))
	defer elsewhere.Close()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, strings.Replace(elsewhere.URL, "127.0.0.1", "localhost", 1), http.StatusFound)
	}))
	defer srv.Close()
	r, err := newRemote(srv.URL, "secret")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := r.get(context.Background(), ExportPath); err == nil || leaked {
		t.Fatalf("followed: %v (reached the other host: %v)", err, leaked)
	}
}

func TestRemoteAddress(t *testing.T) {
	for in, want := range map[string]string{
		"192.168.1.10:8787":                 "http://192.168.1.10:8787",
		" https://manga.example.com/ ":      "https://manga.example.com",
		"https://example.com/mangarr/?x=1#": "https://example.com/mangarr",
		"https://me:pw@example.com":         "https://example.com",
	} {
		r, err := newRemote(in, "k")
		if err != nil || r.base.String() != want {
			t.Errorf("%q: %v %v", in, r, err)
		}
	}
	for _, in := range []string{"", "ftp://example.com", "http://"} {
		if _, err := newRemote(in, "k"); err == nil {
			t.Errorf("%q accepted", in)
		}
	}
}

// TestChapterFileChecked: a file that isn't what the other server recorded
// is refused, and one it no longer has isn't asked for again.
func TestChapterFileChecked(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.Header.Get("X-Api-Key") != "k":
			w.WriteHeader(http.StatusUnauthorized)
		case strings.Contains(r.URL.Path, "/1/"):
			w.Header().Set(ChecksumHeader, "00")
			_, _ = io.WriteString(w, "data")
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer srv.Close()
	s := &Service{Dir: t.TempDir()}
	r, _ := newRemote(srv.URL, "k")
	var re *RemoteError
	if _, _, _, err := s.chapterFile(context.Background(), r, 1); !asRemote(err, &re) || re.Stop || re.Gone {
		t.Errorf("damaged: %v", err)
	}
	if _, _, _, err := s.chapterFile(context.Background(), r, 2); !asRemote(err, &re) || !re.Gone {
		t.Errorf("gone: %v", err)
	}
	r.key = "old"
	if _, _, _, err := s.chapterFile(context.Background(), r, 1); !asRemote(err, &re) || !re.Stop {
		t.Errorf("wrong key: %v", err)
	}
	srv.Close()
	if _, _, _, err := s.chapterFile(context.Background(), r, 1); !asRemote(err, &re) || !re.Stop {
		t.Errorf("server away: %v", err)
	}
}

func asRemote(err error, re **RemoteError) bool {
	e, ok := err.(*RemoteError)
	*re = e
	return ok
}

func TestMonitoringTitlesOnly(t *testing.T) {
	if monitoring(model.ImportOptions{Chapters: model.ChaptersNone, Monitor: model.MonitorAll}, backupMangarr())(backupMangarr().Chapters[0]) {
		t.Error("titles only still downloads old chapters")
	}
	if !monitoring(model.ImportOptions{Chapters: model.ChaptersCopy, Monitor: model.MonitorKeep}, backupMangarr())(backupMangarr().Chapters[0]) {
		t.Error("kept monitoring is lost")
	}
}

func backupMangarr() backupimport.BackupManga {
	return backupimport.BackupManga{Title: "T", Mangarr: &backupimport.MangarrTitle{}, Chapters: []backupimport.BackupChapter{
		{Number: 1, Mangarr: &backupimport.MangarrChapter{ID: 1, Key: "1", Monitored: true}}}}
}

func TestRemoteRefusesLinkLocal(t *testing.T) {
	r, _ := newRemote("http://169.254.169.254", "k")
	if _, err := r.get(context.Background(), ExportPath); err == nil || !strings.Contains(err.Error(), "address not allowed") {
		t.Fatalf("link-local: %v", err)
	}
}
