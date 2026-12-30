package listquery

import (
	"context"
	"encoding/json"
	"os"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/Asion001/mangarr/internal/db"
	"github.com/Asion001/mangarr/internal/dbtest"
)

type cases struct {
	Rows []struct {
		ID                    int64
		Title, Status, Source string
		Genre                 []string
		Chapter               float64
		Size                  int64
	}
	Cases []struct {
		Text string
		IDs  []int64
	}
}

var testFields = Fields{
	"status":  {Expr: "r.status"},
	"genre":   {Expr: "g.name", Exists: "EXISTS (SELECT 1 FROM lq_genres AS g WHERE g.row_id = r.id AND ?)"},
	"source":  {Kind: Text, Expr: "NULLIF(r.source, '')"},
	"chapter": {Kind: Number, Expr: "r.chapter"},
	"size":    {Kind: Size, Expr: "r.size"},
	"added":   {Kind: Days, Expr: "r.added"},
}

// The same rows and texts as the web UI's own reader of this language.
func TestSharedCases(t *testing.T) {
	raw, err := os.ReadFile("../../web/src/lib/listQuery.cases.json")
	if err != nil {
		t.Fatal(err)
	}
	var c cases
	if err := json.Unmarshal(raw, &c); err != nil {
		t.Fatal(err)
	}
	dbtest.ForEachDialect(t, func(t *testing.T, db *db.DB) {
		ctx := context.Background()
		for _, sql := range []string{
			"CREATE TABLE lq_rows (id BIGINT PRIMARY KEY, title TEXT, status TEXT, source TEXT, chapter DOUBLE PRECISION, size BIGINT, added TIMESTAMP)",
			"CREATE TABLE lq_genres (row_id BIGINT, name TEXT)",
		} {
			if _, err := db.ExecContext(ctx, sql); err != nil {
				t.Fatal(err)
			}
		}
		for _, r := range c.Rows {
			if _, err := db.NewRaw("INSERT INTO lq_rows VALUES (?, ?, ?, ?, ?, ?, ?)", r.ID, r.Title, r.Status, r.Source, r.Chapter, r.Size, time.Now().UTC().Add(-time.Duration(r.ID*24-12)*time.Hour)).Exec(ctx); err != nil {
				t.Fatal(err)
			}
			for _, g := range r.Genre {
				if _, err := db.NewRaw("INSERT INTO lq_genres VALUES (?, ?)", r.ID, g).Exec(ctx); err != nil {
					t.Fatal(err)
				}
			}
		}
		find := func(text string) []int64 {
			t.Helper()
			rules, words := testFields.Parse(text)
			q := testFields.Where(db.NewSelect().TableExpr("lq_rows AS r").Column("r.id"), rules)
			for _, w := range strings.Fields(words) {
				sql, args := Contains("r.title", w)
				q = q.Where(sql, args...)
			}
			ids := []int64{}
			if err := q.OrderExpr("r.id").Scan(ctx, &ids); err != nil {
				t.Fatalf("%q: %v", text, err)
			}
			return ids
		}
		for _, tc := range c.Cases {
			if got := find(tc.Text); !reflect.DeepEqual(got, tc.IDs) {
				t.Errorf("%q found %v, want %v", tc.Text, got, tc.IDs)
			}
		}
		// row N was added N days ago, less half a day
		for text, want := range map[string][]int64{"added<2": {1, 2}, "added>2": {3, 4, 5}, "added=2": {3}, "added!=2": {1, 2, 4, 5}, "steel_": {}, "%": {}} {
			if got := find(text); !reflect.DeepEqual(got, want) {
				t.Errorf("%q found %v, want %v", text, got, want)
			}
		}
	})
}
