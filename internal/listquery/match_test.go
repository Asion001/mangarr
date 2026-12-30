package listquery

import (
	"encoding/json"
	"os"
	"reflect"
	"strings"
	"testing"
)

// The same rows and texts as the database and the web UI.
func TestMatchSharedCases(t *testing.T) {
	raw, err := os.ReadFile("../../web/src/lib/listQuery.cases.json")
	if err != nil {
		t.Fatal(err)
	}
	var c cases
	if err := json.Unmarshal(raw, &c); err != nil {
		t.Fatal(err)
	}
	for _, tc := range c.Cases {
		rules, words := testFields.Parse(tc.Text)
		got := []int64{}
	rows:
		for _, row := range c.Rows {
			for _, w := range strings.Fields(words) {
				if !strings.Contains(strings.ToLower(row.Title), strings.ToLower(w)) {
					continue rows
				}
			}
			values := map[string]Value{"status": Words(row.Status), "genre": Words(row.Genre...), "source": Words(row.Source), "chapter": Num(row.Chapter), "size": Num(float64(row.Size))}
			for _, r := range rules {
				if !r.Match(testFields[r.Key].Kind, values[r.Key]) {
					continue rows
				}
			}
			got = append(got, row.ID)
		}
		if !reflect.DeepEqual(got, tc.IDs) {
			t.Errorf("%q found %v, want %v", tc.Text, got, tc.IDs)
		}
	}
}

func TestMatchDays(t *testing.T) {
	for text, want := range map[string]bool{"added<2": true, "added=1": true, "added=2": false, "added!=1": false, "added>1": true, "added>2": false} {
		rules, _ := testFields.Parse(text)
		if got := rules[0].Match(Days, Num(1.5)); got != want {
			t.Errorf("%q on 1.5 days: %v", text, got)
		}
	}
}
