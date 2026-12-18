package sites

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/Asion001/mangarr/internal/sources/sourcekit"
)

// The answers below are trimmed from the site's own. Note that its search
// index writes image paths with the "/static/" prefix and its browse
// endpoints without it.
const (
	atSearchJSON = `{"found":41,"hits":[
	  {"document":{"id":"CM0wz","title":"BERSERK","englishTitle":"Berserk","chapterCount":403,
	    "poster":"/static/posters/abc.jpg"}},
	  {"document":{"id":"Bb7s6","title":"Berserk of Gluttony","poster":"/static/posters/def.jpg"}}]}`

	atBrowseJSON = `{"items":[{"id":"XnorR","title":"Myst, Might, Mayhem","image":"posters/ghi.jpg"}]}`

	atPageJSON = `{"mangaPage":{"id":"CM0wz","title":"BERSERK","englishTitle":"Berserk","status":"Ongoing",
	  "synopsis":"His name is Guts.","poster":{"image":"posters/abc.jpg"},
	  "authors":[{"name":"MIURA Kentaro","type":"Author"},{"name":"Studio Gaga","type":"Artist"}],
	  "genres":[{"name":"Action"},{"name":"Fantasy"}],
	  "scanlators":[{"id":"team-1","name":"Alpha"}],"totalChapterCount":37.5}}`

	atChaptersJSON = `{"chapters":[
	  {"id":"KrQuF","scanlationMangaId":"team-1","title":"Chapter 386","number":386,"createdAt":1783633137519},
	  {"id":"E5PXRSUC","scanlationMangaId":"team-1","title":"Prologue 1","number":1,"createdAt":1752583810864}]}`

	atReadJSON = `{"readChapter":{"id":"KrQuF","pages":[
	  {"image":"/static/pages/team-1/KrQuF/0.webp","width":690,"height":12000},{"image":"pages/team-1/KrQuF/1.webp"}]}}`
)

func newAtsumaru(t *testing.T) *atsumaru {
	t.Helper()
	mux := http.NewServeMux()
	mux.HandleFunc("/collections/manga/documents/search", func(w http.ResponseWriter, r *http.Request) {
		q := r.URL.Query()
		if q.Get("q") != "berserk" || q.Get("query_by") == "" {
			t.Errorf("search query %v", q)
		}
		if !strings.Contains(q.Get("filter_by"), "isAdult:=false") {
			t.Errorf("adult titles are not filtered out: %q", q.Get("filter_by"))
		}
		// the live index answers 400 to a value-less filter such as "field:!=*"
		if strings.Contains(q.Get("filter_by"), "!=*") {
			t.Errorf("filter the index rejects: %q", q.Get("filter_by"))
		}
		_, _ = w.Write([]byte(atSearchJSON))
	})
	mux.HandleFunc("/api/home2/popular", func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Query().Get("timeframe") != "daily" {
			t.Errorf("timeframe %q", r.URL.Query().Get("timeframe"))
		}
		_, _ = w.Write([]byte(atBrowseJSON))
	})
	mux.HandleFunc("/api/manga/page", func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Query().Get("id") != "CM0wz" {
			t.Errorf("manga id %q", r.URL.Query().Get("id"))
		}
		_, _ = w.Write([]byte(atPageJSON))
	})
	mux.HandleFunc("/api/manga/allChapters", func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Query().Get("mangaId") != "CM0wz" {
			t.Errorf("manga id %q", r.URL.Query().Get("mangaId"))
		}
		_, _ = w.Write([]byte(atChaptersJSON))
	})
	mux.HandleFunc("/api/read/chapter", func(w http.ResponseWriter, r *http.Request) {
		q := r.URL.Query()
		if q.Get("mangaId") != "CM0wz" || q.Get("chapterId") != "KrQuF" {
			t.Errorf("read %v", q)
		}
		_, _ = w.Write([]byte(atReadJSON))
	})
	srv := httptest.NewServer(mux)
	t.Cleanup(srv.Close)
	return &atsumaru{c: sourcekit.NewClient(srv.Client()), site: srv.URL, cdn: "https://cdn.example"}
}

