package app_test

import (
	"fmt"
	"maps"
	"testing"

	"github.com/Asion001/mangarr/internal/dbtest"
	"github.com/Asion001/mangarr/internal/model"
	"github.com/Asion001/mangarr/internal/modules"
	"github.com/Asion001/mangarr/internal/modules/source"
	"github.com/Asion001/mangarr/internal/series"
	"github.com/Asion001/mangarr/internal/testutil/fakesource"
)

// TestHealthFailingSourceLinksSeries: the failing-source warning lists the
// affected series with links (titles can contain commas).
func TestHealthFailingSourceLinksSeries(t *testing.T) {
	sc := fakesource.NewScenario("health")
	sc.Sources = []source.SourceInfo{{ID: "A", Name: "MangaLib", Lang: "ru"}}
	e := newTestApp(t, dbtest.DSNs(t)["sqlite"])
	e.anyLanguage(t)
	mod := e.addFakeModule(t, "health")
	var ids []int64
	for _, title := range []string{"Please Put Them On, Takamine-san", "The Virgin Witch"} {
		ser, err := e.App.Series.Add(e.Ctx, series.AddRequest{Title: title, RootFolderID: e.RFID, Monitor: model.MonitorNone,
			Sources: []series.SourceLink{{ModuleID: mod, SourceID: "A", URL: "/" + title, SourceName: "MangaLib (RU)", Lang: "ru"}}})
		if err != nil {
			t.Fatal(err)
		}
		ids = append(ids, ser.ID)
	}
	e.waitIdle(t) // the refreshes queued by adding them fail and count too
	_, _ = e.App.DB.NewUpdate().Model((*model.SeriesSource)(nil)).Set("consecutive_failures = 4").Set("fail_kind = ''").Set("last_error = 'HTTP 403'").Where("1 = 1").Exec(e.Ctx)
	var found bool
	for _, c := range e.App.Health.Run(e.Ctx) {
		if c.Source != "Sources" {
			continue
		}
		found = true
		if c.Message != "MangaLib (RU) keeps failing for 2 series" || len(c.Items) != 2 {
			t.Fatalf("check %+v", c)
		}
		links := map[string]bool{c.Items[0].Link: true, c.Items[1].Link: true}
		for _, id := range ids {
			if !links[fmt.Sprintf("/series/%d", id)] {
				t.Fatalf("items %+v", c.Items)
			}
		}
		if c.Items[0].Detail != "4 failed checks in a row: HTTP 403" {
			t.Fatalf("detail %q", c.Items[0].Detail)
		}
		if txt := c.Text(); txt == c.Message {
			t.Fatalf("notification text lacks the titles: %q", txt)
		}
	}
	if !found {
		t.Fatal("no failing-source warning")
	}
}

// TestHealthRootFolderWithoutLanguage: a folder start-up could not give a
// language is listed until one is set.

// TestHealthFailingSourceSkipsUnmonitored: an unmonitored series is never
// checked again, so its stale failure stays off the warning.
func TestHealthFailingSourceSkipsUnmonitored(t *testing.T) {
	sc := fakesource.NewScenario("health-unmonitored")
	sc.Sources = []source.SourceInfo{{ID: "A", Name: "MangaDex", Lang: "en"}}
	e := newTestApp(t, dbtest.DSNs(t)["sqlite"])
	e.anyLanguage(t)
	mod := e.addFakeModule(t, "health-unmonitored")
	var ids []int64
	for _, title := range []string{"Watched", "Shelved"} {
		ser, err := e.App.Series.Add(e.Ctx, series.AddRequest{Title: title, RootFolderID: e.RFID, Monitor: model.MonitorNone,
			Sources: []series.SourceLink{{ModuleID: mod, SourceID: "A", URL: "/" + title, SourceName: "MangaDex", Lang: "en"}}})
		if err != nil {
			t.Fatal(err)
		}
		ids = append(ids, ser.ID)
	}
	e.waitIdle(t)
	_, _ = e.App.DB.NewUpdate().Model((*model.SeriesSource)(nil)).Set("consecutive_failures = 12").Set("fail_kind = ''").Set("last_error = 'HTTP 503'").Where("1 = 1").Exec(e.Ctx)
	_, _ = e.App.DB.NewUpdate().Model((*model.Series)(nil)).Set("monitored = ?", true).Where("id = ?", ids[0]).Exec(e.Ctx)
	_, _ = e.App.DB.NewUpdate().Model((*model.Series)(nil)).Set("monitored = ?", false).Where("id = ?", ids[1]).Exec(e.Ctx)
	for _, c := range e.App.Health.Run(e.Ctx) {
		if c.Source != "Sources" {
			continue
		}
		if c.Message != "MangaDex keeps failing for 1 series" || len(c.Items) != 1 || c.Items[0].Label != "Watched" {
			t.Fatalf("want only the monitored series listed, got %q %+v", c.Message, c.Items)
		}
		return
	}
	t.Fatal("no failing-source warning for the monitored series")
}

