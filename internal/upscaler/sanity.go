package upscaler

import (
	"image"
	"os"

	"github.com/Asion001/mangarr/internal/imagecheck"
)

// The engines sometimes write a page that has little to do with the one
// they were given: Real-CUGAN on Apple GPUs (MoltenVK) turns some pages
// black but for a few white outlines, and its conservative model gives a
// garble of colors there. The same tool on the CPU gets them right.

// sanityGrid is how many cells a side a page is compared in.
const sanityGrid = 16

// sanityMaxDiff is the mean difference in brightness (0-255) between the
// cells of a page and of its upscale beyond which the upscale is broken.
// An upscale that works moves a cell by a few levels (its denoise smooths
// screentone into gray of the same brightness); a broken one by over 100.
const sanityMaxDiff = 40

// sanityMaxPixels bounds the upscales checked: decoding an upscaled webtoon
// strip just to look at it costs more memory than a small server has.
const sanityMaxPixels = 60 << 20

// brokenUpscale reports whether the engine's output at outPath is not a
// version of the page in, judged by the brightness of a coarse grid.
func brokenUpscale(in []byte, outPath string) bool {
	src, err := imagecheck.Decode(in)
	if err != nil {
		return false
	}
	f, err := os.Open(outPath)
	if err != nil {
		return false
	}
	defer f.Close()
	cfg, _, err := image.DecodeConfig(f)
	if err != nil || cfg.Width*cfg.Height > sanityMaxPixels {
		return false
	}
	if _, err := f.Seek(0, 0); err != nil {
		return false
	}
	out, _, err := image.Decode(f)
	if err != nil {
		return false
	}
	return gridDiff(lumaGrid(src), lumaGrid(out)) > sanityMaxDiff
}

// lumaGrid is the mean brightness of each cell of img, sampling about 32×32
// pixels per cell.
func lumaGrid(img image.Image) [sanityGrid * sanityGrid]float64 {
	var sum, n [sanityGrid * sanityGrid]float64
	b := img.Bounds()
	w, h := b.Dx(), b.Dy()
	stepX, stepY := max(1, w/(sanityGrid*32)), max(1, h/(sanityGrid*32))
	for y := 0; y < h; y += stepY {
		cy := y * sanityGrid / h
		for x := 0; x < w; x += stepX {
			r, g, bl, _ := img.At(b.Min.X+x, b.Min.Y+y).RGBA()
			c := cy*sanityGrid + x*sanityGrid/w
			sum[c] += (0.299*float64(r) + 0.587*float64(g) + 0.114*float64(bl)) / 257
			n[c]++
		}
	}
	for i := range sum {
		if n[i] > 0 {
			sum[i] /= n[i]
		}
	}
	return sum
}

func gridDiff(a, b [sanityGrid * sanityGrid]float64) float64 {
	var d float64
	for i := range a {
		if a[i] > b[i] {
			d += a[i] - b[i]
		} else {
			d += b[i] - a[i]
		}
	}
	return d / float64(len(a))
}
