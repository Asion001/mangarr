package refresh

import (
	"context"
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/uptrace/bun"

	"github.com/Asion001/mangarr/internal/db"
	"github.com/Asion001/mangarr/internal/dbtest"
	"github.com/Asion001/mangarr/internal/model"
	"github.com/Asion001/mangarr/internal/modules/source"
)

// prologueLibrary is a library from before prologues were told apart: a run
// of sixteen from one source, stored under its decimal numbers.
type prologueLibrary struct {
	t       *testing.T
	d       *db.DB
	user    *model.User
	s       *model.Series
	link    *model.SeriesSource
	listing []source.Chapter
	now     time.Time
}

func newPrologueLibrary(t *testing.T, d *db.DB) *prologueLibrary {
	l := &prologueLibrary{t: t, d: d, now: time.Now().UTC(), listing: samplePrologueRun(16)}
	l.user = &model.User{Username: "reader", CreatedAt: l.now}
	l.insert(l.user)
	folder := &model.RootFolder{Path: "/stories", CreatedAt: l.now}
	l.insert(folder)
	profile := &model.Profile{Name: "Default", CreatedAt: l.now, UpdatedAt: l.now}
	l.insert(profile)
	l.s = &model.Series{Title: "Stories", Path: "stories", RootFolderID: folder.ID, ProfileID: profile.ID, AddedAt: l.now, UpdatedAt: l.now}
	l.insert(l.s)
	l.link = l.source("plain")
	for _, c := range l.listing {
		l.release(l.link, c)
	}
	return l
}

func (l *prologueLibrary) insert(v any) {
	l.t.Helper()
	if _, err := l.d.NewInsert().Model(v).Exec(l.t.Context()); err != nil {
		l.t.Fatal(err)
	}
}

func (l *prologueLibrary) exec(q string, args ...any) {
	l.t.Helper()
	if _, err := l.d.NewRaw(q, args...).Exec(l.t.Context()); err != nil {
		l.t.Fatal(err)
	}
}

func (l *prologueLibrary) source(id string) *model.SeriesSource {
	ss := &model.SeriesSource{SeriesID: l.s.ID, SourceID: id, MangaURL: "/" + id, NextCheckAt: l.now, CreatedAt: l.now}
	l.insert(ss)
	return ss
}

// release stores a release under its reported number, as before.
func (l *prologueLibrary) release(ss *model.SeriesSource, c source.Chapter) {
	key := fmt.Sprint(c.Number)
	ch := l.chapters()[key]
	if ch == nil {
		ch = &model.Chapter{SeriesID: l.s.ID, NumberKey: key, NumberSort: c.Number, Title: ChapterTitle(c.Name), Monitored: true, State: model.ChapterMissing, FirstSeenAt: l.now, UpdatedAt: l.now}
		l.insert(ch)
	}
	l.insert(&model.ChapterRelease{SeriesID: l.s.ID, SeriesSourceID: ss.ID, ChapterID: &ch.ID, ChapterURL: c.URL, Name: c.Name, RawNumber: c.Number, CreatedAt: l.now})
}

// padded links a second source counting 0.01 ... 0.09.
func (l *prologueLibrary) padded() {
	ss := l.source("padded")
	for i := 1; i <= 9; i++ {
		l.release(ss, source.Chapter{URL: fmt.Sprintf("/padded/%d", i), Name: fmt.Sprintf("Chapter 0.%02d: Other title %d", i, i), Number: float64(i) / 100})
	}
}

// file gives the chapter at key a file downloaded from the release at url.
func (l *prologueLibrary) file(key, url string) int64 {
	ch := l.chapters()[key]
	f := &model.ChapterFile{SeriesID: l.s.ID, ChapterID: ch.ID, RelativePath: key + ".cbz", ImportedAt: l.now}
	for _, rel := range l.releases() {
		if rel.ChapterURL == url {
			f.ReleaseID = &rel.ID
		}
	}
	l.insert(f)
	l.exec("UPDATE chapters SET file_id = ?, state = ? WHERE id = ?", f.ID, model.ChapterImported, ch.ID)
	return ch.ID
}

func (l *prologueLibrary) read(key string, page int) {
	l.insert(&model.TitleReadState{UserID: l.user.ID, TitleID: -l.s.ID, NumberKey: key, ChapterID: l.chapters()[key].ID, Page: page, SyncedAt: l.now})
}

func (l *prologueLibrary) chapters() map[string]*model.Chapter {
	l.t.Helper()
	var chs []*model.Chapter
	if err := l.d.NewSelect().Model(&chs).Where("series_id = ?", l.s.ID).Scan(l.t.Context()); err != nil {
		l.t.Fatal(err)
	}
	out := map[string]*model.Chapter{}
	for _, ch := range chs {
		out[ch.NumberKey] = ch
	}
	return out
}

