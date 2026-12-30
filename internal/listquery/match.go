package listquery

import (
	"math"
	"slices"
	"strings"
)

// Value is what a row held in memory has for a field: words, or a number.
// Empty holds nothing, and passes only "is not".
type Value struct {
	Words   []string
	Number  float64
	Numeric bool
}

// Words is a value of one or more words; empty ones are left out.
func Words(words ...string) Value {
	return Value{Words: slices.DeleteFunc(slices.Clone(words), func(w string) bool { return w == "" })}
}

// Num is a number. Bytes for a Size field, days ago for a Days field.
func Num(n float64) Value { return Value{Number: n, Numeric: true} }

// Match says whether a row's value passes the rule, for lists filtered in
// memory; Where is the same for lists the database filters.
func (r Rule) Match(kind Kind, v Value) bool {
	negative := r.Op == "!="
	if !v.Numeric && len(v.Words) == 0 {
		return negative
	}
	one := func(want string) bool {
		if v.Numeric {
			n, ok := number(want, kind)
			if !ok {
				return false
			}
			switch r.Op {
			case "<":
				return v.Number < n
			case "<=":
				return v.Number <= n
			case ">":
				return v.Number > n
			case ">=":
				return v.Number >= n
			}
			if kind == Days { // that day: between n and n+1 days ago
				return math.Floor(v.Number) == n
			}
			return v.Number == n
		}
		return slices.ContainsFunc(v.Words, func(have string) bool {
			if kind == Text {
				return strings.Contains(strings.ToLower(have), strings.ToLower(want))
			}
			return strings.EqualFold(have, want)
		})
	}
	hit := slices.ContainsFunc(r.Any, func(group []string) bool {
		return !slices.ContainsFunc(group, func(want string) bool { return !one(want) })
	})
	return hit != negative
}
