package refresh

import (
	"context"
	"testing"
	"time"

	"github.com/uptrace/bun"

	"github.com/Asion001/mangarr/internal/db"
	"github.com/Asion001/mangarr/internal/dbtest"
	"github.com/Asion001/mangarr/internal/model"
)

func TestRepairPrologues(t *testing.T) {
	dbtest.ForEachDialect(t, func(t *testing.T, d *db.DB) {
		ctx := t.Context()
		now := time.Now().UTC()
		insert := func(v any) {
			t.Helper()
			if _, err := d.NewInsert().Model(v).Exec(ctx); err != nil {
				t.Fatal(err)
			}
		}
		user := &model.User{Username: "reader", CreatedAt: now}
		insert(user)
		folder := &model.RootFolder{Path: "/stories", CreatedAt: now}
		insert(folder)
		profile := &model.Profile{Name: "Default", CreatedAt: now, UpdatedAt: now}
		insert(profile)
		s := &model.Series{Title: "Stories", Path: "stories", RootFolderID: folder.ID, ProfileID: profile.ID, AddedAt: now, UpdatedAt: now}
		insert(s)
		link := &model.SeriesSource{SeriesID: s.ID, SourceID: "plain", MangaURL: "/series", NextCheckAt: now, CreatedAt: now}
		insert(link)
		other := &model.SeriesSource{SeriesID: s.ID, SourceID: "padded", MangaURL: "/other", NextCheckAt: now, CreatedAt: now}
		insert(other)
		listing := samplePrologueRun(16)
		chapters := map[string]*model.Chapter{}
		releases := map[string]*model.ChapterRelease{}
		chapter := func(key string, n float64, title string) *model.Chapter {
			ch := &model.Chapter{SeriesID: s.ID, NumberKey: key, NumberSort: n, Title: title, State: model.ChapterMissing, FirstSeenAt: now, UpdatedAt: now}
			insert(ch)
			chapters[key] = ch
			return ch
		}
		release := func(ch *model.Chapter, i int) *model.ChapterRelease {
			c := listing[i-1]
			r := &model.ChapterRelease{SeriesID: s.ID, SeriesSourceID: link.ID, ChapterID: &ch.ID, ChapterURL: c.URL, Name: c.Name, RawNumber: c.Number, CreatedAt: now}
			insert(r)
			releases[c.URL] = r
			return r
		}
		file := func(ch *model.Chapter, r *model.ChapterRelease) {
			f := &model.ChapterFile{SeriesID: s.ID, ChapterID: ch.ID, RelativePath: ch.NumberKey + ".cbz", ReleaseID: &r.ID, ImportedAt: now}
			insert(f)
			ch.FileID, ch.State = &f.ID, model.ChapterImported
			if _, err := d.NewUpdate().Model(ch).WherePK().Exec(ctx); err != nil {
				t.Fatal(err)
			}
		}
		shared := chapter("0.1", .1, "Part 1")
		first := release(shared, 1)
		tenth := release(shared, 10)
		file(shared, tenth)
		second := chapter("0.2", .2, "Part 2")
		file(second, release(second, 2))
		alias := chapter("0.02", .02, "Part 2")
		alternate := &model.ChapterRelease{SeriesID: s.ID, SeriesSourceID: other.ID, ChapterID: &alias.ID, ChapterURL: "/padded/2", Name: "Chapter 0.02: Part 2", RawNumber: .02, CreatedAt: now}
		insert(alternate)
		progress := &model.TitleReadState{UserID: user.ID, TitleID: -s.ID, NumberKey: "0.2", ChapterID: second.ID, Page: 8, SyncedAt: now}
		insert(progress)
		third := chapter("0.3", .3, "Part 3")
		release(third, 3)
		insert(&model.DownloadJob{SeriesID: s.ID, ChapterID: third.ID, Status: "queued", NotBefore: now, CreatedAt: now, UpdatedAt: now})
		fourth := chapter("0.4", .4, "Part 4")
		release(fourth, 4)
		occupied := chapter("0.04", .04, "Part 4")
		local := &model.ChapterRelease{SeriesID: s.ID, SeriesSourceID: other.ID, ChapterID: &occupied.ID, ChapterURL: "/padded/4", Name: "Chapter 0.04: Part 4", RawNumber: .04, CreatedAt: now}
		insert(local)
		file(occupied, local)
		fifth := chapter("0.5", .5, "Part 5")
		release(fifth, 5)
		read := chapter("0.05", .05, "Part 5")
		insert(&model.TitleReadState{UserID: user.ID, TitleID: -s.ID, NumberKey: "0.05", ChapterID: read.ID, Page: 3, SyncedAt: now})
		err := d.RunInTx(ctx, nil, func(ctx context.Context, tx bun.Tx) error {
			got, err := reconcilePrologues(ctx, tx, s, listing, chapters, releases)
			if err != nil {
				return err
			}
			if got[first.ChapterURL] != .01 || got[tenth.ChapterURL] != .1 || got[listing[1].URL] != .02 || got[listing[2].URL] != 0 || got[listing[3].URL] != 0 || got[listing[4].URL] != 0 {
				t.Fatalf("unexpected mapping %v", got)
			}
			return nil
		})
		if err != nil {
			t.Fatal(err)
		}
		if shared.Title != "Part 10" || chapters["0.02"] != second || chapters["0.2"] != nil {
			t.Fatal("lost file identity or wrong title")
		}
		load := func(v any) {
			t.Helper()
			if err := d.NewSelect().Model(v).WherePK().Scan(ctx); err != nil {
				t.Fatal(err)
			}
		}
		load(alternate)
		load(progress)
		load(second)
		load(occupied)
		load(read)
		if read.NumberKey != "0.05" || fifth.NumberKey != "0.5" {
			t.Fatal("moved an alternate with separate progress")
		}
		if alternate.ChapterID == nil || *alternate.ChapterID != second.ID || progress.NumberKey != "0.02" || progress.Page != 8 || progress.ChapterID != second.ID || second.NumberSort != .02 || occupied.FileID == nil {
			t.Fatal("release, progress or file changed on repair")
		}
		f := &model.ChapterFile{ID: *second.FileID}
		load(f)
		if f.RelativePath != "0.2.cbz" || f.ChapterID != second.ID {
			t.Fatal("renamed an existing file")
		}
		// An archive for the first release at the old 0.1 path would risk
		// being overwritten by prologue 10. Refuse that repair.
		if _, err := d.NewUpdate().Model((*model.ChapterFile)(nil)).Set("release_id = ?", first.ID).Where("id = ?", *shared.FileID).Exec(ctx); err != nil {
			t.Fatal(err)
		}
		if err := d.RunInTx(ctx, nil, func(ctx context.Context, tx bun.Tx) error {
			safe, err := canMovePrologue(ctx, tx, s, shared, tenth, "0.01", true)
			if safe {
				t.Fatal("moved a file for the first release at the tenth's path")
			}
			return err
		}); err != nil {
			t.Fatal(err)
		}
		// A truncated list with an edited subtitle must not recreate 0.2.
		listing[1].Name += "!"
		got, err := reconcilePrologues(ctx, bun.Tx{}, s, listing[1:2], chapters, releases)
		if err != nil || got[listing[1].URL] != .02 {
			t.Fatalf("partial refresh: %v, %v", got, err)
		}
	})
}