func (l *prologueLibrary) releases() []model.ChapterRelease {
	l.t.Helper()
	var rels []model.ChapterRelease
	if err := l.d.NewSelect().Model(&rels).Where("series_id = ?", l.s.ID).Order("id").Scan(l.t.Context()); err != nil {
		l.t.Fatal(err)
	}
	return rels
}

// progress is "number:page" of every state, in number order.
func (l *prologueLibrary) progress() string {
	l.t.Helper()
	var states []model.TitleReadState
	if err := l.d.NewSelect().Model(&states).Order("number_key").Scan(l.t.Context()); err != nil {
		l.t.Fatal(err)
	}
	var out []string
	for _, st := range states {
		out = append(out, fmt.Sprintf("%s:%d", st.NumberKey, st.Page))
	}
	return strings.Join(out, " ")
}

func (l *prologueLibrary) reconcile(chs []source.Chapter) map[string]float64 {
	l.t.Helper()
	var got map[string]float64
	err := l.d.RunInTx(l.t.Context(), nil, func(ctx context.Context, tx bun.Tx) (err error) {
		byURL := map[string]*model.ChapterRelease{}
		rels := []model.ChapterRelease{}
		if err := tx.NewSelect().Model(&rels).Where("series_source_id = ?", l.link.ID).Scan(ctx); err != nil {
			return err
		}
		for i := range rels {
			byURL[rels[i].ChapterURL] = &rels[i]
		}
		chapters := map[string]*model.Chapter{}
		var stored []model.Chapter
		if err := tx.NewSelect().Model(&stored).Where("series_id = ?", l.s.ID).Scan(ctx); err != nil {
			return err
		}
		for i := range stored {
			chapters[stored[i].NumberKey] = &stored[i]
		}
		got, err = reconcilePrologues(ctx, tx, l.s, chs, chapters, byURL)
		return err
	})
	if err != nil {
		l.t.Fatal(err)
	}
	return got
}

// wantMoved checks that the sixteen prologues are one chapter each, in
// order, with every plain release at its own place.
func (l *prologueLibrary) wantMoved() {
	l.t.Helper()
	if got := l.reconcile(l.listing); len(got) != 16 {
		l.t.Fatalf("the run wasn't moved, got %v", got)
	}
	chs := l.chapters()
	l.reconcile(l.listing) // changes nothing more
	for key, ch := range l.chapters() {
		if chs[key] == nil || chs[key].ID != ch.ID {
			l.t.Errorf("chapter %s changed on the next refresh", key)
		}
	}
	if len(chs) != 16 {
		l.t.Fatalf("got %d chapters, want 16", len(chs))
	}
	for _, rel := range l.releases() {
		var n int
		if _, err := fmt.Sscanf(rel.ChapterURL[strings.LastIndexAny(rel.ChapterURL, "./")+1:], "%d", &n); err != nil {
			l.t.Fatal(err)
		}
		ch := chs[fmt.Sprint(float64(n)/100)]
		if ch == nil || ch.NumberSort != float64(n)/100 || rel.ChapterID == nil || *rel.ChapterID != ch.ID {
			l.t.Errorf("release %s isn't at prologue %d", rel.ChapterURL, n)
		}
	}
}

func (l *prologueLibrary) wantUntouched(before map[string]*model.Chapter) {
	l.t.Helper()
	if got := l.reconcile(l.listing); len(got) != 0 {
		l.t.Errorf("a run that can't move must keep all its numbers, got %v", got)
	}
	after := l.chapters()
	if len(after) != len(before) {
		l.t.Fatalf("got %d chapters, had %d", len(after), len(before))
	}
	for key, ch := range before {
		if after[key] == nil || after[key].ID != ch.ID {
			l.t.Errorf("chapter %s moved", key)
		}
	}
}

