package app_test

import (
	"testing"
	"time"

	"github.com/Asion001/mangarr/internal/dbtest"
	"github.com/Asion001/mangarr/internal/model"
	"github.com/Asion001/mangarr/internal/modules/source"
	"github.com/Asion001/mangarr/internal/series"
	"github.com/Asion001/mangarr/internal/testutil/fakesource"
)

// TestGoneTitleStopsOfferingReleases: a site takes a title down; its old
// releases stop being offered for download, and come back when the site
// lists the title again.
func TestGoneTitleStopsOfferingReleases(t *testing.T) {
	sc := fakesource.NewScenario("gone-title")
	sc.Sources = []source.SourceInfo{{ID: "A", Name: "Source A", Lang: "en"}}
	mg := &fakesource.Manga{SourceID: "A", URL: "/A/gone", Title: "Gone Title", Status: source.StatusOngoing,
		Chapters: []fakesource.Chapter{{URL: "/c1", Name: "Chapter 1", Number: 1, Uploaded: time.Now()},
			{URL: "/c2", Name: "Chapter 2", Number: 2, Uploaded: time.Now()}}}
	sc.AddManga(mg)
	e := newTestApp(t, dbtest.DSNs(t)["sqlite"])
	mod := e.addFakeModule(t, "gone-title")
	ser, err := e.App.Series.Add(e.Ctx, series.AddRequest{Title: "Gone Title", RootFolderID: e.RFID, Monitor: model.MonitorNone, NoRefresh: true,
		Sources: []series.SourceLink{{ModuleID: mod, SourceID: "A", URL: "/A/gone", SourceName: "Source A", Lang: "en"}}})
	if err != nil {
		t.Fatal(err)
	}
	offered := func() int64 {
		n, err := e.App.DB.NewSelect().Model((*model.ChapterRelease)(nil)).
			Where("series_id = ? AND removed = ?", ser.ID, false).Count(e.Ctx)
		if err != nil {
			t.Fatal(err)
		}
		return n
	}
	if _, err := e.App.Refresher.SyncSeries(e.Ctx, ser.ID, false); err != nil {
		t.Fatal(err)
	}
	if n := offered(); n != 2 {
		t.Fatalf("after the first sync %d releases are offered, want 2", n)
	}

	sc.Update(func() { delete(sc.Mangas, "A|/A/gone") })
	_, _ = e.App.Refresher.SyncSeries(e.Ctx, ser.ID, false)
	if n := offered(); n != 0 {
		t.Fatalf("the title is gone from the site but %d releases are still offered", n)
	}

	sc.AddManga(mg)
	if _, err := e.App.Refresher.SyncSeries(e.Ctx, ser.ID, false); err != nil {
		t.Fatal(err)
	}
	if n := offered(); n != 2 {
		t.Fatalf("the title is back but %d releases are offered, want 2", n)
	}
}
