package refresh

import (
	"context"
	"strings"
	"time"

	"github.com/uptrace/bun"

	"github.com/Asion001/mangarr/internal/chapternum"
	"github.com/Asion001/mangarr/internal/model"
	"github.com/Asion001/mangarr/internal/modules/source"
	"github.com/Asion001/mangarr/internal/readstate"
)

// prologueMove is one chapter stored under its old decimal key (0.2) that
// belongs at its place in the run (0.02).
type prologueMove struct {
	ordinal int
	old     *model.Chapter
	// target is the chapter another source already made at the new number.
	target *model.Chapter
	// tenfold holds the releases of prologue 10, 20, ... that were stored in
	// the same chapter, since 0.1 and 0.10 are one number.
	tenfold []int64
	own     []int64
	// keepsTenfold: the chapter's file is the tenfold one's, so the chapter
	// stays where it is and this prologue gets a chapter of its own.
	keepsTenfold bool
}

// headingDigits returns the literal digits after "0." in a prologue heading.
func headingDigits(name string) string {
	if m := prologueHeading.FindStringSubmatch(strings.TrimSpace(name)); m != nil {
		return m[1]
	}
	return ""
}

// reconcilePrologues returns the numbers of a source's prologues by URL and
// moves chapters stored under the old decimal keys there, in the transaction
// of the release upserts. The whole run moves or none of it does: a run
// moved in part would be read in the wrong order. Files stay where they are.
func reconcilePrologues(ctx context.Context, tx bun.Tx, s *model.Series, chs []source.Chapter, chapters map[string]*model.Chapter, releases map[string]*model.ChapterRelease) (map[string]float64, error) {
	numbers := prologueNumbers(chs)
	if numbers == nil {
		return establishedPrologues(chs, chapters, releases), nil
	}
	moves, ok, err := planPrologues(ctx, tx, s, chapters)
	if err != nil {
		return nil, err
	}
	if !ok {
		return establishedPrologues(chs, chapters, releases), nil
	}
	listed := make(map[int]source.Chapter, len(numbers))
	for _, c := range chs {
		if n, ok := numbers[c.URL]; ok {
			listed[int(n*100+0.5)] = c
		}
	}
	for _, m := range moves {
		if err := m.apply(ctx, tx, s, chapters, listed); err != nil {
			return nil, err
		}
	}
	return numbers, nil
}

// establishedPrologues keeps releases at the place they were given before,
// when a source lists only part of the run.
func establishedPrologues(chs []source.Chapter, chapters map[string]*model.Chapter, releases map[string]*model.ChapterRelease) map[string]float64 {
	numbers := map[string]float64{}
	for _, c := range chs {
		rel, digits := releases[c.URL], headingDigits(c.Name)
		if rel == nil || rel.ChapterID == nil || len(digits) != 1 {
			continue
		}
		if ch := chapters["0.0"+digits]; ch != nil && ch.ID == *rel.ChapterID {
			numbers[c.URL] = ch.NumberSort
		}
	}
	return numbers
}

