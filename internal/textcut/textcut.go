// Package textcut makes text from elsewhere (an error page, a description)
// safe to keep: Postgres refuses text that isn't valid UTF-8, which cutting
// at a byte can produce, and text with a NUL in it.
package textcut

import (
	"strings"
	"unicode/utf8"
)

// Clean drops what a database column can't hold.
func Clean(s string) string {
	return strings.ReplaceAll(strings.ToValidUTF8(s, "\uFFFD"), "\x00", "")
}

// Cut is s cleaned and cut to at most n bytes, never inside a character.
func Cut(s string, n int) string {
	s = Clean(s)
	if len(s) <= n {
		return s
	}
	for n > 0 && !utf8.RuneStart(s[n]) {
		n--
	}
	return s[:n]
}

// Ellipsis is Cut with "…" after text that was cut.
func Ellipsis(s string, n int) string {
	if c := Cut(s, n); len(c) < len(Clean(s)) {
		return c + "…"
	}
	return Clean(s)
}
