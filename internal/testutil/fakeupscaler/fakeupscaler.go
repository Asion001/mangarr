// Package fakeupscaler provides a GPU-free upscaler engine for tests: it
// scales with nearest-neighbour and pretends to be "waifu2x-cunet".
package fakeupscaler

import (
	"context"
	"image"
	_ "image/jpeg"
	"image/png"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"time"

	"golang.org/x/image/draw"

	"github.com/Asion001/mangarr/internal/upscaler"
)

// Runner scales images with nearest-neighbour instead of a GPU model.
type Runner struct{}

func (Runner) Available(e upscaler.Engine) bool { return e.Name == "waifu2x-cunet" }

// MaxBatch is the most pages seen in one run.
var MaxBatch atomic.Int64

// Pages counts the pages that went through finished runs.
var Pages atomic.Int64

// Delay keeps a fake run open long enough for concurrency tests to observe
// the next task being leased. Zero keeps ordinary tests fast.
var Delay atomic.Int64

// Broken makes runs write negatives, as a GPU that breaks pages would.
var Broken atomic.Bool

func (Runner) Run(ctx context.Context, e upscaler.Engine, in, out string, scale, noise int) error {
	entries, err := os.ReadDir(in)
	if err != nil {
		return err
	}
	for n := int64(len(entries)); ; {
		cur := MaxBatch.Load()
		if n <= cur || MaxBatch.CompareAndSwap(cur, n) {
			break
		}
	}
	if delay := time.Duration(Delay.Load()); delay > 0 {
		select {
		case <-time.After(delay):
		case <-ctx.Done():
			return ctx.Err()
		}
	}
	Pages.Add(int64(len(entries)))
	for _, ent := range entries {
		f, err := os.Open(filepath.Join(in, ent.Name()))
		if err != nil {
			return err
		}
		img, _, err := image.Decode(f)
		f.Close()
		if err != nil {
			return err
		}
		b := img.Bounds()
		dst := image.NewRGBA(image.Rect(0, 0, b.Dx()*scale, b.Dy()*scale))
		draw.NearestNeighbor.Scale(dst, dst.Bounds(), img, b, draw.Src, nil)
		if Broken.Load() {
			for i := range dst.Pix {
				if i%4 == 3 {
					dst.Pix[i] = 0xff
				} else {
					dst.Pix[i] = ^uint8(int8(dst.Pix[i]) >> 7)
				}
			}
		}
		o, err := os.Create(filepath.Join(out, strings.TrimSuffix(ent.Name(), filepath.Ext(ent.Name()))+".png"))
		if err != nil {
			return err
		}
		if err := png.Encode(o, dst); err != nil {
			o.Close()
			return err
		}
		o.Close()
	}
	return nil
}