// TestAtsumaru reads a series the way the library does: find it, read its
// details, list chapters, then a chapter's pages.
func TestAtsumaru(t *testing.T) {
	a := newAtsumaru(t)
	ctx := context.Background()

	res, err := a.Search(ctx, "berserk", 1)
	if err != nil || len(res.Mangas) != 2 || !res.HasNext { // 41 found, 40 to a page
		t.Fatalf("search: %v %+v", err, res)
	}
	got := res.Mangas[0]
	if got.Title != "Berserk" || got.URL != "/manga/CM0wz" || got.ID != "CM0wz" ||
		got.CoverURL != "https://cdn.example/static/posters/abc.jpg" || got.Chapters == nil || *got.Chapters != 403 {
		t.Fatalf("result %+v", got)
	}

	pop, err := a.Popular(ctx, 1)
	if err != nil || len(pop.Mangas) != 1 || pop.Mangas[0].CoverURL != "https://cdn.example/static/posters/ghi.jpg" {
		t.Fatalf("popular: %v %+v", err, pop)
	}

	d, err := a.Details(ctx, sourcekit.Ref{URL: got.URL, ID: got.ID})
	if err != nil || d.Status != sourcekit.StatusOngoing || d.Author != "MIURA Kentaro" || d.Artist != "Studio Gaga" ||
		len(d.Genres) != 2 || d.Description != "His name is Guts." || d.Chapters != nil {
		t.Fatalf("details: %v %+v", err, d)
	}

	chs, err := a.Chapters(ctx, sourcekit.Ref{URL: d.URL, ID: d.ID})
	if err != nil || len(chs) != 2 {
		t.Fatalf("chapters: %v %+v", err, chs)
	}
	if chs[0].Number != 386 || chs[0].URL != "/read/CM0wz/KrQuF" || chs[0].Scanlator != "Alpha" || chs[0].UploadedAt == nil {
		t.Fatalf("chapter %+v", chs[0])
	}

	// the chapter url carries both ids, so pages need nothing else remembered
	pages, err := a.Pages(ctx, sourcekit.PageRef{URL: chs[0].URL})
	if err != nil || len(pages) != 2 {
		t.Fatalf("pages: %v %+v", err, pages)
	}
	if pages[0].URL != "https://cdn.example/static/pages/team-1/KrQuF/0.webp" ||
		pages[1].URL != "https://cdn.example/static/pages/team-1/KrQuF/1.webp" {
		t.Fatalf("pages %+v", pages)
	}
	if pages[0].Width != 690 || pages[0].Height != 12000 || pages[1].Width != 0 {
		t.Fatalf("page sizes %+v", pages)
	}
	if pages[0].Headers["Referer"] == "" {
		t.Fatalf("page headers %+v", pages[0].Headers)
	}
}

