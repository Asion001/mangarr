package upscaler

import (
	"context"
	"strings"
	"testing"
)

// Real-CUGAN ships the light denoise models only at 2x; asking for one at
// 3x or 4x crashes the tool, so those scales fall back to a model it has.
func TestRealCUGANNoiseAtScale(t *testing.T) {
	e, ok := findEngine("realcugan")
	if !ok {
		t.Fatal("no realcugan engine")
	}
	for _, c := range []struct{ scale, noise, want int }{
		{2, 1, 1}, {2, 2, 2}, {4, 1, 0}, {4, 2, 0}, {3, 1, 0},
		{4, 3, 3}, {4, 0, 0}, {4, -1, -1}, {3, 3, 3},
	} {
		if got := e.noiseAt(c.scale, c.noise); got != c.want {
			t.Errorf("%dx noise %d: got %d, want %d", c.scale, c.noise, got, c.want)
		}
	}
	w, _ := findEngine("waifu2x-cunet")
	if got := w.noiseAt(4, 1); got != 1 {
		t.Errorf("waifu2x 4x noise 1: got %d", got)
	}
}

// OpenComic ships one model file per scale and needs its input padded.
func TestOpenComicArguments(t *testing.T) {
	r, e, log := fakeTool(t, "exit 0")
	oc, ok := findEngine("opencomic-fast")
	if !ok {
		t.Fatal("no opencomic engine")
	}
	e.ModelName, e.Args = oc.ModelName, oc.Args
	if err := r.Run(context.Background(), e, t.TempDir(), t.TempDir(), 3, 1); err != nil {
		t.Fatal(err)
	}
	if c := calls(t, log); len(c) != 1 || !strings.Contains(c[0], "-n opencomic-ai-upscale-3x-fast-v3 -A 8") {
		t.Fatalf("calls %q", c)
	}
}
