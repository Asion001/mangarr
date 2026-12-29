// Command mangarr is a Sonarr-style PVR for manga.
package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"runtime/debug"
	"strconv"
	"strings"
	"syscall"
	"time"

	"github.com/Asion001/mangarr/internal/api"
	"github.com/Asion001/mangarr/internal/app"
	"github.com/Asion001/mangarr/internal/config"
	"github.com/Asion001/mangarr/internal/envcfg"
	"github.com/Asion001/mangarr/internal/imageenc"
	"github.com/Asion001/mangarr/internal/libfs"
	"github.com/Asion001/mangarr/internal/logging"
	_ "github.com/Asion001/mangarr/internal/modules/all"
	"github.com/Asion001/mangarr/internal/upscaler"
	"github.com/Asion001/mangarr/internal/version"
	"github.com/Asion001/mangarr/internal/worker"
)

const usage = `Usage: mangarr [command]

Without a command it starts the server, or a worker with MANGARR_MODE=worker.

Commands:
  version      print the version
  env          list the environment variables it reads (--markdown for a table)
  healthcheck  check that the server on this machine answers
  bench        time the image encoders
  storage      copy the library to object storage, or set the bucket's CORS rules
  repair       put saved chapters' pages in the right order
  openapi      print the API description
  help         print this text

A worker knows only version, healthcheck and help.
`

// checkCommand answers help and refuses a command that doesn't exist, before
// anything starts: a mistyped one must not run a second server on the same
// data. done is false when the program should go on.
func checkCommand(args []string, isWorker bool, stdout, stderr io.Writer) (code int, done bool) {
	if len(args) == 0 {
		return 0, false
	}
	switch args[0] {
	case "help", "-h", "-help", "--help":
		fmt.Fprint(stdout, usage)
		return 0, true
	case "version", "healthcheck":
		return 0, false
	case "openapi", "bench", "storage", "repair", "env":
		if !isWorker {
			return 0, false
		}
		fmt.Fprintf(stderr, "mangarr: a worker has no command %q\n\n%s", args[0], usage)
		return 2, true
	}
	fmt.Fprintf(stderr, "mangarr: unknown command %q\n\n%s", args[0], usage)
	return 2, true
}

func main() {
	mode, modeErr := config.ModeFromEnv()
	isWorker := modeErr == nil && (mode == config.ModeWorker || mode == config.ModeUpscaler)
	if code, done := checkCommand(os.Args[1:], isWorker, os.Stdout, os.Stderr); done {
		os.Exit(code)
	}
	if modeErr == nil {
		switch mode {
		case config.ModeWorker:
			os.Exit(runWorker())
		case config.ModeUpscaler:
			// the old processing node: it is a worker now, and needs a key
			fmt.Fprintln(os.Stderr, "MANGARR_MODE=upscaler is deprecated: use MANGARR_MODE=worker with a key from System → Workers")
			os.Exit(runWorker())
		}
	}
	if len(os.Args) > 1 {
		switch os.Args[1] {
		case "version":
			fmt.Println(version.Version, "build", version.Build, version.Commit)
			return
		case "openapi":
			if err := dumpOpenAPI(); err != nil {
				fmt.Fprintln(os.Stderr, err)
				os.Exit(1)
			}
			return
		case "healthcheck":
			os.Exit(healthcheck())
		case "bench":
			os.Exit(bench(os.Args[2:]))
		case "storage":
			os.Exit(storage(os.Args[2:]))
		case "repair":
			os.Exit(repair(os.Args[2:]))
		case "env":
			if len(os.Args) > 2 && os.Args[2] == "--markdown" {
				envcfg.WriteMarkdown(os.Stdout)
			} else {
				envcfg.WriteText(os.Stdout, config.Environ())
			}
			return
		}
	}
	if err := run(); err != nil {
		if errors.Is(err, errRestart) {
			reexec()
		}
		fmt.Fprintln(os.Stderr, "fatal:", err)
		os.Exit(1)
	}
}

// errRestart ends run when the app asked to restart (e.g. after moving the
// database).
var errRestart = errors.New("restart requested")

// reexec replaces the process with a fresh copy of itself. If that isn't
// possible it exits, and the container's restart policy starts it again.
func reexec() {
	exe, err := os.Executable()
	if err == nil {
		err = syscall.Exec(exe, os.Args, os.Environ())
	}
	fmt.Fprintln(os.Stderr, "restart: couldn't re-execute, exiting for the restart policy:", err)
	os.Exit(3)
}