func TestRepairPrologues(t *testing.T) {
	const first, tenth, second = "/chapter/0.1", "/chapter/0.10", "/chapter/0.2"
	for name, run := range map[string]func(*prologueLibrary){
		"nothing downloaded": func(l *prologueLibrary) {
			l.read("0.1", 4)
			id := l.chapters()["0.1"].ID
			l.wantMoved()
			chs := l.chapters()
			if chs["0.01"].ID != id || chs["0.01"].Title != "Part 1" || chs["0.1"].Title != "Part 10" || !chs["0.1"].Monitored {
				l.t.Errorf("first %+v, tenth %+v", chs["0.01"], chs["0.1"])
			}
			if got := l.progress(); got != "0.01:4" {
				l.t.Errorf("progress %q", got)
			}
		},
		"the shared file is the first one's": func(l *prologueLibrary) {
			id := l.file("0.1", first)
			l.read("0.1", 4)
			l.wantMoved()
			chs := l.chapters()
			if chs["0.01"].ID != id || chs["0.01"].FileID == nil || chs["0.1"].FileID != nil {
				l.t.Error("the file must go with the first prologue")
			}
			if got := l.progress(); got != "0.01:4" {
				l.t.Errorf("progress %q", got)
			}
		},
		"the shared file is the tenth one's": func(l *prologueLibrary) {
			id := l.file("0.1", tenth)
			l.read("0.1", 4)
			l.wantMoved()
			chs := l.chapters()
			if chs["0.1"].ID != id || chs["0.1"].FileID == nil || chs["0.1"].Title != "Part 10" || chs["0.01"].FileID != nil || chs["0.01"].Title != "Part 1" {
				l.t.Error("the file must stay with the tenth prologue")
			}
			if got := l.progress(); got != "0.1:4" {
				l.t.Errorf("progress %q", got)
			}
		},
		"a second source made the padded chapters": func(l *prologueLibrary) {
			l.padded()
			id := l.file("0.2", second)
			padded := l.file("0.03", "/padded/3")
			l.read("0.2", 8)
			l.read("0.02", 3)
			l.read("0.04", 5)
			now := l.now
			dropped := l.chapters()["0.02"].ID
			l.insert(&model.ReadEvent{UserID: l.user.ID, SeriesID: l.s.ID, ChapterID: dropped, At: now})
			l.wantMoved()
			chs := l.chapters()
			if chs["0.02"].ID != id || chs["0.03"].ID != padded || chs["0.03"].FileID == nil {
				l.t.Error("chapters with a file must keep their identity")
			}
			if got := l.progress(); got != "0.02:8 0.04:5" {
				l.t.Errorf("progress %q", got)
			}
			if n, err := l.d.NewSelect().Model((*model.ReadEvent)(nil)).Where("chapter_id = ?", id).Count(l.t.Context()); err != nil || n != 1 {
				l.t.Errorf("reading history was lost: %d, %v", n, err)
			}
		},
		"two sources count alike": func(l *prologueLibrary) {
			other := l.source("other")
			for _, c := range l.listing {
				c.URL = "/other" + c.URL
				l.release(other, c)
			}
			l.file("0.1", "/other"+first)
			l.wantMoved()
			if l.chapters()["0.01"].FileID == nil {
				l.t.Error("the file must go with the first prologue")
			}
		},
		"unknown owner of the shared file": func(l *prologueLibrary) {
			l.file("0.1", "/gone")
			l.wantUntouched(l.chapters())
		},
		"a download is running": func(l *prologueLibrary) {
			id := l.chapters()["0.3"].ID
			l.insert(&model.DownloadJob{SeriesID: l.s.ID, ChapterID: id, Status: model.JobQueued, NotBefore: l.now, CreatedAt: l.now, UpdatedAt: l.now})
			l.wantUntouched(l.chapters())
			l.exec("UPDATE download_jobs SET status = ?", model.JobCompleted)
			l.wantMoved()
		},
		"two files for one prologue": func(l *prologueLibrary) {
			l.padded()
			l.file("0.2", second)
			l.file("0.02", "/padded/2")
			l.wantUntouched(l.chapters())
		},
		"another source means a real decimal": func(l *prologueLibrary) {
			l.release(l.source("decimals"), source.Chapter{URL: "/decimals/2", Name: "Extra 0.2", Number: .2})
			l.wantUntouched(l.chapters())
		},
		"another edition has progress at the old number": func(l *prologueLibrary) {
			work := &model.Work{Title: "Stories", CreatedAt: l.now, UpdatedAt: l.now}
			l.insert(work)
			l.s.WorkID = work.ID
			l.exec("UPDATE series SET work_id = ? WHERE id = ?", work.ID, l.s.ID)
			edition := &model.Series{Title: "Stories", Path: "stories 2", WorkID: work.ID, RootFolderID: l.s.RootFolderID, ProfileID: l.s.ProfileID, AddedAt: l.now, UpdatedAt: l.now}
			l.insert(edition)
			ch := &model.Chapter{SeriesID: edition.ID, NumberKey: "0.2", NumberSort: .2, State: model.ChapterMissing, FirstSeenAt: l.now, UpdatedAt: l.now}
			l.insert(ch)
			st := &model.TitleReadState{UserID: l.user.ID, TitleID: work.ID, NumberKey: "0.2", ChapterID: ch.ID, Page: 2, SyncedAt: l.now}
			l.insert(st)
			l.wantUntouched(l.chapters())
			l.exec("DELETE FROM title_read_states")
			l.wantMoved()
		},
	} {
		t.Run(name, func(t *testing.T) {
			dbtest.ForEachDialect(t, func(t *testing.T, d *db.DB) {
				l := newPrologueLibrary(t, d)
				run(l)
			})
		})
	}
}

// A shortened list with a changed title must not bring 0.2 back.
func TestRepairedPrologueInShortList(t *testing.T) {
	l := newPrologueLibrary(t, dbtest.SQLite(t))
	l.reconcile(l.listing)
	l.listing[1].Name += "!"
	if got := l.reconcile(l.listing[1:2]); len(got) != 1 || got[l.listing[1].URL] != .02 {
		t.Fatalf("got %v", got)
	}
}
