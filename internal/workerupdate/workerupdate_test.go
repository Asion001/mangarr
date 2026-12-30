package workerupdate

import (
	"archive/zip"
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

func TestNewer(t *testing.T) {
	for _, c := range []struct {
		target, current string
		want            bool
	}{
		{"v1.2.4", "v1.2.3", true},
		{"v1.10.0", "v1.9.9", true},
		{"v2.0.0", "v1.99.99", true},
		{"v1.2.3", "v1.2.3", false},
		{"v1.2.2", "v1.2.3", false}, // never backwards
		{"v1.3.0", "v1.3.0-rc.1", true},
		{"v1.3.0-rc.2", "v1.3.0-rc.1", true},
		{"v1.3.0-rc.10", "v1.3.0-rc.9", true},
		{"v1.3.0-rc.1", "v1.3.0", false},
		{"v1.3.0", "main", false},              // a branch build is left alone
		{"main", "v1.2.0", false},              // and offers nothing
		{"v1.3.0", "dev", false},               // a local build too
		{"v1.3.0-4-gabc1234", "v1.2.0", false}, // git describe past a tag
		{"v1.3.0", "v1.2.0-4-gabc1234", false},
		{"v1.3.0-dirty", "v1.2.0", false},
		{"1.3.0", "v1.2.0", false},
	} {
		if got := Newer(c.target, c.current); got != c.want {
			t.Errorf("Newer(%q, %q) = %v, want %v", c.target, c.current, got, c.want)
		}
	}
}

func TestLater(t *testing.T) {
	b := func(v, build, commit string) Build { return Build{Version: v, Build: build, Commit: commit} }
	for _, c := range []struct {
		name           string
		server, worker Build
		want           bool
	}{
		{"later run on main", b("main", "120", "bbb"), b("main", "118", "aaa"), true},
		{"a release after a main build", b("v1.3.0", "121", "ccc"), b("main", "118", "aaa"), true},
		{"a main build after a release", b("main", "125", "ddd"), b("v1.3.0", "121", "ccc"), true},
		{"same run", b("main", "120", "bbb"), b("main", "120", "bbb"), false},
		{"never backwards", b("main", "118", "aaa"), b("main", "120", "bbb"), false},
		{"same commit, re-run", b("main", "121", "bbb"), b("main", "120", "bbb"), false},
		{"a local server", b("dev", "local", "x"), b("main", "120", "bbb"), false},
		{"a local worker", b("main", "120", "bbb"), b("dev", "local", "x"), false},
		{"an older worker, by release", b("v1.3.0", "121", "ccc"), b("v1.2.0", "", ""), true},
		{"an older worker on main", b("main", "121", "ccc"), b("main", "", ""), false},
	} {
		if got := Later(c.server, c.worker); got != c.want {
			t.Errorf("%s: Later = %v, want %v", c.name, got, c.want)
		}
	}
}

func TestFor(t *testing.T) {
	server := Build{Version: "main", Build: "120", Commit: "bbb"}
	worker := Build{Version: "main", Build: "118", Commit: "aaa"}
	const tmpl = "https://example.test/releases/download/build-{build}/{zip}"
	o := For(server, worker, "windows/amd64", tmpl, "ghcr.io/someone/mangarr")
	if o == nil {
		t.Fatal("no offer")
	}
	if o.URL != "https://example.test/releases/download/build-120/mangarr-worker-windows-amd64.zip" || o.Checksum != o.URL+".sha256" {
		t.Errorf("zip %q, checksum %q", o.URL, o.Checksum)
	}
	if o.Image != "ghcr.io/someone/mangarr:main" || o.ID() != "main build 120" {
		t.Errorf("image %q, id %q", o.Image, o.ID())
	}
	if o := For(Build{Version: "v1.3.0", Build: "121"}, worker, "linux/amd64", "", ""); o == nil || o.URL != "" || o.Image != "" {
		t.Errorf("a build that says nothing of where it is published: %+v", o)
	}
	if o := For(server, worker, "linux/arm64", tmpl, ""); o == nil || o.URL != "" {
		t.Errorf("a platform without a zip: %+v", o)
	}
	if o := For(server, server, "linux/amd64", tmpl, ""); o != nil {
		t.Errorf("same build: %+v", o)
	}
}

// publish serves a worker zip holding program and its checksum.
func publish(t *testing.T, program []byte, sum string) *httptest.Server {
	t.Helper()
	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)
	for name, data := range map[string][]byte{
		"mangarr-worker-test/mangarr-worker":                        program,
		"mangarr-worker-test/README.txt":                            []byte("hi"),
		"mangarr-worker-test/upscalers/waifu2x/waifu2x-ncnn-vulkan": []byte("x"),
		"mangarr-worker-test/upscalers/opencomic/upscayl-bin":       []byte("new tool"),
		"mangarr-worker-test/upscalers/opencomic/models/2x.bin":     []byte("model"),
		"mangarr-worker-test/upscalers/opencomic/../../escaped":     []byte("no"),
		"mangarr-worker-test/encoders/avifenc":                      []byte("new avifenc"),
		"mangarr-worker-test/encoders/cwebp":                        []byte("new cwebp"),
		"mangarr-worker-test/onnxruntime/libonnxruntime.so":         []byte("new ort"),
	} {
		f, err := zw.Create(name)
		if err != nil {
			t.Fatal(err)
		}
		_, _ = f.Write(data)
	}
	if err := zw.Close(); err != nil {
		t.Fatal(err)
	}
	if sum == "" {
		h := sha256.Sum256(buf.Bytes())
		sum = hex.EncodeToString(h[:])
	}
	srv := httptest.NewServer(http.HandlerFunc(func(rw http.ResponseWriter, r *http.Request) {
		switch {
		case strings.HasSuffix(r.URL.Path, ".sha256"):
			_, _ = rw.Write([]byte(sum + "  w.zip\n"))
		default:
			_, _ = rw.Write(buf.Bytes())
		}
	}))
	t.Cleanup(srv.Close)
	return srv
}

