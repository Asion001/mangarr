package refresh

import (
	"fmt"
	"slices"
	"strconv"
	"testing"

	"github.com/Asion001/mangarr/internal/modules/source"
)

func samplePrologueRun(count int) []source.Chapter {
	chs := make([]source.Chapter, count)
	for i := range chs {
		label := fmt.Sprintf("0.%d", i+1)
		n, _ := strconv.ParseFloat(label, 64)
		chs[i] = source.Chapter{
			Name:      "Chapter " + label + ": Part " + strconv.Itoa(i+1),
			URL:       "/chapter/" + label,
			Number:    n,
			Scanlator: "Group A",
		}
	}
	return chs
}

func TestPrologueNumbers(t *testing.T) {
	for _, count := range []int{10, 16, 20} {
		chs := samplePrologueRun(count)
		chs[0].Name = "Chapter 0.1: First"
		chs[9].Name = "Chapter 0.10: Tenth"
		chs[1].Number = -1 // rely on the heading when no number was reported
		chs[2].Number = float64(float32(0.3))
		chs = append(chs,
			source.Chapter{URL: "/one", Name: "Chapter 1", Number: 1},
			source.Chapter{URL: "/bonus", Name: "Chapter 1.5: Bonus", Number: 1.5},
		)
		for _, order := range []string{"ascending", "descending"} {
			t.Run(fmt.Sprintf("%d/%s", count, order), func(t *testing.T) {
				before := slices.Clone(chs)
				got := prologueNumbers(chs)
				if len(got) != count {
					t.Fatalf("got %d entries, want %d", len(got), count)
				}
				for i := 1; i <= count; i++ {
					url := fmt.Sprintf("/chapter/0.%d", i)
					if want := float64(i) / 100; got[url] != want {
						t.Errorf("%s = %v, want %v", url, got[url], want)
					}
				}
				if !slices.Equal(chs, before) {
					t.Error("changed source data")
				}
			})
			slices.Reverse(chs)
		}
	}
}

func TestPrologueNumbersAmbiguous(t *testing.T) {
	run := samplePrologueRun(16)
	changed := func(edit func([]source.Chapter)) []source.Chapter {
		c := slices.Clone(run)
		edit(c)
		return c
	}
	padded := slices.Clone(run)
	for i := 0; i < 9; i++ {
		padded[i].Name = fmt.Sprintf("Chapter 0.%02d: Part %d", i+1, i+1)
		padded[i].Number = float64(i+1) / 100
	}
	tests := map[string][]source.Chapter{
		"empty":                     nil,
		"ordinary decimal":          run[4:5],
		"short":                     run[:9],
		"missing first":             run[1:],
		"missing tenth":             slices.Concat(run[:9], run[10:]),
		"gap after tenth":           slices.Concat(run[:11], run[12:]),
		"already padded":            padded,
		"missing URL":               changed(func(c []source.Chapter) { c[4].URL = "" }),
		"first and tenth share URL": changed(func(c []source.Chapter) { c[9].URL = c[0].URL }),
		"conflicting number":        changed(func(c []source.Chapter) { c[2].Number = 0.03 }),
		"mixed translations":        changed(func(c []source.Chapter) { c[4].Scanlator = "Group B" }),
		"out of order":              changed(func(c []source.Chapter) { c[0], c[9] = c[9], c[0] }),
		"split chapter":             changed(func(c []source.Chapter) { c[10].Name = "Chapter 0.11a: Part 1" }),
		"duplicate translation":     append(run, source.Chapter{URL: "/translation", Name: run[0].Name, Number: 0.1, Scanlator: "Group B"}),
		"URL reused outside run":    append(run, source.Chapter{URL: run[3].URL, Name: "Chapter 1", Number: 1}),
		"other zero decimal":        append(run, source.Chapter{URL: "/split", Name: "Extra 0.05", Number: -1}),
		"interleaved bonus":         slices.Insert(slices.Clone(run), 10, source.Chapter{URL: "/bonus", Name: "Bonus", Number: -1}),
	}
	for name, chs := range tests {
		t.Run(name, func(t *testing.T) {
			if got := prologueNumbers(chs); got != nil {
				t.Fatalf("unexpected mapping %v", got)
			}
		})
	}
}
