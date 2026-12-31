package upscaler

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"image"
	_ "image/gif"
	"image/jpeg"
	"image/png"
	"io"
	"log/slog"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"slices"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/Asion001/mangarr/internal/imagecheck"
	"github.com/Asion001/mangarr/internal/imagescale"
	_ "golang.org/x/image/bmp"
	_ "golang.org/x/image/webp"
)

type Config struct {
	TmpDir  string
	GPU     string // auto or comma-separated Vulkan device indices
	CWebP   string // path to cwebp; empty = look up in PATH
	Timeout time.Duration
	MaxBody int64
	Version string
}

type Server struct {
	cfg       Config
	runner    Runner
	log       *slog.Logger
	gpus      *gpus
	configErr error
	queued    atomic.Int32
	// active are the work folders of running batches; lastSweep is when
	// left-behind ones were last cleaned up (unix nanoseconds).
	active    sync.Map
	lastSweep atomic.Int64

	devOnce sync.Once
	devs    []string
}

func NewServer(cfg Config, runner Runner, log *slog.Logger) *Server {
	if cfg.Timeout <= 0 {
		cfg.Timeout = 30 * time.Minute
	}
	if cfg.MaxBody <= 0 {
		cfg.MaxBody = 1 << 30
	}
	if cfg.TmpDir == "" {
		cfg.TmpDir = os.TempDir()
	}
	if cfg.CWebP == "" {
		if p, err := exec.LookPath("cwebp"); err == nil {
			cfg.CWebP = p
		}
	}
	devices, err := parseGPUs(cfg.GPU)
	if err != nil {
		devices = []string{""}
	}
	s := &Server{cfg: cfg, runner: runner, log: log, gpus: newGPUs(devices), configErr: err}
	s.maybeSweep()
	return s
}

type Info struct {
	Version string   `json:"version"`
	Devices []string `json:"devices"`
	Models  []Engine `json:"models"`
	Formats []string `json:"formats"`
	Queued  int      `json:"queued"`
}

func (s *Server) Info() Info {
	info := Info{Version: s.cfg.Version, Devices: s.devices(), Models: []Engine{}, Formats: []string{"png", "jpeg"}, Queued: int(s.queued.Load())}
	if s.cfg.CWebP != "" {
		info.Formats = append(info.Formats, "webp")
	}
	for _, e := range Catalog {
		if s.runner.Available(e) {
			info.Models = append(info.Models, e)
		}
	}
	return info
}

// devices are the GPUs this engine sees, found once: as the tools number
// them when they can say, or as vulkaninfo lists them.
func (s *Server) devices() []string {
	s.devOnce.Do(func() {
		if dl, ok := s.runner.(interface {
			Devices(context.Context) []string
		}); ok {
			ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
			defer cancel()
			s.devs = dl.Devices(ctx)
		}
		if len(s.devs) == 0 {
			s.devs = devices()
		}
	})
	return s.devs
}

// Devices lists the Vulkan devices (via vulkaninfo, when installed).
func Devices() []string { return devices() }

