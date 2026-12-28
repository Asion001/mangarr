package sourcesearch

import (
	"context"
	"slices"
	"strings"
	"time"
	"unicode"
)

const (
	// findStep limits one round of Find, so a slow source can't use up the
	// time for the title's other names and the other sources.
	findStep = 15 * time.Second
	// findNames is how many other names Find searches by.
	findNames = 2
)

// Find looks for one title to read: at the sources set up for each language
// at the same time, by its title and then by its other names, and last at
// every catalog one by one. lang's sources win over the other languages'.
// Nil when no source has it.
func (s *Service) Find(ctx context.Context, title string, names []string, lang string) (*QuickCandidate, error) {
	st, err := s.Settings.Sources(ctx)
	if err != nil {
		return nil, err
	}
	langs := normLangs(append([]string{lang}, st.DefaultLanguages...))
	budget := time.Duration(max(st.QuickSearch.BudgetSeconds, 5)) * time.Second
	deadline := time.Now().Add(budget)
	if len(langs) > 0 {
		for _, query := range append([]string{title}, otherNames(title, names, langs)...) {
			left := time.Until(deadline)
			if left <= 0 {
				return nil, ctx.Err()
			}
			// the other names only help to recognize the title here
			sctx, cancel := context.WithTimeout(ctx, min(left, findStep))
			res, err := s.Defaults(sctx, DefaultsInput{Query: query, Titles: append([]string{title}, names...), Langs: langs})
			cancel()
			if err != nil {
				return nil, err
			}
			for _, ed := range res.Editions {
				for _, src := range ed.Sources {
					if src.Match != nil {
						return src.Match, nil
					}
				}
			}
		}
	}
	left := time.Until(deadline)
	if left <= 0 || ctx.Err() != nil {
		return nil, ctx.Err()
	}
	res, err := s.Quick(ctx, QuickSearchInput{Query: title, Titles: names}, QuickOptions{Budget: left})
	if err != nil {
		return nil, err
	}
	return res.Match, nil
}

// otherNames are the names worth another search: different from the title and
// in a script that sites in those languages list titles in.
func otherNames(title string, names, langs []string) []string {
	cyrillic := slices.ContainsFunc(langs, func(l string) bool { return slices.Contains([]string{"ru", "uk", "be", "bg", "sr", "mk"}, l) })
	cjk := slices.ContainsFunc(langs, func(l string) bool {
		return strings.HasPrefix(l, "ja") || strings.HasPrefix(l, "zh") || strings.HasPrefix(l, "ko")
	})
	seen := []string{strings.ToLower(strings.TrimSpace(title))}
	var out []string
	for _, name := range names {
		name = strings.TrimSpace(name)
		key := strings.ToLower(name)
		if name == "" || slices.Contains(seen, key) {
			continue
		}
		seen = append(seen, key)
		ok := true
		for _, r := range name {
			switch {
			case !unicode.IsLetter(r) || unicode.Is(unicode.Latin, r):
			case unicode.Is(unicode.Cyrillic, r):
				ok = ok && cyrillic
			case unicode.In(r, unicode.Han, unicode.Hiragana, unicode.Katakana, unicode.Hangul):
				ok = ok && cjk
			default:
				ok = false
			}
		}
		if ok {
			out = append(out, name)
		}
		if len(out) == findNames {
			break
		}
	}
	return out
}
