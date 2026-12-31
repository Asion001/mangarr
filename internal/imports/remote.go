package imports

import (
	"archive/zip"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"strconv"
	"strings"
	"time"

	"github.com/Asion001/mangarr/internal/backupimport"
	"github.com/Asion001/mangarr/internal/netguard"
)

// ExportPath is where a Mangarr server gives its library to another one.
const ExportPath = "/api/v1/library/export"

// ChecksumHeader is the SHA-256 of a chapter file, as the server recorded it.
const ChecksumHeader = "X-Checksum-Sha256"

// RemoteError is a problem with the other Mangarr server, in words for the
// person importing.
type RemoteError struct {
	Message string
	Stop    bool // nothing can be read from it for now
	Gone    bool // it doesn't have what was asked for, now or later
}

func (e *RemoteError) Error() string { return e.Message }

func stopped(format string, args ...any) error {
	return &RemoteError{Message: fmt.Sprintf(format, args...), Stop: true}
}

// remote is another Mangarr server and the API key to it.
type remote struct {
	base *url.URL
	key  string
}

func newRemote(address, key string) (*remote, error) {
	address, key = strings.TrimSpace(address), strings.TrimSpace(key)
	if key == "" {
		return nil, stopped("enter the other server's API key")
	}
	if !strings.Contains(address, "://") {
		address = "http://" + address
	}
	u, err := url.Parse(address)
	if err != nil || u.Host == "" || (u.Scheme != "http" && u.Scheme != "https") {
		return nil, stopped("enter the other server's address, like http://192.168.1.10:8787")
	}
	// only the address: no login, query or fragment of a pasted link
	return &remote{base: &url.URL{Scheme: u.Scheme, Host: u.Host, Path: strings.TrimRight(u.Path, "/")}, key: key}, nil
}

func (r *remote) host() string { return r.base.Host }

// remoteClient reaches the other server. Loopback and private addresses stay
// allowed, unlike in netguard.Client: both servers are often on one machine
// or in one home network, and only an administrator can enter the address.
// Link-local and cloud metadata addresses are refused when connecting, so a
// DNS name or a redirect can't lead there; there is no proxy, which would
// connect without that check. The key gives full control of the other
// server, so it is never taken along to another host.
var remoteClient = &http.Client{
	Transport: &http.Transport{
		DialContext:           (&net.Dialer{Timeout: 15 * time.Second, KeepAlive: 30 * time.Second, Control: netguard.RefuseLinkLocal}).DialContext,
		TLSHandshakeTimeout:   15 * time.Second,
		ResponseHeaderTimeout: 5 * time.Minute, // a big library takes a while to put together
		IdleConnTimeout:       time.Minute,
		MaxIdleConnsPerHost:   copyAtOnce,
	},
	CheckRedirect: func(req *http.Request, via []*http.Request) error {
		first := via[0].URL
		if len(via) > 5 || req.URL.Hostname() != first.Hostname() || (first.Scheme == "https" && req.URL.Scheme != "https") {
			return fmt.Errorf("the address leads to %s://%s", req.URL.Scheme, req.URL.Host)
		}
		return nil
	},
}

func (r *remote) get(ctx context.Context, path string) (*http.Response, error) {
	u := *r.base
	u.Path += path
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u.String(), nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("X-Api-Key", r.key)
	resp, err := remoteClient.Do(req)
	if err != nil {
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		var ue *url.Error
		if errors.As(err, &ue) {
			err = ue.Err // the address is in the message already
		}
		return nil, stopped("%s can't be reached: %v", r.host(), err)
	}
	if resp.StatusCode == http.StatusOK {
		return resp, nil
	}
	resp.Body.Close()
	switch {
	case resp.StatusCode == http.StatusUnauthorized || resp.StatusCode == http.StatusForbidden:
		return nil, stopped("%s doesn't accept the API key; copy it from Settings there", r.host())
	case resp.StatusCode == http.StatusNotFound:
		return nil, &RemoteError{Message: fmt.Sprintf("%s doesn't have it any more", r.host()), Gone: true}
	case resp.StatusCode == http.StatusTooManyRequests || resp.StatusCode >= 500:
		return nil, stopped("%s answered %s", r.host(), resp.Status)
	}
	return nil, &RemoteError{Message: fmt.Sprintf("%s answered %s", r.host(), resp.Status)}
}