// devices lists Vulkan devices via vulkaninfo when available.
func devices() []string {
	out := []string{}
	p, err := exec.LookPath("vulkaninfo")
	if err != nil {
		return out
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	b, err := exec.CommandContext(ctx, p, "--summary").Output()
	if err != nil {
		return out
	}
	for _, line := range strings.Split(string(b), "\n") {
		line = strings.TrimSpace(line)
		if strings.HasPrefix(line, "deviceName") {
			if _, v, ok := strings.Cut(line, "="); ok {
				out = append(out, strings.TrimSpace(v))
			}
		}
	}
	return out
}

type Params struct {
	Model    string
	Scale    int
	Noise    int
	Format   string
	Quality  int
	MaxWidth int
}

// Image is a page in memory.
type Image struct {
	Name string
	Data []byte
}

type badRequest struct{ error }

// Process upscales images with one engine run.
func (s *Server) Process(ctx context.Context, p Params, images []Image) ([]Image, error) {
	out, _, err := s.ProcessDevice(ctx, p, images)
	return out, err
}

func (s *Server) ProcessDevice(ctx context.Context, p Params, images []Image) ([]Image, string, error) {
	if s.configErr != nil {
		return nil, "", fmt.Errorf("invalid upscaler GPU setting: %w", s.configErr)
	}
	eng, ok := findEngine(p.Model)
	if !ok || !s.runner.Available(eng) {
		return nil, "", badRequest{fmt.Errorf("model not available: %s", p.Model)}
	}
	if !contains(eng.Scales, p.Scale) {
		return nil, "", badRequest{fmt.Errorf("model %s supports scales %v", eng.Name, eng.Scales)}
	}
	start := time.Now()
	out, device, err := s.process(ctx, eng, p, images)
	if err == nil {
		s.log.Info("upscaled batch", "model", p.Model, "gpu", device, "scale", p.Scale, "pages", len(out), "duration", time.Since(start).Round(time.Millisecond))
	}
	return out, device, err
}

func parseGPUs(value string) ([]string, error) {
	value = strings.TrimSpace(value)
	if value == "" {
		return []string{""}, nil
	}
	if value == "auto" {
		// One slot, and no -g: the tool picks its default device.
		return []string{"auto"}, nil
	}
	parts := strings.Split(value, ",")
	seen := map[string]bool{}
	for i, part := range parts {
		part = strings.TrimSpace(part)
		n, err := strconv.Atoi(part)
		if err != nil || n < 0 || seen[part] {
			return nil, fmt.Errorf("invalid GPU list %q", value)
		}
		seen[part] = true
		parts[i] = strconv.Itoa(n)
	}
	return parts, nil
}

// ParseGPUs validates a GPU setting, for use by module settings validators.
func ParseGPUs(value string) ([]string, error) { return parseGPUs(value) }

// process upscales a batch on a free GPU. What fails or comes out broken
// there goes to the machine's other GPUs: an integrated one beside a real
// card can lack the memory for a model, or paint its pages black, while the
// card does them right. Pages every GPU broke are redone on the CPU.
func (s *Server) process(ctx context.Context, eng Engine, p Params, images []Image) ([]Image, string, error) {
	out, broken, device, err := s.runOn(ctx, eng, p, images, nil)
	failed := err
	all := err != nil || len(broken) == len(images) // nothing came out right
	tried := []string{device}
	for device != "" && (err != nil || len(broken) > 0) && s.gpus.more(tried) && ctx.Err() == nil && !errors.Is(err, context.DeadlineExceeded) {
		todo, sub := broken, images
		if err == nil {
			sub = pick(images, broken)
		}
		s.log.Warn("upscaler: trying the pages on another GPU", "model", eng.Name, "gpu", device, "pages", len(sub), "error", err)
		redone, still, other, rerr := s.runOn(ctx, eng, p, sub, tried)
		if other == "" { // stopped while it waited for one
			break
		}
		tried = append(tried, other)
		if rerr != nil {
			continue
		}
		if all && len(still) < len(sub) {
			for _, d := range tried[:len(tried)-1] {
				s.gpus.sideline(eng.Name, d)
				s.log.Warn("upscaler: this GPU can't run the model, another one can; leaving it out for a while", "model", eng.Name, "gpu", d, "for", sidelineFor)
			}
			all, device = false, other
		}
		if err != nil {
			out, broken, err = redone, still, nil
			continue
		}
		broken = nil
		for k, i := range todo {
			out[i] = redone[k]
			if slices.Contains(still, k) {
				broken = append(broken, i)
			}
		}
	}
	if err != nil {
		return nil, tried[0], failed
	}
	if len(broken) > 0 {
		s.redoOnCPU(ctx, eng, p, images, out, broken)
	}
	return out, device, nil
}

func pick(images []Image, which []int) []Image {
	out := make([]Image, len(which))
	for k, i := range which {
		out[k] = images[i]
	}
	return out
}

// runOn writes the images to disk, runs the engine on a GPU that wasn't
// tried and reads the results; the pages the GPU broke are in broken, and
// come back as they were. It holds the GPU only while the engine runs:
// writing the pages out before and finishing them after is CPU work, and
// another batch can use the GPU meanwhile instead of it sitting idle.
func (s *Server) runOn(ctx context.Context, eng Engine, p Params, images []Image, tried []string) (out []Image, broken []int, device string, err error) {
	work, err := os.MkdirTemp(s.cfg.TmpDir, tmpPrefix+"*")
	if err != nil {
		return nil, nil, "", err
	}
	s.active.Store(work, struct{}{})
	defer func() {
		os.RemoveAll(work)
		s.active.Delete(work)
	}()
	s.maybeSweep()
	in, outDir := filepath.Join(work, "in"), filepath.Join(work, "out")
	names, engine, err := writeInput(images, in, outDir, p.Scale)
	if err != nil {
		return nil, nil, "", err
	}
	if engine == 0 {
		out, _, err := s.finishAll(ctx, outDir, names, images, p)
		return out, nil, "", err
	}
	s.queued.Add(1)
	device, release, err := s.gpus.acquire(ctx, eng.Name, tried)
	s.queued.Add(-1)
	if err != nil {
		return nil, nil, "", err
	}
	defer release()
	// the time limit is for the work, not for waiting on a GPU
	ctx, cancel := context.WithTimeout(ctx, s.cfg.Timeout)
	defer cancel()
	if runner, ok := s.runner.(DeviceRunner); ok {
		err = runner.RunDevice(ctx, eng, in, outDir, p.Scale, p.Noise, device)
	} else {
		err = s.runner.Run(ctx, eng, in, outDir, p.Scale, p.Noise)
	}
	release()
	if err != nil {
		return nil, nil, device, err
	}
	out, broken, err = s.finishAll(ctx, outDir, names, images, p)
	return out, broken, device, err
}

// cpuDevice is the ncnn tools' -g value for the CPU.
const cpuDevice = "-1"

// redoOnCPU upscales again on the CPU the pages the GPU broke (see
// brokenUpscale): slower, but right. out holds those pages as they came in
// until then, and keeps them so when the CPU breaks them as well or can't
// run.
func (s *Server) redoOnCPU(ctx context.Context, eng Engine, p Params, images, out []Image, broken []int) {
	ctx, cancel := context.WithTimeout(ctx, s.cfg.Timeout)
	defer cancel()
	names := make([]string, len(broken))
	for k, i := range broken {
		names[k] = images[i].Name
	}
	runner, ok := s.runner.(DeviceRunner)
	if !ok {
		s.log.Warn("upscaler: the GPU broke pages; keeping them as they were", "model", eng.Name, "pages", names)
		return
	}
	s.log.Warn("upscaler: the GPU broke pages; upscaling them on the CPU", "model", eng.Name, "pages", names)
	sub := pick(images, broken)
	work, err := os.MkdirTemp(s.cfg.TmpDir, tmpPrefix+"*")
	if err != nil {
		return
	}
	s.active.Store(work, struct{}{})
	defer func() {
		os.RemoveAll(work)
		s.active.Delete(work)
	}()
	in, outDir := filepath.Join(work, "in"), filepath.Join(work, "out")
	subNames, _, err := writeInput(sub, in, outDir, p.Scale)
	if err == nil {
		err = runner.RunDevice(ctx, eng, in, outDir, p.Scale, p.Noise, cpuDevice)
	}
	if err != nil {
		s.log.Warn("upscaler: the CPU could not upscale the pages either; keeping them as they were", "model", eng.Name, "pages", names, "error", err)
		return
	}
	redone, still, err := s.finishAll(ctx, outDir, subNames, sub, p)
	if err != nil {
		s.log.Warn("upscaler: keeping pages as they were", "model", eng.Name, "pages", names, "error", err)
		return
	}
	for k, i := range broken {
		out[i] = redone[k]
	}
	if len(still) > 0 {
		s.log.Warn("upscaler: the CPU broke pages too; keeping them as they were", "model", eng.Name, "pages", len(still))
	}
}

// MinEnginePixels is the smallest side a page goes to the engine with.
// Real-CUGAN crashes on thinner pages (the thin strips a webtoon chapter
// is cut into end with one), taking the whole batch with it.
const MinEnginePixels = 64

// writeInput puts a batch where the engine reads it and returns the pages'
// base names and how many of them the engine has to run on. A page too thin
// for the engine is scaled here and goes straight to outDir.
func writeInput(images []Image, in, outDir string, scale int) ([]string, int, error) {
	if err := os.MkdirAll(in, 0o755); err != nil {
		return nil, 0, err
	}
	if err := os.MkdirAll(outDir, 0o755); err != nil {
		return nil, 0, err
	}
	var names []string
	engine := 0
	for _, img := range images {
		name := filepath.Base(img.Name)
		ext := strings.ToLower(filepath.Ext(name))
		base := strings.TrimSuffix(name, filepath.Ext(name))
		names = append(names, base)
		if cfg, _, err := image.DecodeConfig(bytes.NewReader(img.Data)); err == nil &&
			min(cfg.Width, cfg.Height) < MinEnginePixels {
			if err := scaleThin(img.Data, filepath.Join(outDir, base+".png"), scale); err != nil {
				return nil, 0, fmt.Errorf("%s: %w", name, err)
			}
			continue
		}
		engine++
		switch ext {
		case ".png", ".jpg", ".jpeg", ".webp":
			if err := os.WriteFile(filepath.Join(in, name), img.Data, 0o644); err != nil {
				return nil, 0, err
			}
		default:
			// normalize other formats (e.g. gif, avif) to png for the engines
			decoded, err := imagecheck.Decode(img.Data)
			if err != nil {
				return nil, 0, fmt.Errorf("%s: %w", name, err)
			}
			if err := writePNG(filepath.Join(in, base+".png"), decoded); err != nil {
				return nil, 0, err
			}
		}
	}
	if len(names) == 0 {
		return nil, 0, badRequest{errors.New("no images in request")}
	}
	return names, engine, nil
}

// scaleThin scales a page too thin for the engine by scale, the way the
// engine would have sized it.
func scaleThin(data []byte, out string, scale int) error {
	img, err := imagecheck.Decode(data)
	if err != nil {
		return err
	}
	b := img.Bounds()
	return writePNG(out, imagescale.CatmullRom(img, b.Dx()*max(scale, 1), b.Dy()*max(scale, 1)))
}

func writePNG(path string, img image.Image) error {
	f, err := os.Create(path)
	if err != nil {
		return err
	}
	if err := png.Encode(f, img); err != nil {
		f.Close()
		return err
	}
	return f.Close()
}

// errUnreadable marks a page the engine wrote nothing readable for: it
// skips a page it can't decode, and leaves an empty file when it can't
// encode or write the result (a full temp folder, a page too big for the
// encoder).
var errUnreadable = errors.New("the engine wrote no readable image")

// finishAll finishes a batch's pages a few at a time: one after another,
// resizing and encoding them took longer than the engine run itself. A page
// the engine wrote nothing readable for is handed back as it came in,
// unless that happened to every page of a batch of several. So is a page the
// engine broke (brokenUpscale), and its index goes in broken.
func (s *Server) finishAll(ctx context.Context, outDir string, names []string, images []Image, p Params) (out []Image, broken []int, err error) {
	out = make([]Image, len(names))
	errs := make([]error, len(names))
	bad := make([]bool, len(names))
	sem := make(chan struct{}, max(min(runtime.NumCPU()/2, 4), 1))
	var wg sync.WaitGroup
	for i, base := range names {
		sem <- struct{}{}
		wg.Add(1)
		go func() {
			defer func() { <-sem; wg.Done() }()
			src := filepath.Join(outDir, base+".png")
			if brokenUpscale(images[i].Data, src) {
				bad[i] = true
				return
			}
			data, ext, err := s.finish(ctx, src, p)
			if err != nil {
				errs[i] = fmt.Errorf("%s: %w", base, err)
				return
			}
			out[i] = Image{Name: base + ext, Data: data}
		}()
	}
	wg.Wait()
	unreadable := 0
	for _, err := range errs {
		if errors.Is(err, errUnreadable) {
			unreadable++
		}
	}
	// every page of a batch failing is the engine or the machine, not the
	// pages; a page that goes alone (a tall strip) is kept
	if unreadable < len(names) || len(names) == 1 {
		for i, err := range errs {
			if errors.Is(err, errUnreadable) {
				s.log.Warn("upscaler: keeping a page as it was", "page", images[i].Name, "error", err)
				out[i], errs[i] = images[i], nil
			}
		}
	}
	if err := errors.Join(errs...); err != nil {
		return nil, nil, err
	}
	for i, b := range bad {
		if b {
			out[i] = images[i]
			broken = append(broken, i)
		}
	}
	return out, broken, nil
}

// finish downsizes to MaxWidth and encodes to the requested format.
func (s *Server) finish(ctx context.Context, src string, p Params) ([]byte, string, error) {
	f, err := os.Open(src)
	if err != nil {
		return nil, "", fmt.Errorf("%w: %w", errUnreadable, err)
	}
	defer f.Close()
	cfg, _, err := image.DecodeConfig(f)
	if err != nil {
		if fi, serr := f.Stat(); serr == nil && fi.Size() == 0 {
			return nil, "", fmt.Errorf("%w: the file is empty", errUnreadable)
		}
		return nil, "", fmt.Errorf("%w: %w", errUnreadable, err)
	}
	if p.MaxWidth <= 0 || cfg.Width <= p.MaxWidth {
		// the engine already wrote this PNG: decoding an upscaled webtoon
		// strip (100+ megapixels) only to encode it again costs more memory
		// than a small server has
		switch {
		case p.Format == "png":
			data, err := os.ReadFile(src)
			return data, ".png", err
		case p.Format == "webp" && s.cfg.CWebP != "":
			return s.cwebp(ctx, src, src+".webp", p.Quality)
		}
	}
	if _, err := f.Seek(0, io.SeekStart); err != nil {
		return nil, "", err
	}
	img, _, err := image.Decode(f)
	if err != nil {
		return nil, "", err
	}
	if b := img.Bounds(); p.MaxWidth > 0 && b.Dx() > p.MaxWidth {
		h := b.Dy() * p.MaxWidth / b.Dx()
		img = imagescale.CatmullRom(img, p.MaxWidth, h)
	}
	format := p.Format
	if format == "webp" && s.cfg.CWebP == "" {
		format = "jpeg"
	}
	var buf bytes.Buffer
	switch format {
	case "png":
		err = png.Encode(&buf, img)
		return buf.Bytes(), ".png", err
	case "jpeg":
		err = jpeg.Encode(&buf, img, &jpeg.Options{Quality: p.Quality})
		return buf.Bytes(), ".jpg", err
	}
	// webp through cwebp (lossy, quality q)
	tmpPNG := src + ".resized.png"
	out := src + ".webp"
	pf, err := os.Create(tmpPNG)
	if err != nil {
		return nil, "", err
	}
	if err := png.Encode(pf, img); err != nil {
		pf.Close()
		return nil, "", err
	}
	pf.Close()
	return s.cwebp(ctx, tmpPNG, out, p.Quality)
}

// cwebp encodes the PNG src to lossy WebP at quality q.
func (s *Server) cwebp(ctx context.Context, src, out string, q int) ([]byte, string, error) {
	cmd := exec.CommandContext(ctx, s.cfg.CWebP, "-quiet", "-mt", "-q", strconv.Itoa(q), src, "-o", out)
	if b, err := cmd.CombinedOutput(); err != nil {
		return nil, "", fmt.Errorf("cwebp: %w: %s", err, b)
	}
	data, err := os.ReadFile(out)
	return data, ".webp", err
}

func contains(xs []int, x int) bool {
	for _, v := range xs {
		if v == x {
			return true
		}
	}
	return false
}
