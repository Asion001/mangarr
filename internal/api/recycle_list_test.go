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

func TestRecycleListFiltersAndSorts(t *testing.T) {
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
			ser := &model.Series{Title: "Copper Clouds", SortTitle: "copper clouds", RootFolderID: root.ID, ProfileID: 1, Path: "copper", Tags: []int64{}, AddedAt: now, UpdatedAt: now}
			insert(ser)
			for i := 1; i <= 4; i++ {
				ch := &model.Chapter{SeriesID: ser.ID, NumberKey: fmt.Sprint(i), NumberSort: float64(i), State: model.ChapterMissing, FirstSeenAt: now, UpdatedAt: now}
				insert(ch)
				if i > 2 {
					insert(&model.ChapterFile{ChapterID: ch.ID, SeriesID: ser.ID, RelativePath: fmt.Sprint(i), PageCount: 23 + i%2, Size: int64(i), ImportedAt: now})
				}
				reason := "reprocessed"
				if i == 1 {
					reason = "deleted"
				}
				insert(&model.RecycledFile{SeriesID: &ser.ID, ChapterID: &ch.ID, Kind: "file", Reason: reason, SeriesTitle: ser.Title, SourceName: "Harbor Manga",
					OriginalRelativePath: fmt.Sprintf("Copper %d.cbz", i), RecycledPath: fmt.Sprint(i), Size: int64(i) * 10 << 20, PageCount: 24,
					FileSnapshot: &model.ChapterFile{Format: "avif", Upscaled: i%2 == 0, AvgWidth: 100 * i, ImportedAt: now}, RecycledAt: now.Add(-time.Duration(i) * 24 * time.Hour)})
			}
			insert(&model.RecycledFile{Kind: "folder", Reason: "series_deleted", SeriesTitle: "Birch", OriginalRelativePath: "Birch", RecycledPath: "b", Size: 1, RecycledAt: now})

			mm, err := a.Settings.MediaManagement(ctx)
			if err != nil {
				t.Fatal(err)
			}
			if mm.RecycleBinDays != 7 {
				t.Fatalf("files stay %d days, the test counts on 7", mm.RecycleBinDays)
			}
			find := func(params string) string {
				t.Helper()
				var list api.RecycleList
				if code := c.do("GET", "/api/v1/recycle-bin?"+params, "", &list); code != 200 {
					t.Fatalf("%s: %d", params, code)
				}
				if list.All != 5 {
					t.Errorf("%s: all = %d", params, list.All)
				}
				out := ""
				for _, r := range list.Items {
					out += r.Chapter + " "
				}
				return out
			}
			for _, tc := range []struct{ q, sort, want string }{
				{"why=reprocessed", "chapter", "2 3 4 "},
				{"why!=reprocessed,series_deleted", "", "1 "},
				{"size>25mb", "-size", "4 3 "},
				{"changed=yes", "", "4 "},
				{"inlibrary=no title=copper", "chapter", "1 2 "},
				{"upscaled=yes", "-width", "4 2 "},
				{"format=avif", "width", "1 2 3 4 "},
				{"purged<5", "chapter", "3 4 "},
				{"purged=6", "", "1 "},
				{"recycled>2 chapter>2", "-chapter", "4 3 "},
				{"library=comics source=\"harbor manga\"", "chapter", "1 2 3 4 "},
				{"copper 3", "", "3 "},
				{"", "chapter", "1 2 3 4  "},
				{"", "-chapter", "4 3 2 1  "},
			} {
				if got := find("q=" + url.QueryEscape(tc.q) + "&sort=" + tc.sort); got != tc.want {
					t.Errorf("%q by %q: %q, want %q", tc.q, tc.sort, got, tc.want)
				}
			}
			for _, sort := range []string{"title", "why", "pages", "purged", "recycled", "file", "nowpages", "nowsize", "source", "scanlator", "profile", "library", "format", "model", "sizeoriginal", "seconds", "downloaded"} {
				find("sort=-" + sort)
			}
			if got := find("ids=2&ids=4&sort=chapter"); got != "2 4 " {
				t.Errorf("two chosen files: %q", got)
			}
			if got := find("byTitle=true&title=Birch"); got != " " {
				t.Errorf("a title that is gone: %q", got)
			}
			var list api.RecycleList
			c.do("GET", "/api/v1/recycle-bin?byTitle=true&title=Copper+Clouds&series="+fmt.Sprint(ser.ID)+"&q=chapter%3E2", "", &list)
			if list.Total != 2 || len(list.Groups) != 1 || list.Groups[0].Count != 2 || list.Groups[0].Current != 2 || list.Groups[0].PurgeAt == nil || list.Items[0].Library != "Comics" {
				t.Errorf("one title: %+v", list)
			}
			var keys []api.RecycleKey
			if c.do("GET", "/api/v1/recycle-bin/keys?q=size%3E25mb", "", &keys); len(keys) != 2 || keys[0].SeriesID == nil {
				t.Errorf("keys: %+v", keys)
			}
		})
	}
}