// TestAtsumaruScrambledPages: the site deals a scraper's page list out in a
// shuffled order. Images named by their place are put back in order; a
// chapter named by hash is refused while the canary chapter comes back
// shuffled, and kept as listed when it comes back in order.
func TestAtsumaruScrambledPages(t *testing.T) {
	canary := `{"readChapter":{"pages":[{"image":"/static/pages/m/c/0.webp"},{"image":"/static/pages/m/c/1.webp"},{"image":"/static/pages/m/c/2.webp"}]}}`
	canaryReads := 0
	mux := http.NewServeMux()
	mux.HandleFunc("/api/read/chapter", func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Query().Get("chapterId") {
		case "named":
			_, _ = w.Write([]byte(`{"readChapter":{"pages":[
			  {"number":0,"image":"/static/pages/m/named/2.webp","width":800,"height":1200},
			  {"number":1,"image":"/static/pages/m/named/10.webp"},
			  {"number":2,"image":"/static/pages/m/named/0.webp"},
			  {"number":3,"image":"/static/pages/m/named/1.webp"}]}}`))
		case "hashed":
			_, _ = w.Write([]byte(`{"readChapter":{"pages":[
			  {"number":0,"image":"/static/pages/m/hashed/b468.avif"},
			  {"number":1,"image":"/static/pages/m/hashed/5a6e.avif"}]}}`))
		case "canary":
			canaryReads++
			_, _ = w.Write([]byte(canary))
		default:
			http.NotFound(w, r)
		}
	})
	srv := httptest.NewServer(mux)
	t.Cleanup(srv.Close)
	ctx := context.Background()
	newSite := func() *atsumaru {
		return &atsumaru{c: sourcekit.NewClient(srv.Client()), site: srv.URL, cdn: "https://cdn.example", canary: [2]string{"m", "canary"}}
	}
	names := func(pages []sourcekit.PageImage) string {
		var s []string
		for _, p := range pages {
			s = append(s, p.URL[strings.LastIndex(p.URL, "/")+1:])
		}
		return strings.Join(s, ",")
	}

	// in order: hashed pages are taken as listed
	a := newSite()
	pages, err := a.Pages(ctx, sourcekit.PageRef{URL: "/read/m/hashed"})
	if err != nil || names(pages) != "b468.avif,5a6e.avif" {
		t.Fatalf("hashed, site not scrambling: %v %s", err, names(pages))
	}

	// shuffled: pages named by place go back in order, sizes with them
	canary = `{"readChapter":{"pages":[{"image":"/static/pages/m/c/2.webp"},{"image":"/static/pages/m/c/0.webp"},{"image":"/static/pages/m/c/1.webp"}]}}`
	a = newSite()
	pages, err = a.Pages(ctx, sourcekit.PageRef{URL: "/read/m/named"})
	if err != nil || names(pages) != "0.webp,1.webp,2.webp,10.webp" {
		t.Fatalf("named: %v %s", err, names(pages))
	}
	for i, p := range pages {
		if p.Index != i {
			t.Fatalf("page %d has index %d", i, p.Index)
		}
	}
	if pages[2].Width != 800 || pages[2].Height != 1200 || pages[0].Width != 0 {
		t.Fatalf("sizes did not move with their pages: %+v", pages)
	}
	if canaryReads != 1 {
		t.Fatalf("pages named by place read the canary (%d reads)", canaryReads-1)
	}

	// shuffled: hashed pages can't be put back, so they are refused
	_, err = a.Pages(ctx, sourcekit.PageRef{URL: "/read/m/hashed"})
	if !errors.Is(err, sourcekit.ErrScrambled) {
		t.Fatalf("hashed, site scrambling: %v", err)
	}
	_, err = a.Pages(ctx, sourcekit.PageRef{URL: "/read/m/hashed"})
	if !errors.Is(err, sourcekit.ErrScrambled) || canaryReads != 2 {
		t.Fatalf("second read: %v, canary read %d times (one reading holds a while)", err, canaryReads)
	}

	// a canary gone from the site says nothing
	a = newSite()
	a.canary = [2]string{"m", "gone"}
	if pages, err = a.Pages(ctx, sourcekit.PageRef{URL: "/read/m/hashed"}); err != nil || len(pages) != 2 {
		t.Fatalf("canary gone: %v %s", err, names(pages))
	}
}

const (
	atCanaryInOrder  = `{"readChapter":{"pages":[{"image":"/static/pages/m/c/0.webp"},{"image":"/static/pages/m/c/1.webp"},{"image":"/static/pages/m/c/2.webp"}]}}`
	atCanaryShuffled = `{"readChapter":{"pages":[{"image":"/static/pages/m/c/2.webp"},{"image":"/static/pages/m/c/0.webp"},{"image":"/static/pages/m/c/1.webp"}]}}`
)

// newAtsumaruCanary is a site with chapters named by hash and a canary
// answered by the given handler.
func newAtsumaruCanary(t *testing.T, canary http.HandlerFunc) *atsumaru {
	t.Helper()
	mux := http.NewServeMux()
	mux.HandleFunc("/api/read/chapter", func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Query().Get("chapterId") == "canary" {
			canary(w, r)
			return
		}
		_, _ = w.Write([]byte(`{"readChapter":{"pages":[{"image":"/static/pages/m/h/b468.avif"},{"image":"/static/pages/m/h/5a6e.avif"}]}}`))
	})
	srv := httptest.NewServer(mux)
	t.Cleanup(srv.Close)
	return &atsumaru{c: sourcekit.NewClient(srv.Client()), site: srv.URL, cdn: "https://cdn.example", canary: [2]string{"m", "canary"}}
}

