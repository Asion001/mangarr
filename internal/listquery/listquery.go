// Package listquery reads the filter text of the web UI's list search bars
// (status=failed chapter>24 "genre=action;drama" and plain words) and turns
// it into SQL conditions. web/src/lib/listQuery.ts reads the same language
// for the lists filtered in the browser; both run listQuery.cases.json.
package listquery

import (
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/uptrace/bun"
)

// Kind is how a field's values compare.
type Kind int

const (
	// Choice is equal to one of a few values, ignoring case.
	Choice Kind = iota
	// Text contains the value, ignoring case.
	Text
	// Number compares as a number.
	Number
	// Size compares bytes; 20mb and 1.5gb work, a bare number is megabytes.
	Size
	// Days compares how many days ago a time was.
	Days
	// Left compares how many days are left of the Field's Keep days since a time.
	Left
)

// Field is something a list can be filtered by.
type Field struct {
	Kind Kind
	// Expr is the SQL expression holding the value (NULL or '' is empty).
	Expr string
	// Args are the expression's arguments.
	Args []any
	// Keep is how many days a Left field counts down from.
	Keep int
	// Exists wraps a condition on Expr for values in another table, like
	// "EXISTS (SELECT 1 FROM x WHERE x.id = j.id AND ?)".
	Exists string
	// Match replaces everything above: the condition for one typed value.
	Match func(value string) (sql string, args []any)
}

// Fields are a list's fields by the word typed for them.
type Fields map[string]Field

// Rule is one typed rule. Any of the groups will do; a group needs all of its
// values.
type Rule struct {
	Key string
	Op  string
	Any [][]string
}

// maxRules bounds what one request can ask the database to work out.
const maxRules, maxValues = 40, 200

var tokens = regexp.MustCompile(`([^\s<>=!"]+)(<=|>=|!=|=|<|>)((?:"[^"]*"?|[^\s"])*)`)

func values(raw string) [][]string {
	out, cur, quoted := [][]string{{}}, strings.Builder{}, false
	end := func() {
		if v := strings.TrimSpace(cur.String()); v != "" {
			out[len(out)-1] = append(out[len(out)-1], v)
		}
		cur.Reset()
	}
	for _, c := range raw {
		switch {
		case c == '"':
			quoted = !quoted
		case c == ',' && !quoted:
			end()
			out = append(out, []string{})
		case c == ';' && !quoted:
			end()
		default:
			cur.WriteRune(c)
		}
	}
	end()
	kept := out[:0]
	for _, g := range out {
		if len(g) > 0 {
			kept = append(kept, g)
		}
	}
	return kept
}

// Parse splits text into rules on the known fields and the words left over.
func (f Fields) Parse(text string) (rules []Rule, words string) {
	var rest strings.Builder
	at, count := 0, 0
	for _, m := range tokens.FindAllStringSubmatchIndex(text, -1) {
		key := strings.ToLower(text[m[2]:m[3]])
		if _, ok := f[key]; !ok {
			continue
		}
		rest.WriteString(text[at:m[0]])
		rest.WriteByte(' ')
		at = m[1]
		r := Rule{Key: key, Op: text[m[4]:m[5]], Any: values(text[m[6]:m[7]])}
		for _, g := range r.Any {
			count += len(g)
		}
		if len(r.Any) > 0 && len(rules) < maxRules && count <= maxValues {
			rules = append(rules, r)
		}
	}
	rest.WriteString(text[at:])
	return rules, strings.Join(strings.Fields(rest.String()), " ")
}

var numberRe = regexp.MustCompile(`^#?(-?\d+(?:\.\d*)?|-?\.\d+)\s*(kb|mb|gb|tb|d)?$`)

func number(text string, kind Kind) (float64, bool) {
	m := numberRe.FindStringSubmatch(strings.ToLower(text))
	if m == nil {
		return 0, false
	}
	n, err := strconv.ParseFloat(m[1], 64)
	if err != nil {
		return 0, false
	}
	if kind == Size {
		switch m[2] {
		case "kb":
			n *= 1 << 10
		case "gb":
			n *= 1 << 30
		case "tb":
			n *= 1 << 40
		default:
			n *= 1 << 20
		}
	}
	return n, true
}

// like escapes LIKE's own signs; the condition says ESCAPE '!'.
var like = strings.NewReplacer("!", "!!", "%", "!%", "_", "!_")

// Contains is the condition "expr has text in it", ignoring case.
func Contains(expr, text string) (string, []any) {
	return "LOWER(" + expr + ") LIKE ? ESCAPE '!'", []any{"%" + like.Replace(strings.ToLower(text)) + "%"}
}