func run() error {
	cfg, err := config.Load()
	if err != nil {
		return err
	}
	var out io.Writer = os.Stdout
	if cfg.LogDir != "" {
		rot, err := logging.OpenRotating(cfg.LogDir, "mangarr", 5<<20, cfg.LogFiles)
		if err != nil {
			fmt.Fprintln(os.Stderr, "log files disabled:", err)
			cfg.LogDir = ""
		} else {
			defer rot.Close()
			out = io.MultiWriter(os.Stdout, rot)
			keepCrashes(cfg.LogDir)
		}
	}
	log, ring := logging.Setup(cfg.LogLevel, out)
	log.Info("starting mangarr", "version", version.Version, "build", version.Build, "commit", version.Commit, "data", cfg.DataDir, "listen", cfg.Listen)
	// a soft heap limit, as workers have: without one the heap grows to twice
	// what it holds before the collector runs, and a burst of page resizes
	// then takes the container past its memory limit
	if limit := worker.SetMemoryLimit(os.Getenv); limit > 0 {
		log.Info("go heap limited to half the container's memory", "mb", limit>>20)
	}

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	a, err := app.New(ctx, cfg, log, ring)
	if err != nil {
		return err
	}
	defer a.Close()
	if err := a.Start(ctx); err != nil {
		return err
	}

	// h2c: a reverse proxy in front (which is where TLS lives) can then speak
	// HTTP/2 to us and multiplex a reader's page requests over one connection.
	srv := &http.Server{Addr: cfg.Listen, Handler: endStreamsOn(ctx, api.New(a)), Protocols: cleartextHTTP2(), ReadHeaderTimeout: 10 * time.Second}
	errCh := make(chan error, 1)
	go func() { errCh <- srv.ListenAndServe() }()
	log.Info("http server listening", "addr", cfg.Listen)

	restart := false
	select {
	case <-ctx.Done():
	case <-a.RestartRequested():
		restart = true
		stop() // end SSE streams and background work
	case err := <-errCh:
		if !errors.Is(err, http.ErrServerClosed) {
			return err
		}
	}
	log.Info("shutting down")
	// Pages and answers already being sent get a moment to finish, so a
	// reader mid-chapter doesn't see broken images; then the rest are cut.
	// Short enough to leave the app time to close within docker's 10 s.
	shutdownCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := srv.Shutdown(shutdownCtx); err != nil {
		_ = srv.Close()
		if !restart && !errors.Is(err, context.DeadlineExceeded) {
			return err
		}
	}
	if restart {
		return errRestart
	}
	return nil
}

// endStreamsOn ends requests that stay open (the live event streams, a
// worker waiting for work) once ctx is done, so shutting down doesn't wait
// on them; every other request keeps going until it has its answer.
func endStreamsOn(ctx context.Context, next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !longLived(r) {
			next.ServeHTTP(w, r)
			return
		}
		rctx, cancel := context.WithCancel(r.Context())
		defer cancel()
		defer context.AfterFunc(ctx, cancel)()
		next.ServeHTTP(w, r.WithContext(rctx))
	})
}

func longLived(r *http.Request) bool {
	return strings.Contains(r.Header.Get("Accept"), "text/event-stream") ||
		strings.HasSuffix(r.URL.Path, "/events") || strings.HasSuffix(r.URL.Path, "/worker/lease")
}

// keepCrashes copies what the Go runtime prints when the process dies (a
// panic, or running out of memory) into crash.txt next to the logs: it goes
// to stderr only, which the log files and the diagnostics bundle never see.
func keepCrashes(dir string) {
	f, err := os.OpenFile(filepath.Join(dir, "crash.txt"), os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o644)
	if err != nil {
		return
	}
	defer f.Close() // SetCrashOutput keeps its own copy
	_ = debug.SetCrashOutput(f, debug.CrashOptions{})
}

