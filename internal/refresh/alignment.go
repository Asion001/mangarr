package refresh

import (
	"cmp"
	"math"
	"regexp"
	"slices"
	"strings"
	"unicode"

	"github.com/Asion001/mangarr/internal/chapternum"
	"github.com/Asion001/mangarr/internal/model"
)

// One numbered position in a single source. Multiple translations at that
// position may agree on its title. Conflicting ones break the run.
type position struct {
	number        float64
	title, volume string
	chapter       int64
	releases      []int64
}

var genericWord = regexp.MustCompile(`^(?:(?:bonus|extra|special|omake|interlude|prologue|epilogue|side|story|part|chapter|episode|vol|volume|pt|ch|ep|split|preview|end|untitled)s?|[0-9]+|[ivxlcdm]+|[a-z]|one|two|three|four|five|six|seven|eight|nine|ten)$`)

// Keep part numbers and words intact. A match needs a named story, not
// punctuation, a number, or a label that recurs in almost every volume.
func storyTitle(s string) string {
	s = strings.ToLower(strings.TrimSpace(s))
	s = strings.TrimSuffix(s, " (lq)")
	words := strings.FieldsFunc(s, func(r rune) bool {
		return !unicode.IsLetter(r) && !unicode.IsNumber(r) && !unicode.IsMark(r)
	})
	for _, word := range words {
		if !genericWord.MatchString(word) && strings.IndexFunc(word, unicode.IsLetter) >= 0 {
			return strings.Join(words, " ")
		}
	}
	return ""
}

func catalog(rels []model.ChapterRelease) []position {
	var out []position
	byNumber := map[float64]int{}
	for _, r := range rels {
		if r.Removed || r.ChapterID == nil {
			continue
		}
		n, ok := chapternum.Parse("", r.Name, r.RawNumber)
		if !ok || n < 1 {
			continue // leave prologues to reconcilePrologues
		}
		title, vol := storyTitle(ChapterTitle(r.Name)), chapternum.Volume(r.Name)
		if i, found := byNumber[n]; found {
			p := &out[i]
			if p.title != title || p.chapter != *r.ChapterID || p.volume != vol {
				p.title = ""
			}
			p.releases = append(p.releases, r.ID)
			continue
		}
		byNumber[n] = len(out)
		out = append(out, position{n, title, vol, *r.ChapterID, []int64{r.ID}})
	}
	slices.SortFunc(out, func(a, b position) int {
		return cmp.Compare(a.number, b.number)
	})
	return out
}

func uniqueTitles(list []position) map[string]int {
	index := map[string]int{}
	for i, p := range list {
		if p.title == "" {
			continue
		}
		if _, ok := index[p.title]; ok {
			index[p.title] = -1
		} else {
			index[p.title] = i
		}
	}
	return index
}

// alignCatalog returns indices into the preferred catalog. Require independent
// corroboration on both lists. A title alone, even an exact one, isn't enough.
func alignCatalog(primary, other []position) map[int]int {
	a, b := uniqueTitles(primary), uniqueTitles(other)
	match := make([]int, len(other))
	for i, p := range other {
		match[i] = -1
		j, ok := a[p.title]
		if !ok || j < 0 || b[p.title] != i {
			continue
		}
		q := primary[j]
		if !compatibleVolume(p.volume, q.volume) {
			continue
		}
		match[i] = j
	}
	result := map[int]int{}
	for i := 0; i < len(match); i++ {
		j := match[i]
		if j < 0 {
			continue
		}
		x, y := other[i].number, primary[j].number
		if x == y {
			continue
		}
		// A separately numbered extra between the same two named chapters.
		base := math.Floor(x)
		if x != base && y > base && y < base+1 && i > 0 && j > 0 && i+1 < len(other) && j+1 < len(primary) &&
			match[i-1] == j-1 && match[i+1] == j+1 &&
			other[i-1].number == base && primary[j-1].number == base &&
			other[i+1].number == base+1 && primary[j+1].number == base+1 {
			result[i] = j
			continue
		}
		// Three or more consecutive whole chapters with a constant offset.
		// Never extrapolate it to an untitled chapter, a gap or a later release.
		if x != base || math.Trunc(y) != y {
			continue
		}
		count := 1
		for i+count < len(other) && match[i+count] == j+count &&
			other[i+count].number == x+float64(count) && primary[j+count].number == y+float64(count) {
			count++
		}
		if count >= 3 {
			for k := 0; k < count; k++ {
				result[i+k] = j + k
			}
		}
		i += count - 1
	}
	return result
}
