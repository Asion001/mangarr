package api_test

import (
	"context"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"os"
	"strings"
	"testing"
	"time"

	"net/http/httptest"

	"github.com/Asion001/mangarr/internal/api"
	"github.com/Asion001/mangarr/internal/app"
	"github.com/Asion001/mangarr/internal/config"
	"github.com/Asion001/mangarr/internal/db"
	"github.com/Asion001/mangarr/internal/dbtest"
	"github.com/Asion001/mangarr/internal/logging"
	"github.com/Asion001/mangarr/internal/model"
)

// seedLargeLibrary fills d with a big library: 540 series, some of them two
// editions of one title, with 160 chapters each and one reader's progress.
func seedLargeLibrary(tb testing.TB, d *db.DB) {
	tb.Helper()
	ctx := context.Background()
	must := func(_ any, err error) {
		tb.Helper()
		if err != nil {
			tb.Fatal(err)
		}
	}
	now := time.Now().UTC()
	must(d.NewInsert().Model(&model.RootFolder{Path: tb.TempDir()}).Exec(ctx))
	u := model.User{Username: "reader", CreatedAt: now}
	must(d.NewInsert().Model(&u).Exec(ctx))
	const works, series, chapters = 500, 540, 160
	for i := range works {
		w := model.Work{Title: fmt.Sprintf("Title %d", i), SortTitle: fmt.Sprintf("title %d", i), CreatedAt: now, UpdatedAt: now}
		must(d.NewInsert().Model(&w).Exec(ctx))
	}
	for i := range series {
		lang := "en"
		if i >= works {
			lang = "ru"
		}
		names := map[string]string{"en": fmt.Sprintf("Title %d", i), "ru": fmt.Sprintf("Название %d", i)}
		s := model.Series{WorkID: int64(i%works) + 1, Title: names["en"], SortTitle: strings.ToLower(names["en"]), Status: "ongoing", Monitored: true,
			RootFolderID: 1, Path: names["en"], ProfileID: 1, Language: lang, Tags: []int64{}, AddedAt: now, UpdatedAt: now,
			Metadata: model.SeriesMetadata{Titles: names, AltTitles: []string{"Other name", "Third name", "Другое название"},
				Description: strings.Repeat("What the title is about. ", 40), Genres: []string{"Action", "Fantasy", "Drama"},
				Tags: []string{"Magic", "School", "Time travel", "Swordplay", "Isekai"}, ExternalIDs: map[string]string{"anilist": "1", "mal": "2"},
				Ratings: map[string]model.Rating{"anilist": {Score: 7.5, Votes: 1000}, "mangadex": {Score: 8, Votes: 500}}}}
		must(d.NewInsert().Model(&s).Exec(ctx))
		list := make([]model.Chapter, chapters)
		for n := range list {
			list[n] = model.Chapter{SeriesID: s.ID, NumberKey: fmt.Sprint(n + 1), NumberSort: float64(n + 1), Monitored: true, State: "wanted", FirstSeenAt: now, UpdatedAt: now}
		}
		must(d.NewInsert().Model(&list).Exec(ctx))
	}
	for _, q := range []string{
		`INSERT INTO chapter_files (chapter_id, series_id, relative_path, size, page_count, avg_width, format, scanlator, source_name, sha256, imported_at)
			SELECT id, series_id, 'x', 1000, 20, 800, 'jpg', '', '', '', updated_at FROM chapters WHERE id % 10 = 0`,
		`UPDATE chapters SET file_id = (SELECT f.id FROM chapter_files AS f WHERE f.chapter_id = chapters.id) WHERE id % 10 = 0`,
		`INSERT INTO title_read_states (user_id, title_id, number_key, chapter_id, completed, page, synced_at)
			SELECT ?, s.work_id, c.number_key, MIN(c.id), TRUE, 0, MIN(c.updated_at) FROM chapters AS c JOIN series AS s ON s.id = c.series_id
			WHERE c.number_sort <= 8 GROUP BY s.work_id, c.number_key`,
	} {
		args := []any{}
		if strings.Contains(q, "?") {
			args = append(args, u.ID)
		}
		must(d.NewRaw(q, args...).Exec(ctx))
	}
	if d.Kind == db.Postgres {
		must(d.ExecContext(ctx, "ANALYZE"))
	}
}

// BenchmarkLibrary times the library's lists on a large library. With
// MANGARR_TEST_POSTGRES set it runs on Postgres.
func BenchmarkLibrary(b *testing.B) {
	dsn := "sqlite://" + b.TempDir() + "/t.db"
	if os.Getenv("MANGARR_TEST_POSTGRES") != "" {
		dsn = dbtest.PostgresDSN(b)
	}
	cfg := &config.Config{DataDir: b.TempDir(), DB: dsn, AuthDisabled: true}
	_, ring := logging.Setup("error", io.Discard)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	a, err := app.New(ctx, cfg, slog.New(slog.NewTextHandler(io.Discard, nil)), ring)
	if err != nil {
		b.Fatal(err)
	}
	defer a.Close()
	seedLargeLibrary(b, a.DB)
	srv := httptest.NewServer(api.New(a))
	defer srv.Close()
	for _, bc := range []struct {
		path    string
		changed bool // something in the library changes before each request
	}{
		{"/series/search?sort=title", false}, {"/series/search?sort=title", true},
		{"/series", false}, {"/series", true}, {"/reading/shelf", false}, {"/reading/shelf", true},
	} {
		path, name := bc.path, bc.path[1:]
		if bc.changed {
			name += "/changed"
		}
		b.Run(name, func(b *testing.B) {
			for b.Loop() {
				if bc.changed {
					if _, err := a.DB.NewRaw("UPDATE chapters SET updated_at = updated_at WHERE id = 1").Exec(ctx); err != nil {
						b.Fatal(err)
					}
				}
				resp, err := http.Get(srv.URL + "/api/v1" + path)
				if err != nil {
					b.Fatal(err)
				}
				n, _ := io.Copy(io.Discard, resp.Body)
				resp.Body.Close()
				if resp.StatusCode != 200 || n < 100 {
					b.Fatalf("%s: %d, %d bytes", path, resp.StatusCode, n)
				}
				b.ReportMetric(float64(n), "bytes")
			}
		})
	}
}