// dumpOpenAPI prints the OpenAPI document (used to generate web client types).
func dumpOpenAPI() error {
	// the schema is committed and CI regenerates it with a plain build, so it
	// must not carry whatever version this binary was stamped with
	version.Version = "dev"
	dir, err := os.MkdirTemp("", "mangarr-openapi-*")
	if err != nil {
		return err
	}
	defer os.RemoveAll(dir)
	os.Setenv("MANGARR_DATA_DIR", dir)
	os.Setenv("MANGARR_DB", "sqlite://"+dir+"/openapi.db")
	cfg, err := config.Load()
	if err != nil {
		return err
	}
	log, ring := logging.Setup("error", os.Stderr)
	a, err := app.New(context.Background(), cfg, log, ring)
	if err != nil {
		return err
	}
	defer a.Close()
	h := api.New(a)
	rec := &captureWriter{header: http.Header{}}
	req, _ := http.NewRequest(http.MethodGet, "/api/openapi.json", nil)
	req.Header.Set("X-Api-Key", mustAPIKey(a))
	h.ServeHTTP(rec, req)
	if rec.status != 0 && rec.status != 200 {
		return fmt.Errorf("openapi: status %d", rec.status)
	}
	var out bytes.Buffer
	if err := json.Indent(&out, rec.body, "", "  "); err != nil {
		return err
	}
	out.WriteByte('\n')
	_, err = os.Stdout.Write(out.Bytes())
	return err
}

func mustAPIKey(a *app.App) string {
	g, err := a.Settings.General(context.Background())
	if err != nil {
		panic(err)
	}
	return g.APIKey
}

type captureWriter struct {
	header http.Header
	body   []byte
	status int
}

func (c *captureWriter) Header() http.Header { return c.header }
func (c *captureWriter) Write(b []byte) (int, error) {
	c.body = append(c.body, b...)
	return len(b), nil
}
func (c *captureWriter) WriteHeader(s int) { c.status = s }

// healthcheck is used by the Docker HEALTHCHECK (distroless has no curl).
func healthcheck() int {
	addr := os.Getenv("MANGARR_LISTEN")
	if addr == "" {
		addr = ":8787"
	}
	base := os.Getenv("MANGARR_URL_BASE")
	client := &http.Client{Timeout: 5 * time.Second}
	resp, err := client.Get("http://127.0.0.1" + addr + base + "/ping")
	if err != nil || resp.StatusCode != 200 {
		return 1
	}
	return 0
}

// bench runs `mangarr bench encode <chapter.cbz> [pages]`.
func bench(args []string) int {
	if len(args) < 2 || args[0] != "encode" {
		fmt.Fprintln(os.Stderr, "usage: mangarr bench encode <chapter.cbz> [max pages]")
		return 2
	}
	maxPages := 10
	if len(args) > 2 {
		if n, err := strconv.Atoi(args[2]); err == nil {
			maxPages = n
		}
	}
	enc := imageenc.Detect()
	formats := []string{"avif"}
	if _, ok := enc.Engine("jxl"); ok {
		formats = append(formats, "jxl")
	}
	if err := enc.Bench(context.Background(), args[1], formats, maxPages, os.Stdout); err != nil {
		fmt.Fprintln(os.Stderr, err)
		return 1
	}
	return 0
}

// repair runs `mangarr repair page-order`: it reads a JSON list of
// app.PageOrder from stdin and puts those chapter files' pages in the
// order given (for chapters a source sent with their pages shuffled).
func repair(args []string) int {
	if len(args) == 0 || args[0] != "page-order" {
		fmt.Fprintln(os.Stderr, "usage: mangarr repair page-order [--dry-run] < orders.json")
		return 2
	}
	fl := flag.NewFlagSet("repair page-order", flag.ContinueOnError)
	dry := fl.Bool("dry-run", false, "check the orders and say what would move, without writing")
	if err := fl.Parse(args[1:]); err != nil {
		return 2
	}
	var orders []app.PageOrder
	if err := json.NewDecoder(os.Stdin).Decode(&orders); err != nil {
		fmt.Fprintln(os.Stderr, "repair page-order: reading the orders:", err)
		return 2
	}
	cfg, err := config.Load()
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		return 1
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	if err := app.RepairPageOrder(ctx, cfg, orders, *dry, os.Stdout); err != nil {
		fmt.Fprintln(os.Stderr, "repair page-order:", err)
		return 1
	}
	return 0
}