// remoteLibrary reads the other server's library.
func (s *Service) remoteLibrary(ctx context.Context, r *remote) (*backupimport.Backup, error) {
	resp, err := r.get(ctx, ExportPath)
	if err != nil {
		var re *RemoteError
		if errors.As(err, &re) && !re.Stop {
			return nil, stopped("%s can't share its library: it isn't a Mangarr server, or it needs an update first", r.host())
		}
		return nil, err
	}
	defer resp.Body.Close()
	if !strings.HasPrefix(resp.Header.Get("Content-Type"), "application/zip") {
		return nil, stopped("%s can't share its library: it isn't a Mangarr server, or it needs an update first", r.host())
	}
	path, n, _, err := s.fetch(resp.Body, maxRemoteLibrary)
	if err != nil {
		return nil, stopped("reading the library of %s stopped: %v", r.host(), err)
	}
	defer os.Remove(path)
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	zr, err := zip.NewReader(f, n)
	if err != nil {
		return nil, stopped("reading the library of %s stopped before its end", r.host())
	}
	b, err := backupimport.ReadLibrary(zr)
	if err != nil {
		return nil, stopped("%s: %v", r.host(), err)
	}
	return b, nil
}

const maxRemoteLibrary = 512 << 20

// TempPattern names temporary files in Dir; a restart removes leftovers.
const TempPattern = ".temp-*.partial"

// fetch saves body to a temporary file and returns its size and checksum.
func (s *Service) fetch(body io.Reader, limit int64) (path string, size int64, sum string, err error) {
	if err := os.MkdirAll(s.Dir, 0o750); err != nil {
		return "", 0, "", localError{err}
	}
	tmp, err := os.CreateTemp(s.Dir, TempPattern)
	if err != nil {
		return "", 0, "", localError{err}
	}
	h := sha256.New()
	w := &writeErr{w: tmp}
	size, err = io.Copy(io.MultiWriter(w, h), io.LimitReader(body, limit+1))
	if w.err != nil {
		err = localError{w.err}
	} else if err == nil && size > limit {
		err = errors.New("it is bigger than expected")
	}
	if cerr := tmp.Close(); err == nil && cerr != nil {
		err = localError{cerr}
	}
	if err != nil {
		_ = os.Remove(tmp.Name())
		return "", 0, "", err
	}
	return tmp.Name(), size, hex.EncodeToString(h.Sum(nil)), nil
}

// localError is a problem on this server (a full disk), not with the file.
type localError struct{ error }

func (e localError) Unwrap() error { return e.error }

// writeErr remembers a failed write, to tell it from a failed read.
type writeErr struct {
	w   io.Writer
	err error
}

func (w *writeErr) Write(p []byte) (int, error) {
	n, err := w.w.Write(p)
	if err != nil {
		w.err = err
	}
	return n, err
}

// chapterFile downloads a chapter file and checks it against what the other
// server says about it. Its sha256 is returned.
func (s *Service) chapterFile(ctx context.Context, r *remote, chapterID int64) (path string, size int64, sum string, err error) {
	ctx, cancel := context.WithTimeout(ctx, 30*time.Minute)
	defer cancel()
	resp, err := r.get(ctx, ExportPath+"/chapters/"+strconv.FormatInt(chapterID, 10)+"/file")
	if err != nil {
		return "", 0, "", err
	}
	defer resp.Body.Close()
	limit := int64(maxChapterFile)
	if resp.ContentLength > 0 {
		limit = min(limit, resp.ContentLength)
	}
	path, size, sum, err = s.fetch(resp.Body, limit)
	if err != nil {
		return "", 0, "", err
	}
	want := resp.Header.Get(ChecksumHeader)
	if (resp.ContentLength >= 0 && size != resp.ContentLength) || (want != "" && !strings.EqualFold(want, sum)) {
		_ = os.Remove(path)
		return "", 0, "", &RemoteError{Message: "the file arrived damaged (its size or checksum is wrong)"}
	}
	return path, size, sum, nil
}

const maxChapterFile = 4 << 30
