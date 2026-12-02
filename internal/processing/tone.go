package processing

import (
	"context"
	"runtime"
	"sync"

	"github.com/Asion001/mangarr/internal/downloads"
	"github.com/Asion001/mangarr/internal/imageenc"
	"github.com/Asion001/mangarr/internal/model"
)

// chapterTones judges the colors of the pages at idxs, by input page. A
// chapter mostly in color is in color throughout: a webtoon's dim or
// muted panels come close enough to gray to pass for black and white, and
// next to the color panels around them they stand out as a gray patch in
// the strip. Black-and-white chapters keep their few color pages in color.
func chapterTones(ctx context.Context, pages []downloads.PageFile, idxs []int) []model.Tone {
	tones := make([]model.Tone, len(pages))
	var wg sync.WaitGroup
	sem := make(chan struct{}, max(1, min(4, runtime.NumCPU()/2)))
	for _, i := range idxs {
		if ctx.Err() != nil {
			break
		}
		wg.Add(1)
		sem <- struct{}{}
		go func() {
			defer func() { <-sem; wg.Done() }()
			tones[i] = imageenc.PageTone(pages[i].Path)
		}()
	}
	wg.Wait()
	color, judged := 0, 0
	for _, i := range idxs {
		switch tones[i] {
		case model.ToneColor:
			color++
			judged++
		case model.ToneGray:
			judged++
		}
	}
	if judged > 0 && color*2 >= judged {
		for _, i := range idxs {
			tones[i] = model.ToneColor
		}
	}
	return tones
}
