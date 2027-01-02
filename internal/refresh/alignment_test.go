package refresh

import (
	"fmt"
	"testing"

	"github.com/Asion001/mangarr/internal/model"
)

func TestAlignCatalog(t *testing.T) {
	listing := func(numbers []float64, titles ...string) []position {
		var rels []model.ChapterRelease
		for i, n := range numbers {
			id := int64(i + 1)
			rels = append(rels, model.ChapterRelease{ID: id, ChapterID: &id, RawNumber: n, Name: fmt.Sprintf("Chapter %g: %s", n, titles[i])})
		}
		return catalog(rels)
	}
	const a, b, c = "The Red House", "Summer Storm", "Far Away"
	first := listing([]float64{10, 10.5, 11}, a, b, c)
	for _, tc := range []struct {
		name string
		list []position
		want int
	}{
		{"reversed", listing([]float64{11, 10.2, 10}, c, "SUMMER Storm! (LQ)", a), 1},
		{"same numbers", first, 0},
		{"repeated title", listing([]float64{10, 10.2, 11, 12}, a, b, c, b), 0},
		{"split", listing([]float64{10, 10.1, 10.2, 11}, a, b, "Summer Storm Part 2", c), 0},
		{"no right anchor", listing([]float64{10, 10.2}, a, b), 0},
		{"conflicting translations", listing([]float64{10, 10.2, 10.2, 11}, a, b, "Different Story", c), 0},
		{"prologues", listing([]float64{0.01, 0.02, 0.03}, a, b, c), 0},
	} {
		if got := alignCatalog(first, tc.list); len(got) != tc.want {
			t.Errorf("%s got %v", tc.name, got)
		}
	}
	for _, title := range []string{"Bonus Chapter", "Extra", "Part 2", "Episode 3", "Special", "Side Story", "Chapter 10", "2", "!!!", "Part One"} {
		if storyTitle(title) != "" {
			t.Errorf("weak title %q used as evidence", title)
		}
	}
	whole := listing([]float64{10, 11, 12}, a, b, c)
	for _, nums := range [][]float64{{1, 2}, {1, 2, 4}, {1, 1.5, 2}} {
		if got := alignCatalog(whole, listing(nums, a, b, c)); len(got) != 0 {
			t.Errorf("false offset %v", got)
		}
	}
}
