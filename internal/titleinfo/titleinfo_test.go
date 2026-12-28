package titleinfo_test

import (
	"context"
	"errors"
	"log/slog"
	"slices"
	"sync"
	"testing"
	"time"

	"github.com/Asion001/mangarr/internal/db"
	"github.com/Asion001/mangarr/internal/dbtest"
	"github.com/Asion001/mangarr/internal/metadataagg"
	"github.com/Asion001/mangarr/internal/model"
	"github.com/Asion001/mangarr/internal/modules/metadata"
	"github.com/Asion001/mangarr/internal/titleinfo"
)

// Titles are looked up in the order they were wanted, the newest list
// first; answers (also "nobody has it") are remembered, failures aren't and
// aren't retried at once, and an old answer shows while it is looked up again.
func TestLookups(t *testing.T) {
	dbtest.ForEachDialect(t, func(t *testing.T, d *db.DB) {
		ctx := t.Context()
		var mu sync.Mutex
		var asked []string
		s := titleinfo.New(d, nil, slog.New(slog.DiscardHandler))
		s.Lookup = func(_ context.Context, link model.SeriesSource, name string) (*metadataagg.Candidate, error) {
			mu.Lock()
			defer mu.Unlock()
			asked = append(asked, name)
			switch name {
			case "Nobody Has It":
				return nil, nil
			case "Down":
				return nil, errors.New("provider down")
			}
			return &metadataagg.Candidate{ModuleID: 3, SeriesMetadata: metadata.SeriesMetadata{Provider: "p", ID: link.MangaURL, Year: 2020,
				Genres: []string{"Action"}, Rating: &model.Rating{Score: 87, Max: 100, Votes: 500}}}, nil
		}
		title := func(name string) titleinfo.Title { return titleinfo.Title{Name: name, SourceID: "a", URL: "/" + name} }
		want := func(names ...string) map[string]*model.TitleInfo {
			t.Helper()
			var list []titleinfo.Title
			for _, n := range names {
				list = append(list, title(n))
			}
			known, err := s.Want(ctx, list)
			if err != nil {
				t.Fatal(err)
			}
			return known
		}
		settle := func() {
			t.Helper()
			for end := time.Now().Add(5 * time.Second); len(s.Pending()) > 0; time.Sleep(5 * time.Millisecond) {
				if time.Now().After(end) {
					t.Fatalf("still pending: %v", s.Pending())
				}
			}
		}
		want("One", "Two", "ONE!")
		if known := want("Nobody Has It", "Down", "Two"); len(known) != 0 {
			t.Fatalf("known before any lookup: %v", known)
		}
		if err := s.Start(ctx); err != nil {
			t.Fatal(err)
		}
		settle()
		if got := []string{"Nobody Has It", "Down", "Two", "One"}; !slices.Equal(asked, got) {
			t.Fatalf("asked %v, want %v", asked, got)
		}

		known := want("One", "Two", "Nobody Has It", "Down")
		settle()
		if len(asked) != 4 {
			t.Fatalf("asked again: %v", asked)
		}
		if one := known["one"]; one == nil || one.ID != "/One" || one.ModuleID != 3 || one.Rating.OutOf10() != 8.7 || one.Genres[0] != "Action" {
			t.Fatalf("one: %+v", one)
		}
		if info, ok := known["nobody has it"]; !ok || info != nil {
			t.Fatalf("a title nobody has isn't remembered: %v %v", info, ok)
		}
		if _, ok := known["down"]; ok {
			t.Fatal("a failed lookup was remembered as an answer")
		}

		if _, err := d.NewUpdate().Model((*model.TitleLookup)(nil)).Set("fetched_at = ?", time.Now().UTC().Add(-10*24*time.Hour)).
			Where("title_key = ?", "one").Exec(ctx); err != nil {
			t.Fatal(err)
		}
		if known := want("One"); known["one"] == nil {
			t.Fatal("an old answer should show while it is looked up again")
		}
		settle()
		if len(asked) != 5 || asked[4] != "One" {
			t.Fatalf("old answer wasn't looked up again: %v", asked)
		}

		if info, err := s.Find(ctx, title("Two")); err != nil || info == nil || len(asked) != 5 {
			t.Fatalf("find a known title: %v %v %v", info, err, asked)
		}
		if info, err := s.Find(ctx, title("Three")); err != nil || info == nil || len(asked) != 6 {
			t.Fatalf("find a new title: %v %v %v", info, err, asked)
		}
	})
}
