package upscaler

import (
	"bytes"
	"context"
	"image"
	"image/color"
	"image/jpeg"
	"image/png"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

// gpuBreaker upscales like fakeRunner, except that on the GPU it blacks
// out the pages named in black, as Real-CUGAN does on Apple GPUs.
type gpuBreaker struct {
	fakeRunner
	black   map[string]bool // page base names the GPU breaks
	cpuToo  bool            // the CPU breaks them as well
	mu      sync.Mutex
	devices []string
}

func (g *gpuBreaker) RunDevice(ctx context.Context, e Engine, in, out string, scale, noise int, device string) error {
	g.mu.Lock()
	g.devices = append(g.devices, device)
	g.mu.Unlock()
	if err := g.fakeRunner.Run(ctx, e, in, out, scale, noise); err != nil {
		return err
	}
	if device == cpuDevice && !g.cpuToo {
		return nil
	}
	ents, _ := os.ReadDir(out)
	for _, ent := range ents {
		if !g.black[strings.TrimSuffix(ent.Name(), ".png")] {
			continue
		}
		p := filepath.Join(out, ent.Name())
		f, _ := os.Open(p)
		cfg, _, _ := image.DecodeConfig(f)
		f.Close()
		img := image.NewGray(image.Rect(0, 0, cfg.Width, cfg.Height)) // all black
		for x := 0; x < cfg.Width; x++ {
			img.SetGray(x, 0, color.Gray{255})
		}
		o, _ := os.Create(p)
		_ = png.Encode(o, img)
		o.Close()
	}
	return nil
}

func lightPage(w, h int) []byte {
	img := image.NewGray(image.Rect(0, 0, w, h))
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			v := uint8(230)
			if (x/7+y/11)%5 == 0 {
				v = 20 // line art
			}
			img.SetGray(x, y, color.Gray{v})
		}
	}
	var b bytes.Buffer
	_ = jpeg.Encode(&b, img, &jpeg.Options{Quality: 90})
	return b.Bytes()
}

func meanLuma(t *testing.T, data []byte) float64 {
	t.Helper()
	img, _, err := image.Decode(bytes.NewReader(data))
	if err != nil {
		t.Fatal(err)
	}
	g := lumaGrid(img)
	var s float64
	for _, v := range g {
		s += v
	}
	return s / float64(len(g))
}

// TestBrokenPagesRedoneOnCPU: a page the GPU turns black is upscaled again
// on the CPU; the pages it got right are left alone.
func TestBrokenPagesRedoneOnCPU(t *testing.T) {
	r := &gpuBreaker{black: map[string]bool{"0002": true}}
	s := NewServer(Config{TmpDir: t.TempDir()}, r, slog.New(slog.NewTextHandler(io.Discard, nil)))
	in := []Image{{Name: "0001.jpg", Data: lightPage(200, 300)}, {Name: "0002.jpg", Data: lightPage(200, 300)}}
	out, err := s.Process(context.Background(), Params{Model: "waifu2x-cunet", Scale: 2, Format: "png"}, in)
	if err != nil {
		t.Fatal(err)
	}
	if len(r.devices) != 2 || r.devices[1] != cpuDevice {
		t.Fatalf("runs = %q, want the GPU and then the CPU", r.devices)
	}
	for i, img := range out {
		cfg, _, err := image.DecodeConfig(bytes.NewReader(img.Data))
		if err != nil || cfg.Width != 400 {
			t.Fatalf("page %d: %v, width %d, want 400", i, err, cfg.Width)
		}
		if m := meanLuma(t, img.Data); m < 150 {
			t.Fatalf("page %d is still dark (%.0f)", i, m)
		}
	}
}

// TestBrokenPagesKeptWhenCPUBreaksThemToo: a page broken on the CPU as well
// goes back as it came in, never black.
func TestBrokenPagesKeptWhenCPUBreaksThemToo(t *testing.T) {
	r := &gpuBreaker{black: map[string]bool{"0001": true}, cpuToo: true}
	s := NewServer(Config{TmpDir: t.TempDir()}, r, slog.New(slog.NewTextHandler(io.Discard, nil)))
	page := lightPage(200, 300)
	out, err := s.Process(context.Background(), Params{Model: "waifu2x-cunet", Scale: 2, Format: "png"}, []Image{{Name: "0001.jpg", Data: page}})
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(out[0].Data, page) || out[0].Name != "0001.jpg" {
		t.Fatalf("got %s (%d bytes), want the page as it came in", out[0].Name, len(out[0].Data))
	}
}

// stuckCPU breaks pages on the GPU and never finishes on the CPU.
type stuckCPU struct{ gpuBreaker }

func (g *stuckCPU) RunDevice(ctx context.Context, e Engine, in, out string, scale, noise int, device string) error {
	if device == cpuDevice {
		<-ctx.Done()
		return ctx.Err()
	}
	return g.gpuBreaker.RunDevice(ctx, e, in, out, scale, noise, device)
}

// TestCPURedoHasATimeLimit: a redo on the CPU that hangs is given up.
func TestCPURedoHasATimeLimit(t *testing.T) {
	r := &stuckCPU{gpuBreaker{black: map[string]bool{"0001": true}}}
	s := NewServer(Config{TmpDir: t.TempDir(), Timeout: 2 * time.Second}, r, slog.New(slog.NewTextHandler(io.Discard, nil)))
	page := lightPage(200, 300)
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	out, err := s.Process(ctx, Params{Model: "waifu2x-cunet", Scale: 2, Format: "png"}, []Image{{Name: "0001.jpg", Data: page}})
	if err != nil || ctx.Err() != nil || !bytes.Equal(out[0].Data, page) {
		t.Fatalf("err %v, outer context %v", err, ctx.Err())
	}
}
