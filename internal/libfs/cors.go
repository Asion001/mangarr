package libfs

import (
	"context"
	"crypto/md5"
	"encoding/base64"
	"encoding/xml"
	"io"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"
)

// Browsers read pages straight from the bucket (the web reader's service
// worker asks for byte ranges of a chapter's archive), which needs the
// bucket to allow the site's origin (CORS).

type corsRule struct {
	AllowedOrigin []string `xml:"AllowedOrigin"`
	AllowedMethod []string `xml:"AllowedMethod"`
	AllowedHeader []string `xml:"AllowedHeader"`
	ExposeHeader  []string `xml:"ExposeHeader"`
	MaxAgeSeconds int      `xml:"MaxAgeSeconds"`
}

type corsConfiguration struct {
	XMLName xml.Name   `xml:"CORSConfiguration"`
	Rules   []corsRule `xml:"CORSRule"`
}

// SetCORS lets browsers on origins GET and HEAD the bucket's objects with a
// Range header, replacing the bucket's CORS rules.
func (s *S3) SetCORS(ctx context.Context, origins []string) error {
	return s.putCORS(ctx, corsConfiguration{Rules: []corsRule{readerRule(origins)}})
}

// readerRule lets the web reader on origins read byte ranges.
func readerRule(origins []string) corsRule {
	return corsRule{
		AllowedOrigin: origins,
		AllowedMethod: []string{http.MethodGet, http.MethodHead},
		AllowedHeader: []string{"Range"},
		ExposeHeader:  []string{"Content-Range", "Content-Length", "Content-Type", "ETag"},
		MaxAgeSeconds: 3600,
	}
}

// getCORS reads the bucket's CORS rules (none when it has no configuration).
func (s *S3) getCORS(ctx context.Context) (corsConfiguration, error) {
	var cfg corsConfiguration
	resp, err := s.c.do(ctx, http.MethodGet, "", url.Values{"cors": {""}}, nil, nil)
	if err != nil {
		return cfg, err
	}
	defer resp.Body.Close()
	if resp.StatusCode == http.StatusNotFound {
		return cfg, nil // NoSuchCORSConfiguration
	}
	if resp.StatusCode != http.StatusOK {
		return cfg, readS3Error(resp, "GET CORS", s.c.cfg.Bucket)
	}
	err = xml.NewDecoder(io.LimitReader(resp.Body, 1<<20)).Decode(&cfg)
	return cfg, err
}

// ensured remembers when EnsureCORS last touched an origin.
var ensured sync.Map

// EnsureCORS makes sure browsers on origin may read the bucket's byte
// ranges: when its preflight says no, the reader's rule is added next to
// the bucket's other rules. It does the work at most every ten minutes per
// origin and reports whether the origin is allowed afterwards.
func (s *S3) EnsureCORS(ctx context.Context, origin string) (bool, error) {
	if origin == "" {
		return false, nil
	}
	if s.CORSAllows(ctx, origin) {
		return true, nil
	}
	if at, ok := ensured.Load(origin); ok && time.Since(at.(time.Time)) < corsTTL {
		return false, nil
	}
	ensured.Store(origin, time.Now())
	cfg, err := s.getCORS(ctx)
	if err != nil {
		return false, err
	}
	cfg.XMLName = xml.Name{}
	cfg.Rules = append(cfg.Rules, readerRule([]string{origin}))
	if err := s.putCORS(ctx, cfg); err != nil {
		return false, err
	}
	return s.CORSAllows(ctx, origin), nil
}

func (s *S3) putCORS(ctx context.Context, cfg corsConfiguration) error {
	body, err := xml.Marshal(cfg)
	if err != nil {
		return err
	}
	body = append([]byte(xml.Header), body...)
	sum := md5.Sum(body)
	h := http.Header{}
	h.Set("Content-Md5", base64.StdEncoding.EncodeToString(sum[:]))
	h.Set("Content-Type", "application/xml")
	resp, err := s.c.do(ctx, http.MethodPut, "", url.Values{"cors": {""}}, h, bytesBody(body))
	if err != nil {
		return err
	}
	if resp.StatusCode != http.StatusOK && resp.StatusCode != http.StatusNoContent {
		return readS3Error(resp, "PUT CORS", s.c.cfg.Bucket)
	}
	_, _ = io.Copy(io.Discard, resp.Body)
	resp.Body.Close()
	s.corsMu.Lock()
	s.cors = map[string]corsAnswer{}
	s.corsMu.Unlock()
	return nil
}

type corsAnswer struct {
	ok bool
	at time.Time
}

// maxCORSOrigins bounds the origins asked about in one corsTTL: readers name
// theirs, and a server has a handful of addresses.
const maxCORSOrigins = 64

// corsTTL is how long a CORS check's answer is kept.
const corsTTL = 10 * time.Minute

// CORSAllows reports whether a browser on origin may read byte ranges of
// the bucket's objects, by asking as a browser would (a preflight). The
// answer is kept for a while.
func (s *S3) CORSAllows(ctx context.Context, origin string) bool {
	if origin == "" {
		return false
	}
	s.corsMu.Lock()
	if a, ok := s.cors[origin]; ok && time.Since(a.at) < corsTTL {
		s.corsMu.Unlock()
		return a.ok
	}
	for o, a := range s.cors {
		if time.Since(a.at) >= corsTTL {
			delete(s.cors, o)
		}
	}
	full := len(s.cors) >= maxCORSOrigins
	s.corsMu.Unlock()
	if full {
		return false // the pages come through the server
	}
	ok := s.preflight(ctx, origin)
	s.corsMu.Lock()
	if s.cors == nil {
		s.cors = map[string]corsAnswer{}
	}
	s.cors[origin] = corsAnswer{ok, time.Now()}
	s.corsMu.Unlock()
	return ok
}

func (s *S3) preflight(ctx context.Context, origin string) bool {
	ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	u := s.c.urlAt(s.c.public, s.c.prefix+".mangarr-cors-check", nil)
	req, err := http.NewRequestWithContext(ctx, http.MethodOptions, u.String(), nil)
	if err != nil {
		return false
	}
	req.URL = u
	req.Header.Set("Origin", origin)
	req.Header.Set("Access-Control-Request-Method", http.MethodGet)
	req.Header.Set("Access-Control-Request-Headers", "range")
	resp, err := s.c.http.Do(req)
	if err != nil {
		return false
	}
	resp.Body.Close()
	if resp.StatusCode >= 300 {
		return false
	}
	allow := resp.Header.Get("Access-Control-Allow-Origin")
	return allow == "*" || strings.EqualFold(allow, origin)
}

// CORSFor reports whether browsers on origin may read path's object
// straight from object storage; false for a file on the local disk.
func CORSFor(ctx context.Context, path, origin string) bool {
	s, ok := For(path).(*S3)
	return ok && s.CORSAllows(ctx, origin)
}

// corsState is embedded in S3.
type corsState struct {
	corsMu sync.Mutex
	cors   map[string]corsAnswer
}
