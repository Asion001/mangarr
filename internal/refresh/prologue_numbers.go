package refresh

import (
	"regexp"
	"strconv"
	"strings"

	"github.com/Asion001/mangarr/internal/chapternum"
	"github.com/Asion001/mangarr/internal/modules/source"
)

var prologueHeading = regexp.MustCompile(`(?i)^chapter\s+0\.([1-9][0-9]?)(?:\s*:\s*\S.*)?$`)

// prologueNumbers recognizes a catalog counting 0.1, 0.2, ... 0.9, 0.10.
// The literal tenth heading and the order distinguish ordinals from ordinary
// decimals. Include every URL, even the tenth, so an existing file at 0.1
// can be identified by its release when the first and tenth are separated.
func prologueNumbers(chs []source.Chapter) map[string]float64 {
	if len(chs) < 10 {
		return nil
	}
	start := -1
	var run []int
	for i, c := range chs {
		m := prologueHeading.FindStringSubmatch(strings.TrimSpace(c.Name))
		if m == nil {
			// A second scheme (including padded numbers), split chapter or
			// translation could already occupy one of the proposed numbers.
			if n, ok := chapternum.Parse("", c.Name, c.Number); ok && n > 0 && n < 1 {
				return nil
			}
			continue
		}
		if start < 0 {
			start = i
		}
		if i != start+len(run) || c.Scanlator != chs[start].Scanlator {
			return nil
		}
		ordinal, _ := strconv.Atoi(m[1])
		literal, _ := strconv.ParseFloat("0."+m[1], 64)
		if c.Number != -1 && chapternum.Round(c.Number) != literal {
			return nil
		}
		run = append(run, ordinal)
	}
	if len(run) < 10 || len(run) > 99 {
		return nil
	}
	numbers := make(map[string]float64, len(run))
	for i, ordinal := range run {
		want := i + 1
		if run[0] != 1 {
			want = len(run) - i
		}
		url := chs[start+i].URL
		if ordinal != want || strings.TrimSpace(url) == "" || numbers[url] != 0 {
			return nil
		}
		numbers[url] = float64(ordinal) / 100
	}
	for i, c := range chs {
		if (i < start || i >= start+len(run)) && numbers[c.URL] != 0 {
			return nil
		}
	}
	return numbers
}