// planPrologues finds the chapters to move to their place in the run.
// ok is false when any of them can't be moved safely (now).
func planPrologues(ctx context.Context, tx bun.Tx, s *model.Series, chapters map[string]*model.Chapter) (moves []*prologueMove, ok bool, err error) {
	for i := 1; i <= 9; i++ {
		digit := string(rune('0' + i))
		old := chapters["0."+digit]
		if old == nil {
			continue
		}
		var rels []model.ChapterRelease
		if err := tx.NewSelect().Model(&rels).Where("chapter_id = ?", old.ID).Order("id").Scan(ctx); err != nil {
			return nil, false, err
		}
		m := &prologueMove{ordinal: i, old: old, target: chapters["0.0"+digit]}
		foreign := false
		names := map[int64]string{}
		for _, rel := range rels {
			names[rel.ID] = headingDigits(rel.Name)
			switch {
			case names[rel.ID] == digit:
				m.own = append(m.own, rel.ID)
			case names[rel.ID] == digit+"0":
				m.tenfold = append(m.tenfold, rel.ID)
			case !rel.Removed:
				foreign = true // a source that numbers it another way
			}
		}
		if len(m.own) == 0 {
			continue // already only the tenfold one's, or no prologue
		}
		if foreign {
			return nil, false, nil
		}
		if old.FileID != nil && len(m.tenfold) > 0 {
			var file model.ChapterFile
			if err := tx.NewSelect().Model(&file).Column("release_id").Where("id = ?", *old.FileID).Scan(ctx); err != nil {
				return nil, false, err
			}
			if file.ReleaseID == nil {
				return nil, false, nil // no telling whose file it is
			}
			switch names[*file.ReleaseID] {
			case digit:
			case digit + "0":
				m.keepsTenfold = true
			default:
				return nil, false, nil
			}
		}
		if !m.keepsTenfold && m.target != nil && old.FileID != nil && m.target.FileID != nil {
			return nil, false, nil // two files for one prologue
		}
		moves = append(moves, m)
	}
	if len(moves) == 0 {
		return nil, true, nil
	}
	var ids []int64
	var keys []string
	for _, m := range moves {
		ids = append(ids, m.old.ID)
		if m.target != nil {
			ids = append(ids, m.target.ID)
		}
		if !m.keepsTenfold {
			keys = append(keys, m.old.NumberKey)
		}
	}
	busy, err := tx.NewSelect().Table("download_jobs").Where("chapter_id IN (?)", bun.List(ids)).
		Where("status NOT IN (?, ?)", model.JobCompleted, model.JobFailed).Exists(ctx)
	if err != nil || busy {
		return nil, false, err
	}
	if len(keys) == 0 || s.WorkID == 0 {
		return moves, true, nil
	}
	// progress is shared with the title's other editions by number: it can't
	// move while one of them still has the old number
	shared, err := tx.NewSelect().TableExpr("title_read_states AS t").
		Join("JOIN series AS s ON s.work_id = t.title_id AND s.id <> ?", s.ID).
		Join("JOIN chapters AS c ON c.series_id = s.id AND c.number_key = t.number_key").
		Where("t.title_id = ? AND t.number_key IN (?)", readstate.TitleID(s), bun.List(keys)).Exists(ctx)
	return moves, err == nil && !shared, err
}

func (m *prologueMove) apply(ctx context.Context, tx bun.Tx, s *model.Series, chapters map[string]*model.Chapter, listed map[int]source.Chapter) error {
	now := time.Now().UTC()
	n := float64(m.ordinal) / 100
	oldKey, key, oldNumber := m.old.NumberKey, chapternum.Key(n), m.old.NumberSort
	// title and date of a chapter that held two prologues are either one's
	describe := func(ch *model.Chapter, ordinal int) {
		if c, ok := listed[ordinal]; ok {
			ch.Title, ch.ReleaseDate = ChapterTitle(c.Name), c.UploadDate
		}
	}
	split := func(number string, sort float64, ordinal int) (*model.Chapter, error) {
		ch := &model.Chapter{SeriesID: s.ID, NumberKey: number, NumberSort: sort, Monitored: m.old.Monitored,
			State: model.ChapterMissing, FirstSeenAt: m.old.FirstSeenAt, UpdatedAt: now}
		describe(ch, ordinal)
		_, err := tx.NewInsert().Model(ch).Exec(ctx)
		return ch, err
	}
	setReleases := func(ids []int64, chapterID int64) error {
		_, err := tx.NewUpdate().Model((*model.ChapterRelease)(nil)).Set("chapter_id = ?", chapterID).Where("id IN (?)", bun.List(ids)).Exec(ctx)
		return err
	}
	save := func(ch *model.Chapter) error {
		ch.UpdatedAt = now
		_, err := tx.NewUpdate().Model(ch).Column("number_key", "number_sort", "title", "volume", "release_date", "monitored", "updated_at").WherePK().Exec(ctx)
		return err
	}

	if m.keepsTenfold {
		describe(m.old, m.ordinal*10)
		if err := save(m.old); err != nil {
			return err
		}
		ch := m.target
		if ch == nil {
			var err error
			if ch, err = split(key, n, m.ordinal); err != nil {
				return err
			}
			chapters[key] = ch
		}
		return setReleases(m.own, ch.ID)
	}

	keep := m.old
	if m.target != nil {
		drop := m.target
		if keep.FileID == nil && drop.FileID != nil {
			keep, drop = drop, keep
		}
		if err := foldChapter(ctx, tx, keep, drop); err != nil {
			return err
		}
		if keep.Volume == "" {
			keep.Volume = drop.Volume
		}
		if keep.Title == "" {
			keep.Title = drop.Title
		}
		keep.Monitored = keep.Monitored || drop.Monitored
	}
	if len(m.tenfold) > 0 {
		describe(keep, m.ordinal)
	}
	keep.NumberKey, keep.NumberSort = key, n
	if err := save(keep); err != nil {
		return err
	}
	delete(chapters, oldKey)
	chapters[key] = keep
	if len(m.tenfold) > 0 {
		ch, err := split(oldKey, oldNumber, m.ordinal*10)
		if err != nil {
			return err
		}
		chapters[oldKey] = ch
		if err := setReleases(m.tenfold, ch.ID); err != nil {
			return err
		}
	}
	return movePrologueProgress(ctx, tx, s, oldKey, key, oldNumber, n)
}