// TestAtsumaruScramblingStartsMidway: the site starts shuffling between two
// chapters. The canary that was in order for the first one says nothing
// about the second, whose list must not be taken as listed.
func TestAtsumaruScramblingStartsMidway(t *testing.T) {
	var shuffling atomic.Bool
	a := newAtsumaruCanary(t, func(w http.ResponseWriter, _ *http.Request) {
		if shuffling.Load() {
			_, _ = w.Write([]byte(atCanaryShuffled))
			return
		}
		_, _ = w.Write([]byte(atCanaryInOrder))
	})
	ctx := context.Background()
	if pages, err := a.Pages(ctx, sourcekit.PageRef{URL: "/read/m/one"}); err != nil || len(pages) != 2 {
		t.Fatalf("before: %v %+v", err, pages)
	}
	shuffling.Store(true)
	if pages, err := a.Pages(ctx, sourcekit.PageRef{URL: "/read/m/two"}); !errors.Is(err, sourcekit.ErrScrambled) {
		t.Fatalf("after: %v %+v", err, pages)
	}
	// it stops: believed again once the shuffled reading is old
	shuffling.Store(false)
	a.reading.asked = a.reading.asked.Add(-atsumaruCanaryTTL)
	if pages, err := a.Pages(ctx, sourcekit.PageRef{URL: "/read/m/two"}); err != nil || len(pages) != 2 {
		t.Fatalf("recovered: %v %+v", err, pages)
	}
}

// TestAtsumaruCanaryTurnedAway: a canary the site won't answer leaves the
// order unknown, so the chapter fails (to be tried again) instead of being
// taken as listed, and the error names the status for the core's throttling.
func TestAtsumaruCanaryTurnedAway(t *testing.T) {
	for _, tc := range []struct {
		name   string
		status int
		body   string
		want   string // in the error
	}{
		{"rate limited", http.StatusTooManyRequests, "slow down", "HTTP error 429"},
		{"blocked", http.StatusForbidden, "no", "HTTP error 403"},
		{"unavailable", http.StatusServiceUnavailable, "later", "HTTP error 503"},
		{"no pages", http.StatusOK, `{"readChapter":{"pages":[]}}`, "without pages"},
		{"not json", http.StatusOK, "<html></html>", "invalid character"},
		{"server error", http.StatusInternalServerError, "oops", "HTTP error 500"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var ok atomic.Bool
			a := newAtsumaruCanary(t, func(w http.ResponseWriter, _ *http.Request) {
				if ok.Load() {
					_, _ = w.Write([]byte(atCanaryInOrder))
					return
				}
				w.WriteHeader(tc.status)
				_, _ = w.Write([]byte(tc.body))
			})
			ctx := context.Background()
			pages, err := a.Pages(ctx, sourcekit.PageRef{URL: "/read/m/one"})
			if err == nil {
				t.Fatalf("took the list as listed: %+v", pages)
			}
			// neither may blocklist the release
			if errors.Is(err, sourcekit.ErrScrambled) || errors.Is(err, sourcekit.ErrNotFound) {
				t.Fatalf("unknown order reported as final: %v", err)
			}
			if !strings.Contains(err.Error(), tc.want) {
				t.Fatalf("error %q doesn't say %q", err, tc.want)
			}
			// the core must read it as throttling, so the release isn't
			// counted against and blocklisted
			var se *sourcekit.StatusError
			if !errors.As(err, &se) || (se.Code != http.StatusTooManyRequests && se.Code != http.StatusForbidden && se.Code != http.StatusServiceUnavailable) {
				t.Fatalf("error %q isn't a throttling status", err)
			}
			// the failure isn't remembered for the next chapter
			ok.Store(true)
			if pages, err = a.Pages(ctx, sourcekit.PageRef{URL: "/read/m/one"}); err != nil || len(pages) != 2 {
				t.Fatalf("retry: %v %+v", err, pages)
			}
		})
	}
}

// TestAtsumaruCanaryShared: chapters whose lists came before the canary was
// asked for share its one reading.
func TestAtsumaruCanaryShared(t *testing.T) {
	var reads atomic.Int32
	a := newAtsumaruCanary(t, func(w http.ResponseWriter, _ *http.Request) {
		reads.Add(1)
		_, _ = w.Write([]byte(atCanaryInOrder))
	})
	answered := time.Now()
	var wg sync.WaitGroup
	for range 5 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			if scrambled, err := a.scrambling(context.Background(), answered); err != nil || scrambled {
				t.Errorf("scrambling = %v, %v", scrambled, err)
			}
		}()
	}
	wg.Wait()
	if n := reads.Load(); n != 1 {
		t.Fatalf("canary read %d times", n)
	}
}