func script(version string) []byte { return []byte("#!/bin/sh\necho " + version + " build 7 abc\n") }

var (
	running = Build{Version: "v1.2.0", Build: "7", Commit: "abc"}
	offered = Build{Version: "v1.3.0", Build: "7", Commit: "abc"}
)

func installed(t *testing.T) string {
	t.Helper()
	if runtime.GOOS == "windows" {
		t.Skip("the stand-in program is a shell script")
	}
	dir := t.TempDir()
	exe := filepath.Join(dir, "mangarr-worker")
	if err := os.WriteFile(exe, script("v1.2.0"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(filepath.Join(dir, "encoders"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "encoders", "avifenc"), []byte("old avifenc"), 0o755); err != nil {
		t.Fatal(err)
	}
	return exe
}

// encoderFiles lists the encoders folder next to exe as name=content.
func encoderFiles(t *testing.T, exe string, folder string) []string {
	t.Helper()
	dir := filepath.Join(filepath.Dir(exe), folder)
	entries, _ := os.ReadDir(dir)
	var out []string
	for _, e := range entries {
		data, _ := os.ReadFile(filepath.Join(dir, e.Name()))
		out = append(out, e.Name()+"="+string(data))
	}
	return out
}

func offerFrom(srv *httptest.Server) Offer {
	Template, Platform = srv.URL+"/w.zip", Zipped[0] // where this test publishes
	return Offer{Build: offered, URL: srv.URL + "/w.zip", Checksum: srv.URL + "/w.zip.sha256"}
}

func TestApplyRefusesAnotherPlace(t *testing.T) {
	exe := installed(t)
	srv := publish(t, script("v1.3.0"), "")
	o := offerFrom(srv)
	Template = "https://releases.example/{version}/{zip}"
	if err := Apply(context.Background(), srv.Client(), o, exe, running); err == nil {
		t.Fatal("expected the download to be refused")
	}
	if got, _ := os.ReadFile(exe); bytes.Equal(got, script("v1.3.0")) {
		t.Fatal("the program was replaced")
	}
}

func TestApplyKeepsRuntime(t *testing.T) {
	exe := installed(t)
	ort := filepath.Join(filepath.Dir(exe), "onnxruntime")
	if err := os.Mkdir(ort, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(ort, "libonnxruntime.so"), []byte("old ort"), 0o755); err != nil {
		t.Fatal(err)
	}
	srv := publish(t, script("v1.3.0"), "")
	if err := Apply(context.Background(), srv.Client(), offerFrom(srv), exe, running); err != nil {
		t.Fatal(err)
	}
	if got := strings.Join(encoderFiles(t, exe, "onnxruntime"), ","); got != "libonnxruntime.so=old ort" {
		t.Errorf("onnxruntime: %s", got)
	}
}

// TestApplyAddsNewUpscalers: an upscaler that came after the worker was
// installed is added to its upscalers folder, and what is there is kept.
func TestApplyAddsNewUpscalers(t *testing.T) {
	exe := installed(t)
	tools := filepath.Join(filepath.Dir(exe), "upscalers")
	update := func() {
		t.Helper()
		srv := publish(t, script("v1.3.0"), "")
		if err := Apply(context.Background(), srv.Client(), offerFrom(srv), exe, running); err != nil {
			t.Fatal(err)
		}
	}
	update()
	if _, err := os.Stat(tools); err == nil {
		t.Fatal("a worker without an upscalers folder got one")
	}
	if err := os.MkdirAll(filepath.Join(tools, "waifu2x"), 0o755); err != nil {
		t.Fatal(err)
	}
	update()
	if got, _ := os.ReadFile(filepath.Join(tools, "opencomic", "models", "2x.bin")); string(got) != "model" {
		t.Errorf("the model is %q", got)
	}
	if got := encoderFiles(t, exe, "upscalers/waifu2x"); len(got) != 0 {
		t.Errorf("waifu2x was changed: %v", got)
	}
	if _, err := os.Stat(filepath.Join(filepath.Dir(exe), "escaped")); err == nil {
		t.Error("a file landed outside its folder")
	}
	tool := filepath.Join(tools, "opencomic", "upscayl-bin")
	if err := os.WriteFile(tool, []byte("mine"), 0o755); err != nil {
		t.Fatal(err)
	}
	update()
	if got, _ := os.ReadFile(tool); string(got) != "mine" {
		t.Errorf("the tool there was replaced by %q", got)
	}
}

func TestApplyThenConfirm(t *testing.T) {
	exe := installed(t)
	srv := publish(t, script("v1.3.0"), "")
	if err := Apply(context.Background(), srv.Client(), offerFrom(srv), exe, running); err != nil {
		t.Fatal(err)
	}
	if got, _ := os.ReadFile(exe); !bytes.Equal(got, script("v1.3.0")) {
		t.Errorf("the program is %q", got)
	}
	if got, _ := os.ReadFile(exe + ".old"); !bytes.Equal(got, script("v1.2.0")) {
		t.Errorf("the backup is %q", got)
	}
	if got := strings.Join(encoderFiles(t, exe, "encoders"), ","); got != "avifenc=new avifenc,cwebp=new cwebp" {
		t.Errorf("encoders: %s", got)
	}
	if got := strings.Join(encoderFiles(t, exe, "encoders.old"), ","); got != "avifenc=old avifenc" {
		t.Errorf("encoders kept: %s", got)
	}
	if got := strings.Join(encoderFiles(t, exe, "onnxruntime"), ","); got != "libonnxruntime.so=new ort" {
		t.Errorf("onnxruntime added: %s", got)
	}
	if back, m, err := Settle(exe); err != nil || back || m.Starts != 1 || m.To != "v1.3.0 build 7" || m.From != "v1.2.0 build 7" {
		t.Errorf("Settle = %v %+v %v", back, m, err)
	}
	Confirm(exe)
	for _, f := range []string{exe + ".old", exe + ".update", filepath.Join(filepath.Dir(exe), "encoders.old")} {
		if _, err := os.Stat(f); err == nil {
			t.Errorf("%s is still there", filepath.Base(f))
		}
	}
	if back, _, _ := Settle(exe); back {
		t.Error("rolled back a confirmed update")
	}
}

// Anything wrong with the download leaves the program as it was.
func TestApplyRefuses(t *testing.T) {
	for name, srv := range map[string]func(*testing.T) *httptest.Server{
		"bad checksum":  func(t *testing.T) *httptest.Server { return publish(t, script("v1.3.0"), strings.Repeat("ab", 32)) },
		"wrong version": func(t *testing.T) *httptest.Server { return publish(t, script("v1.2.9"), "") },
		"wrong build": func(t *testing.T) *httptest.Server {
			return publish(t, []byte("#!/bin/sh\necho v1.3.0 build 6 abc\n"), "")
		},
		"not runnable": func(t *testing.T) *httptest.Server { return publish(t, []byte("\x7fELFgarbage"), "") },
	} {
		t.Run(name, func(t *testing.T) {
			exe := installed(t)
			s := srv(t)
			if err := Apply(context.Background(), s.Client(), offerFrom(s), exe, running); err == nil {
				t.Fatal("applied")
			}
			if got, _ := os.ReadFile(exe); !bytes.Equal(got, script("v1.2.0")) {
				t.Errorf("the program changed to %q", got)
			}
			if got := strings.Join(encoderFiles(t, exe, "encoders"), ","); got != "avifenc=old avifenc" {
				t.Errorf("encoders changed: %s", got)
			}
			entries, _ := os.ReadDir(filepath.Dir(exe))
			if len(entries) != 2 {
				var names []string
				for _, e := range entries {
					names = append(names, e.Name())
				}
				t.Errorf("left behind: %v", names)
			}
		})
	}
}

// An update that never reaches its server is undone after a few starts,
// and that version is skipped from then on.
func TestSettleRollsBack(t *testing.T) {
	exe := installed(t)
	srv := publish(t, script("v1.3.0"), "")
	if err := Apply(context.Background(), srv.Client(), offerFrom(srv), exe, running); err != nil {
		t.Fatal(err)
	}
	for i := 1; i <= maxStarts; i++ {
		if back, _, err := Settle(exe); back || err != nil {
			t.Fatalf("start %d: rolled back %v, %v", i, back, err)
		}
	}
	back, _, err := Settle(exe)
	if !back || err != nil {
		t.Fatalf("Settle = %v, %v; want a rollback", back, err)
	}
	if got, _ := os.ReadFile(exe); !bytes.Equal(got, script("v1.2.0")) {
		t.Errorf("the program is %q after the rollback", got)
	}
	if got := strings.Join(encoderFiles(t, exe, "encoders"), ","); got != "avifenc=old avifenc" {
		t.Errorf("encoders after the rollback: %s", got)
	}
	if Skipped(exe) != "v1.3.0 build 7" {
		t.Errorf("skipped %q", Skipped(exe))
	}
}

func TestApplyRefusesOddVersions(t *testing.T) {
	exe := installed(t)
	srv := publish(t, script("v1.3.0"), "")
	for _, b := range []Build{{Version: "v1.3.0/../../x", Build: "7", Commit: "abc"}, {Version: "..", Build: "7", Commit: "abc"}, {Version: "v1.3.0", Build: "7?x=", Commit: "abc"}, {Version: "v1.3.0", Build: "7", Commit: "a/b"}} {
		o := offerFrom(srv)
		o.Build = b
		if err := Apply(context.Background(), srv.Client(), o, exe, running); err == nil {
			t.Errorf("%+v was taken", b)
		}
	}
}