// foldChapter moves everything that refers to drop, a chapter without a
// file, to keep and deletes it.
func foldChapter(ctx context.Context, tx bun.Tx, keep, drop *model.Chapter) error {
	if _, err := tx.NewRaw(`DELETE FROM import_files WHERE chapter_id = ? AND import_id IN (SELECT import_id FROM import_files WHERE chapter_id = ?)`,
		drop.ID, keep.ID).Exec(ctx); err != nil {
		return err
	}
	for _, table := range []string{"chapter_releases", "download_jobs", "history", "blocklist", "read_events", "reading_sessions",
		"koreader_documents", "recycled_files", "title_read_states", "import_files"} {
		if _, err := tx.NewUpdate().Table(table).Set("chapter_id = ?", keep.ID).Where("chapter_id = ?", drop.ID).Exec(ctx); err != nil {
			return err
		}
	}
	_, err := tx.NewDelete().Model(drop).WherePK().Exec(ctx)
	return err
}

// movePrologueProgress carries what is kept by chapter number to the new
// number: reading progress (the furthest wins) and soundtrack positions.
func movePrologueProgress(ctx context.Context, tx bun.Tx, s *model.Series, oldKey, key string, oldNumber, number float64) error {
	title := readstate.TitleID(s)
	for _, q := range []struct {
		sql  string
		args []any
	}{
		{`INSERT INTO title_read_states (user_id, title_id, number_key, chapter_id, completed, page, read_at, synced_at, origin)
SELECT user_id, title_id, ?, chapter_id, completed, page, read_at, synced_at, origin
FROM title_read_states WHERE title_id = ? AND number_key = ?
ON CONFLICT (user_id, title_id, number_key) DO UPDATE SET chapter_id = EXCLUDED.chapter_id, completed = EXCLUDED.completed,
  page = EXCLUDED.page, read_at = EXCLUDED.read_at, synced_at = EXCLUDED.synced_at, origin = EXCLUDED.origin
WHERE NOT title_read_states.completed AND (EXCLUDED.completed OR EXCLUDED.page > title_read_states.page)`, []any{key, title, oldKey}},
		{`DELETE FROM title_read_states WHERE title_id = ? AND number_key = ?`, []any{title, oldKey}},
		{`UPDATE soundtrack_cues SET chapter_number = ? WHERE chapter_number = ? AND soundtrack_id IN (SELECT id FROM soundtracks WHERE series_id = ?)`,
			[]any{number, oldNumber, s.ID}},
		{`INSERT INTO soundtrack_dismissals (series_id, chapter_number, page, created_at)
SELECT series_id, ?, page, created_at FROM soundtrack_dismissals WHERE series_id = ? AND chapter_number = ?
ON CONFLICT (series_id, chapter_number, page) DO NOTHING`, []any{number, s.ID, oldNumber}},
		{`DELETE FROM soundtrack_dismissals WHERE series_id = ? AND chapter_number = ?`, []any{s.ID, oldNumber}},
	} {
		if _, err := tx.NewRaw(q.sql, q.args...).Exec(ctx); err != nil {
			return err
		}
	}
	return nil
}
