package sourcesearch

import (
	"context"
	"slices"
	"strings"
	"sync"
	"time"
	"unicode"

	"github.com/Asion001/mangarr/internal/catalogs"
	"github.com/Asion001/mangarr/internal/settings"
)

const (
	// findBudget limits the whole of Find: someone is waiting for it.
	findBudget = 20 * time.Second
	// findHeadStart is how long the sources set up for the languages search
	// alone before the other catalogs join in.
	findHeadStart = 5 * time.Second
	// findParallel is how many catalogs search at once.
	findParallel = 8
	// findNames is how many other names Find searches by.
	findNames = 2
	// sureScore is a title that is the same but for punctuation. Anything
	// less similar waits for the other sources, which may have the real one.
	sureScore = 0.97
	// After a sure match, better placed sources get a little longer: less for
	// one in the preferred language, more when that language is still open.
	sameLangGrace  = time.Second
	otherLangGrace = 3 * time.Second
)

// FindResult is what Find found.
type FindResult struct {
	// Match is nil when no source has the title.
	Match *QuickCandidate
	// Unanswered are the sources that gave no answer (blocked, failing or
	// too slow), so they may still have it.
	Unanswered []string
}

// findTarget is one catalog to search; a lower rank is preferred.
type findTarget struct {
	catalogs.Catalog
	rank      int
	preferred bool // in the first language
}

type findAnswer struct {
	target findTarget
	match  *QuickCandidate
	failed bool
}

// Find looks for one title to read, by its title and its other names, at many
// sources at the same time: the ones set up for each language first, lang's
// before the others', then the remaining catalogs. It returns with the first
// match it can be sure of instead of waiting for every source. With only,
// other languages than lang aren't searched.
func (s *Service) Find(ctx context.Context, title string, names []string, lang string, only bool) (*FindResult, error) {
	st, err := s.Settings.Sources(ctx)
	if err != nil {
		return nil, err
	}
	threshold := st.QuickSearch.Threshold
	if threshold <= 0 || threshold > 1 {
		threshold = 0.88
	}
	langs := normLangs([]string{lang})
	if !only {
		langs = normLangs(append(langs, st.DefaultLanguages...))
	}
	chosen, rest := s.findTargets(ctx, st, langs, only)
	queries := append([]string{title}, otherNames(title, names, langs)...)
	titles := append([]string{title}, names...)

	ctx, cancel := context.WithTimeout(ctx, findBudget)
	defer cancel() // stops the sources nobody waits for any more
	answers := make(chan findAnswer, len(chosen)+len(rest))
	slots := make(chan struct{}, findParallel)
	search := func(t findTarget) {
		select {
		case slots <- struct{}{}:
			defer func() { <-slots }()
		case <-ctx.Done():
			answers <- findAnswer{target: t, failed: true}
			return
		}
		a := findAnswer{target: t}
		for _, q := range queries {
			src := s.searchOne(ctx, t.Catalog, q, titles, threshold)
			a.match, a.failed = src.Match, src.Error != ""
			if a.match != nil || a.failed {
				break
			}
		}
		answers <- a
	}
	joined := make(chan struct{})
	join := sync.OnceFunc(func() { close(joined) })
	for _, t := range chosen {
		go search(t)
	}
	for _, t := range rest {
		go func() {
			select {
			case <-joined:
				search(t)
			case <-ctx.Done():
				answers <- findAnswer{target: t, failed: true}
			}
		}()
	}
	head := time.AfterFunc(findHeadStart, join)
	defer head.Stop()
	if len(chosen) == 0 { // no languages are set up
		join()
	}
	res := pickMatch(ctx, chosen, rest, answers, join)
	// a site with several languages is several sources by the same name
	slices.Sort(res.Unanswered)
	res.Unanswered = slices.Compact(res.Unanswered)
	return res, nil
}

// pickMatch reads the sources' answers until one is good enough to open.
func pickMatch(ctx context.Context, chosen, rest []findTarget, answers <-chan findAnswer, join func()) *FindResult {
	pending := map[int]findTarget{}
	for _, t := range slices.Concat(chosen, rest) {
		pending[t.rank] = t
	}
	res := &FindResult{}
	var sure, near *findAnswer
	var grace <-chan time.Time
	graceFor := time.Duration(0)
	var firstSure time.Time
	for len(pending) > 0 {
		select {
		case <-grace:
			res.Match = sure.match
			return res
		case <-ctx.Done():
			for _, t := range slices.Concat(chosen, rest) {
				if _, open := pending[t.rank]; open {
					res.Unanswered = append(res.Unanswered, t.DisplayName)
				}
			}
			clear(pending)
			continue
		case a := <-answers:
			delete(pending, a.target.rank)
			switch {
			case a.match == nil:
				if a.failed {
					res.Unanswered = append(res.Unanswered, a.target.DisplayName)
				}
			case a.match.Score >= sureScore:
				if sure == nil || a.target.rank < sure.target.rank {
					sure = &a
				}
			case near == nil || a.match.Score > near.match.Score || (a.match.Score == near.match.Score && a.target.rank < near.target.rank):
				near = &a
			}
		}
		better, chosenOpen := false, false
		for _, t := range pending {
			better = better || (sure != nil && t.rank < sure.target.rank)
			chosenOpen = chosenOpen || t.rank < len(chosen)
		}
		if sure != nil {
			if !better {
				break
			}
			if firstSure.IsZero() {
				firstSure = time.Now()
			}
			wait := otherLangGrace
			if sure.target.preferred {
				wait = sameLangGrace
			}
			if wait != graceFor {
				graceFor, grace = wait, time.After(time.Until(firstSure.Add(wait)))
			}
			continue
		}
		if !chosenOpen {
			if near != nil && near.target.rank < len(chosen) {
				break // the chosen sources are done, and this is their best
			}
			join()
		}
	}
	switch {
	case sure != nil:
		res.Match = sure.match
	case near != nil:
		res.Match = near.match
	}
	return res
}

// findTargets are the catalogs Find searches: each language's own sources,
// then every other catalog that is switched on.
func (s *Service) findTargets(ctx context.Context, st settings.Sources, langs []string, only bool) (chosen, rest []findTarget) {
	seen := map[string]bool{}
	add := func(list []findTarget, c catalogs.Catalog, preferred bool) []findTarget {
		if seen[c.Key()] {
			return list
		}
		t := findTarget{Catalog: c, rank: len(seen), preferred: preferred}
		seen[c.Key()] = true
		return append(list, t)
	}
	for i, lang := range langs {
		list, _ := s.Catalogs.Select(ctx, catalogs.Filter{Scope: catalogs.ScopeActive, Lang: lang})
		if own, ok := st.ForLanguage(lang); !ok || len(own.Sources) == 0 {
			list = list[:min(len(list), 4)] // every catalog in the language
		}
		for _, c := range list {
			chosen = add(chosen, c, i == 0)
		}
	}
	all, _ := s.Catalogs.Select(ctx, catalogs.Filter{Scope: catalogs.ScopeActive})
	for _, c := range all {
		if only && !slices.Contains([]string{langs[0], "all", "multi"}, c.Lang) {
			continue
		}
		rest = add(rest, c, len(langs) > 0 && c.Lang == langs[0])
	}
	return chosen, rest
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