const never = "1 = 0"

func (f Field) one(op, value string, now time.Time) (string, []any) {
	if f.Match != nil {
		return f.Match(value)
	}
	var sql string
	var args []any
	switch f.Kind {
	case Number, Size:
		n, ok := number(value, f.Kind)
		if !ok {
			return never, nil
		}
		sql, args = f.Expr+" "+op+" ?", append(append([]any{}, f.Args...), n)
	case Days:
		n, ok := number(value, f.Kind)
		if !ok {
			return never, nil
		}
		at := func(days float64) time.Time { return now.UTC().Add(-time.Duration(days * 24 * float64(time.Hour))) }
		switch op {
		case "=": // that day: between n and n+1 days ago
			sql = f.Expr + " <= ? AND " + f.Expr + " > ?"
			args = append(append(append(append([]any{}, f.Args...), at(n)), f.Args...), at(n+1))
		default: // more days ago is an earlier time
			flip := map[string]string{"<": ">", "<=": ">=", ">": "<", ">=": "<="}[op]
			sql, args = f.Expr+" "+flip+" ?", append(append([]any{}, f.Args...), at(n))
		}
	case Left:
		n, ok := number(value, f.Kind)
		if !ok || f.Keep <= 0 {
			return never, nil
		}
		at := func(left float64) time.Time {
			return now.UTC().Add(-time.Duration((float64(f.Keep) - left) * 24 * float64(time.Hour)))
		}
		if op == "=" { // shown rounded up: 1 is anything up to a day
			sql = f.Expr + " > ? AND " + f.Expr + " <= ?"
			args = append(append(append(append([]any{}, f.Args...), at(n-1)), f.Args...), at(n))
		} else {
			switch op { // fewer than 5 is 4 or less, once rounded up
			case "<":
				op, n = "<=", n-1
			case ">=":
				op, n = ">", n-1
			}
			sql, args = f.Expr+" "+op+" ?", append(append([]any{}, f.Args...), at(n))
		}
	case Text:
		sql, args = Contains(f.Expr, value)
		args = append(append([]any{}, f.Args...), args...)
	default:
		sql, args = "LOWER("+f.Expr+") = ?", append(append([]any{}, f.Args...), strings.ToLower(value))
	}
	if f.Exists != "" {
		sql = strings.Replace(f.Exists, "?", "("+sql+")", 1)
	}
	return sql, args
}

// Where adds the rules' conditions to q; each rule must hold.
func (f Fields) Where(q *bun.SelectQuery, rules []Rule) *bun.SelectQuery {
	now := time.Now()
	for _, r := range rules {
		field := f[r.Key]
		op := r.Op
		negative := op == "!="
		if negative {
			op = "="
		}
		var or []string
		var args []any
		for _, group := range r.Any {
			var and []string
			for _, v := range group {
				sql, a := field.one(op, v, now)
				and = append(and, "("+sql+")")
				args = append(args, a...)
			}
			or = append(or, "("+strings.Join(and, " AND ")+")")
		}
		// COALESCE: an empty value fails a rule, and passes "is not"
		sql := "COALESCE((" + strings.Join(or, " OR ") + "), ?)"
		args = append(args, false)
		if negative {
			sql = "NOT " + sql
		}
		q = q.Where(sql, args...)
	}
	return q
}

// Values lists every value typed for key.
func Values(rules []Rule, key string) []string {
	var out []string
	for _, r := range rules {
		if r.Key == key {
			for _, g := range r.Any {
				out = append(out, g...)
			}
		}
	}
	return out
}

// Sort is something a list can be ordered by.
type Sort struct {
	Expr string
	// Text values sort by their lower case, and an empty one counts as none.
	Text bool
	Args []any
}

// Sorts are a list's orders by the name of the column or grouping.
type Sorts map[string]Sort

// Order puts q in the order asked for: names separated by commas, the most
// important first, each with "-" for descending. Rows without a value come
// last either way; unknown names are left out.
func (s Sorts) Order(q *bun.SelectQuery, order string) *bun.SelectQuery {
	for i, name := range strings.Split(order, ",") {
		if i == 6 {
			break
		}
		name, desc := strings.CutPrefix(strings.TrimSpace(name), "-")
		by, ok := s[name]
		if !ok {
			continue
		}
		expr := by.Expr
		if by.Text {
			expr = "LOWER(NULLIF(" + expr + ", ''))"
		}
		dir := ""
		if desc {
			dir = " DESC"
		}
		q = q.OrderExpr("CASE WHEN "+expr+" IS NULL THEN 1 ELSE 0 END", by.Args...).OrderExpr(expr+dir, by.Args...)
	}
	return q
}