// storage runs `mangarr storage migrate`: it copies the library from the
// local disk to the object storage set with MANGARR_STORAGE=s3.
func storage(args []string) int {
	if len(args) > 0 && args[0] == "cors" {
		return storageCORS(args[1:])
	}
	if len(args) == 0 || args[0] != "migrate" {
		fmt.Fprintln(os.Stderr, "usage: mangarr storage migrate [--dry-run] [--skip-recycle] [--workers N] [--from LIBRARY_PATH=LOCAL_PATH]...")
		fmt.Fprintln(os.Stderr, "       mangarr storage cors --origin https://manga.example.com [--origin …]")
		return 2
	}
	fl := flag.NewFlagSet("storage migrate", flag.ContinueOnError)
	dry := fl.Bool("dry-run", false, "list what would be copied without copying")
	workers := fl.Int("workers", 4, "files uploaded at once")
	skipRecycle := fl.Bool("skip-recycle", false, "leave the recycle bin behind")
	from := map[string]string{}
	fl.Func("from", "read a library folder from elsewhere on this machine: LIBRARY_PATH=LOCAL_PATH (repeatable)", func(v string) error {
		k, val, ok := strings.Cut(v, "=")
		if !ok || k == "" || val == "" {
			return errors.New("want LIBRARY_PATH=LOCAL_PATH")
		}
		from[k] = val
		return nil
	})
	if err := fl.Parse(args[1:]); err != nil {
		return 2
	}
	cfg, err := config.Load()
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		return 1
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	if err := app.MigrateStorage(ctx, cfg, app.MigrateOptions{DryRun: *dry, Workers: *workers, SkipRecycle: *skipRecycle, From: from}, os.Stdout); err != nil {
		fmt.Fprintln(os.Stderr, "storage migrate:", err)
		return 1
	}
	return 0
}

// storageCORS runs `mangarr storage cors`: it lets the web reader on the
// given origins read pages straight from the bucket (replacing the
// bucket's CORS rules).
func storageCORS(args []string) int {
	fl := flag.NewFlagSet("storage cors", flag.ContinueOnError)
	var origins []string
	fl.Func("origin", "the site's address as browsers open it, e.g. https://manga.example.com (repeatable)", func(v string) error {
		v = strings.TrimRight(v, "/")
		if !strings.HasPrefix(v, "https://") && !strings.HasPrefix(v, "http://") {
			return errors.New("want scheme://host[:port]")
		}
		origins = append(origins, v)
		return nil
	})
	if err := fl.Parse(args); err != nil {
		return 2
	}
	if len(origins) == 0 {
		fmt.Fprintln(os.Stderr, "usage: mangarr storage cors --origin https://manga.example.com [--origin …]")
		return 2
	}
	cfg, err := config.Load()
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		return 1
	}
	if cfg.Storage == nil {
		fmt.Fprintln(os.Stderr, "set MANGARR_STORAGE=s3 and the MANGARR_S3_* variables first")
		return 1
	}
	s3, err := libfs.NewS3(*cfg.Storage)
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		return 1
	}
	ctx := context.Background()
	if err := s3.SetCORS(ctx, origins); err != nil {
		fmt.Fprintln(os.Stderr, "storage cors:", err)
		return 1
	}
	for _, o := range origins {
		if s3.CORSAllows(ctx, o) {
			fmt.Println("browsers on", o, "may read pages from the bucket")
		} else {
			fmt.Println("the rule is set, but the bucket doesn't let", o, "read yet (some services take a minute)")
		}
	}
	return 0
}

// runWorker runs this process as a worker (MANGARR_MODE=worker): it asks a
// server for tasks and does them. There is no listener, so "healthcheck"
// only says whether the process is up.
func runWorker() int {
	cfg, err := worker.LoadConfig(os.Getenv)
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		return 1
	}
	if len(os.Args) > 1 {
		switch os.Args[1] {
		case "healthcheck":
			return 0
		case "version":
			fmt.Println(version.Version, "build", version.Build, version.Commit)
			return 0
		}
	}
	log, _ := logging.Setup(os.Getenv("MANGARR_LOG_LEVEL"), os.Stdout)
	cfg.Log, cfg.Version, cfg.Build, cfg.Commit = log, version.Version, version.Build, version.Commit
	if limit := worker.SetMemoryLimit(os.Getenv); limit > 0 {
		log.Info("go heap limited to half the container's memory", "mb", limit>>20)
	}
	// the upscaling engine is the same one the old node ran, configured the
	// same way; a worker without the tools simply doesn't offer to upscale
	if engine, err := upscaler.LoadEngineConfig(os.Getenv); err == nil {
		cfg.Upscaler = upscaler.NewEngine(engine, log)
	}
	w, err := worker.New(cfg)
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		return 1
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	if err := w.Run(ctx); err != nil {
		fmt.Fprintln(os.Stderr, "fatal:", err)
		return 1
	}
	return 0
}

// cleartextHTTP2 serves HTTP/1.1 and, without TLS, HTTP/2 with prior
// knowledge (what reverse proxies speak to a backend).
func cleartextHTTP2() *http.Protocols {
	var p http.Protocols
	p.SetHTTP1(true)
	p.SetUnencryptedHTTP2(true)
	return &p
}
