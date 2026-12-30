package api_test

import (
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"net/url"
	"testing"
	"time"

	"github.com/Asion001/mangarr/internal/api"
	"github.com/Asion001/mangarr/internal/app"
	"github.com/Asion001/mangarr/internal/config"
	"github.com/Asion001/mangarr/internal/dbtest"
	"github.com/Asion001/mangarr/internal/logging"
	"github.com/Asion001/mangarr/internal/model"
)

func TestWantedFiltersAndSorts(t *testing.T) {
	for dialect, dsn := range dbtest.DSNs(t) {
		t.Run(dialect, func(t *testing.T) {
			ctx := t.Context()
			_, ring := logging.Setup("error", io.Discard)
			a, err := app.New(ctx, &config.Config{DataDir: t.TempDir(), DB: dsn, AuthDisabled: true}, slog.New(slog.NewTextHandler(io.Discard, nil)), ring)
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(func() { _ = a.Close() })
			srv := httptest.NewServer(api.New(a))
			defer srv.Close()
			c := caller{t, http.DefaultClient, srv.URL}
			insert := func(row any) {
				t.Helper()
				if _, err := a.DB.NewInsert().Model(row).Exec(ctx); err != nil {
					t.Fatal(err)
				}
			}
			now := time.Now().UTC()
			root := &model.RootFolder{Path: t.TempDir(), Name: "Comics", CreatedAt: now}
			insert(root)
			for n, title := range []string{"Copper Clouds", "Birch"} {
				ser := &model.Series{Title: title, SortTitle: title, Monitored: true, RootFolderID: root.ID, ProfileID: 1, Path: title, Language: "en", Tags: []int64{}, AddedAt: now, UpdatedAt: now}
				insert(ser)
				src := &model.SeriesSource{SeriesID: ser.ID, SourceID: "x", SourceName: "Harbor Manga", CreatedAt: now}
				insert(src)
				for i := 1; i <= 3; i++ {
					released := now.Add(-time.Duration(10*n+i) * 24 * time.Hour)
					ch := &model.Chapter{SeriesID: ser.ID, NumberKey: fmt.Sprint(10*n + i), NumberSort: float64(10*n + i), Monitored: i < 3, State: model.ChapterMissing, ReleaseDate: &released, FirstSeenAt: now, UpdatedAt: now}
					insert(ch)
					if i == 1 {
						insert(&model.ChapterRelease{SeriesID: ser.ID, ChapterID: &ch.ID, SeriesSourceID: src.ID, ChapterURL: fmt.Sprint(ch.ID), CreatedAt: now})
					}
				}
			}
			for _, tc := range []struct{ q, sort, want string }{
				{"", "", "1 2 11 12 "},
				{"", "title,-chapter", "12 11 2 1 "},
				{"releases=0", "chapter", "2 12 "},
				{"chapter>1 chapter<12", "-chapter", "11 2 "},
				{"copper", "", "1 2 "},
				{"library=comics language=en title!=copper", "", "11 12 "},
				{"released<5 cleaned=no state=missing", "", "1 2 "},
			} {
				var list api.WantedPage
				if code := c.do("GET", "/api/v1/wanted/missing?q="+url.QueryEscape(tc.q)+"&sort="+tc.sort, "", &list); code != 200 {
					t.Fatalf("%q: %d", tc.q, code)
				}
				got := ""
				for _, ch := range list.Items {
					got += ch.NumberKey + " "
				}
				if got != tc.want || list.All != 4 {
					t.Errorf("%q by %q: %q of %d, want %q of 4", tc.q, tc.sort, got, list.All, tc.want)
				}
			}
			for _, sort := range []string{"state", "released", "releases", "name", "volume", "seen", "changed", "cleaned", "language", "library"} {
				if code := c.do("GET", "/api/v1/wanted/missing?sort=-"+sort, "", nil); code != 200 {
					t.Errorf("sort by %s: %d", sort, code)
				}
			}
			var titles []api.WantedTitle
			c.do("GET", "/api/v1/wanted/titles", "", &titles)
			if len(titles) != 2 || titles[0].Title != "Copper Clouds" || titles[0].Count != 2 || titles[0].NoSource != 1 {
				t.Errorf("titles = %+v", titles)
			}
			var keys []api.WantedKey
			c.do("GET", "/api/v1/wanted/keys?q=releases%3D0", "", &keys)
			if len(keys) != 2 {
				t.Errorf("keys = %+v", keys)
			}
		})
	}
}
