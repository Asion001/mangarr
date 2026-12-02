package processing

import (
	"context"
	"image"
	"image/color"
	"os"
	"sort"
	"sync"
	"testing"

	"github.com/Asion001/mangarr/internal/downloads"
	"github.com/Asion001/mangarr/internal/imageenc"
	"github.com/Asion001/mangarr/internal/model"
)

// grayRecorder writes a small AVIF for every page and notes which pages it
// was asked to encode in grayscale.
type grayRecorder struct {
	mu   sync.Mutex
	gray map[string]bool // by source file
}

func (g *grayRecorder) Name() string        { return "fake" }
func (g *grayRecorder) Format() string      { return "avif" }
func (g *grayRecorder) Slow() bool          { return false }
func (g *grayRecorder) Accepts(string) bool { return true }
func (g *grayRecorder) Encode(_ context.Context, src, _, dst string, _ imageenc.Options, gray bool) error {
	g.mu.Lock()
	if g.gray == nil {
		g.gray = map[string]bool{}
	}
	g.gray[src] = gray
	g.mu.Unlock()
	hdr, err := os.ReadFile("../imagecheck/testdata/gray.avif")
	if err != nil {
		return err
	}
	return os.WriteFile(dst, hdr, 0o644)
}

func (g *grayRecorder) flags() []bool {
	g.mu.Lock()
	defer g.mu.Unlock()
	var keys []string
	for k := range g.gray {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	out := make([]bool, len(keys))
	for i, k := range keys {
		out[i] = g.gray[k]
	}
	return out
}

// toneStrip is the patterned strip with rows above colorFrom in gray.
func toneStrip(w, h, colorFrom int, quiet ...int) *image.NRGBA {
	img := patternedStrip(w, h, quiet...)
	for y := 0; y < colorFrom; y++ {
		for x := 0; x < w; x++ {
			c := img.NRGBAAt(x, y)
			l := uint8((int(c.R) + int(c.G) + int(c.B)) / 3)
			img.SetNRGBA(x, y, color.NRGBA{R: l, G: l, B: l, A: 255})
		}
	}
	return img
}

// TestSplitStripKeepsOneTone: a color webtoon strip whose top is a muted,
// near-gray panel is cut into pieces; the gray-looking piece must not be
// encoded without color while the rest of the strip keeps it, or the panel
// shows up half in color and half in black and white.
func TestSplitStripKeepsOneTone(t *testing.T) {
	dir := t.TempDir()
	strip := writeTestImage(t, dir, "0001.png", "png", toneStrip(80, 620, 300, 202, 411))
	rec := &grayRecorder{}
	proc := New(nil, imageenc.New(rec))
	cfg := model.ProfileConfig{
		Pages:  model.PageRules{JunkUnder: -1, SplitTall: true, SplitRatio: 3, SegmentRatio: 3},
		Encode: model.EncodeConfig{Format: "avif", Grayscale: true},
	}
	res, err := proc.Process(context.Background(), cfg, []downloads.PageFile{strip}, dir)
	if err != nil {
		t.Fatal(err)
	}
	if res.Split != 1 || len(res.Pages) != 3 {
		t.Fatalf("split %d into %d pages, want 3 pieces", res.Split, len(res.Pages))
	}
	for i, gray := range rec.flags() {
		if gray {
			t.Fatalf("piece %d of a color strip encoded in grayscale: %v", i, rec.flags())
		}
	}
}

// TestBlackAndWhiteChapterKeepsColorPages: in a chapter mostly in black and
// white, the gray pages still lose their color and a color page keeps it.
func TestBlackAndWhiteChapterKeepsColorPages(t *testing.T) {
	dir := t.TempDir()
	pages := []downloads.PageFile{
		writeTestImage(t, dir, "0001.png", "png", toneStrip(80, 120, 0)),
		writeTestImage(t, dir, "0002.png", "png", toneStrip(80, 120, 120)),
		writeTestImage(t, dir, "0003.png", "png", toneStrip(80, 120, 120)),
		writeTestImage(t, dir, "0004.png", "png", toneStrip(80, 120, 120)),
	}
	rec := &grayRecorder{}
	proc := New(nil, imageenc.New(rec))
	cfg := model.ProfileConfig{
		Pages:  model.PageRules{JunkUnder: -1},
		Encode: model.EncodeConfig{Format: "avif", Grayscale: true},
	}
	if _, err := proc.Process(context.Background(), cfg, pages, dir); err != nil {
		t.Fatal(err)
	}
	if got, want := rec.flags(), []bool{false, true, true, true}; len(got) != 4 || got[0] != want[0] || got[1] != want[1] || got[2] != want[2] || got[3] != want[3] {
		t.Fatalf("grayscale encodes %v, want %v", got, want)
	}
}

// TestColorChapterStaysInColor: a mostly color chapter keeps its near-gray
// pages in color too, as a webtoon read as one strip would show the seam.
func TestColorChapterStaysInColor(t *testing.T) {
	dir := t.TempDir()
	pages := []downloads.PageFile{
		writeTestImage(t, dir, "0001.png", "png", toneStrip(80, 120, 0)),
		writeTestImage(t, dir, "0002.png", "png", toneStrip(80, 120, 120)),
		writeTestImage(t, dir, "0003.png", "png", toneStrip(80, 120, 0)),
	}
	tones := chapterTones(context.Background(), pages, []int{0, 1, 2})
	for i, tone := range tones {
		if tone != model.ToneColor {
			t.Fatalf("page %d: tone %d, want color (%v)", i, tone, tones)
		}
	}
}