// TestHealthHiddenTitles: a title that needs an account, one the site
// removed and an ended sign-in are told apart, and only the site's own
// failures count as failing.
func TestHealthHiddenTitles(t *testing.T) {
	sc := fakesource.NewScenario("hidden")
	sc.Sources = []source.SourceInfo{{ID: "A", Name: "MangaLib", Lang: "ru"}}
	sc.SignInToken = "good-token"
	for _, title := range []string{"Hidden", "Open"} {
		sc.AddManga(&fakesource.Manga{SourceID: "A", URL: "/" + title, Title: title, NeedsAccount: title == "Hidden",
			Chapters: []fakesource.Chapter{{URL: "/" + title + "/1", Name: "Chapter 1", Number: 1, Pages: 1}}})
	}
	e := newTestApp(t, dbtest.DSNs(t)["sqlite"])
	e.anyLanguage(t)
	mod := e.addFakeModule(t, "hidden")
	links := map[string]int64{}
	for _, title := range []string{"Hidden", "Open", "Removed"} {
		ser, err := e.App.Series.Add(e.Ctx, series.AddRequest{Title: title, RootFolderID: e.RFID, Monitor: model.MonitorNone,
			Sources: []series.SourceLink{{ModuleID: mod, SourceID: "A", URL: "/" + title, SourceName: "MangaLib (RU)", Lang: "ru"}}})
		if err != nil {
			t.Fatal(err)
		}
		links[title] = ser.ID
	}
	e.waitIdle(t)
	_, _ = e.App.DB.NewUpdate().Model((*model.Series)(nil)).Set("monitored = ?", true).Where("1 = 1").Exec(e.Ctx)
	link := func(title string) model.SeriesSource {
		var ss model.SeriesSource
		if err := e.App.DB.NewSelect().Model(&ss).Where("series_id = ?", links[title]).Scan(e.Ctx); err != nil {
			t.Fatal(err)
		}
		return ss
	}
	sync := func(title string) model.SeriesSource {
		_, _ = e.App.DB.NewUpdate().Model((*model.SeriesSource)(nil)).Set("backoff_until = NULL").Where("series_id = ?", links[title]).Exec(e.Ctx)
		_, _ = e.App.Refresher.SyncSeries(e.Ctx, links[title], false)
		return link(title)
	}
	for range 3 {
		sync("Removed")
		sync("Hidden")
	}
	if ss := link("Hidden"); ss.FailKind != model.FailNeedsAccount || ss.ConsecutiveFailures != 0 || ss.BackoffUntil != nil {
		t.Fatalf("a hidden title counts as failing: %+v", ss)
	}
	if ss := link("Removed"); ss.FailKind != model.FailGone || ss.ConsecutiveFailures < 3 {
		t.Fatalf("a removed title: %+v", ss)
	}
	checks := func() map[string]string {
		out := map[string]string{}
		for _, c := range e.App.Health.Run(e.Ctx) {
			if c.Source == "Sources" {
				out[c.Message] = fmt.Sprint(c.Type, " ", c.Action, " ", len(c.Items))
			}
		}
		return out
	}
	want := func(when string, w map[string]string) {
		t.Helper()
		if got := checks(); !maps.Equal(got, w) {
			t.Fatalf("%s:\n got %v\nwant %v", when, got, w)
		}
	}
	gone := "MangaLib no longer has 1 series"
	want("as a guest", map[string]string{gone: "warning Show MangaLib reliability 1",
		"MangaLib hides 1 series from guests. Sign in to open it.": "warning Sign in to MangaLib 1"})

	in, _, err := modules.GetAs[source.SignIns](e.App.Modules, mod)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := in.SignIn(e.Ctx, "A", "good-token"); err != nil {
		t.Fatal(err)
	}
	if ss := sync("Hidden"); ss.FailKind != "" || ss.LastError != "" || ss.LastSuccessAt == nil {
		t.Fatalf("signed in, the title is still marked: %+v", ss)
	}
	want("signed in", map[string]string{gone: "warning Show MangaLib reliability 1"})

	sc.Update(func() { sc.SignInEnded = true })
	if ss := sync("Hidden"); ss.FailKind != model.FailNeedsAccount || ss.ConsecutiveFailures != 0 {
		t.Fatalf("an ended sign-in counts as the title failing: %+v", ss)
	}
	offered := int64(0)
	offered, _ = e.App.DB.NewSelect().Model((*model.ChapterRelease)(nil)).Where("series_source_id = ? AND removed = ?", link("Hidden").ID, false).Count(e.Ctx)
	if offered != 0 {
		t.Fatalf("%d releases of a hidden title are still offered", offered)
	}
	want("ended", map[string]string{gone: "warning Show MangaLib reliability 1",
		"MangaLib sign-in expired. 1 series waits for it.": "error Sign in again 1"})
}
