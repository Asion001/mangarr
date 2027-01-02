package refresh

import (
	"context"
	"database/sql"
	"errors"
	"math"
	"time"

	"github.com/uptrace/bun"

	"github.com/Asion001/mangarr/internal/chapternum"
	"github.com/Asion001/mangarr/internal/model"
	"github.com/Asion001/mangarr/internal/modules/source"
	"github.com/Asion001/mangarr/internal/readstate"
	"github.com/Asion001/mangarr/internal/sourcepriority"
)

// An assignment is already stored on the release, keyed by source and URL.
// Reuse it even when the next check lacks the surrounding chapters. Don't
// let corrections to the subtitle or volume detach the release from a
// file or a queued job. The original number and URL identify the release.
func establishedNumbers(chs []source.Chapter, chapters map[string]*model.Chapter, releases map[string]*model.ChapterRelease, numbers map[string]float64) {
	byID := make(map[int64]*model.Chapter, len(chapters))
	for _, ch := range chapters {
		byID[ch.ID] = ch
	}
	for _, c := range chs {
		rel := releases[c.URL]
		if rel == nil || rel.ChapterID == nil {
			continue
		}
		ch := byID[*rel.ChapterID]
		if ch == nil || ch.NumberSort < 1 {
			continue
		}
		old, ok := chapternum.Parse("", rel.Name, rel.RawNumber)
		if !ok || old < 1 || old == ch.NumberSort {
			continue
		}
		n, ok := chapternum.Parse("", c.Name, c.Number)
		if !ok || n == old {
			numbers[c.URL] = ch.NumberSort
		}
	}
}

func compatibleVolume(a, b string) bool { return a == "" || b == "" || a == b }

type assignment struct {
	from, to int64
	releases []int64
}

// Plan a complete source at a time. Even a match supported by several
// titles must not cross an unmatched chapter or join two parts of one source.
func assignments(primary, other []position, chapters map[int64]*model.Chapter) []assignment {
	pairs := alignCatalog(primary, other)
	if len(pairs) == 0 {
		return nil
	}
	var moves []assignment
	var last float64
	for i, p := range other {
		old := chapters[p.chapter]
		if old == nil {
			return nil
		}
		dest := old
		if j, ok := pairs[i]; ok && primary[j].chapter != p.chapter {
			q := primary[j]
			dest = chapters[q.chapter]
			if dest == nil || old.NumberSort != p.number ||
				storyTitle(dest.Title) != p.title || !compatibleVolume(dest.Volume, p.volume) {
				return nil
			}
			m := assignment{old.ID, dest.ID, p.releases}
			moves = append(moves, m)
		}
		if dest.NumberSort <= last {
			return nil
		}
		last = dest.NumberSort
	}
	return moves
}

// Prefer an already imported extra to an empty preferred number. Resolve
// all links to the same file, or decline if two different files exist.
// Whole-number runs can overlap, so their shared positions never swap.
func preferImported(moves []assignment, primary []position, chapters map[int64]*model.Chapter) ([]assignment, bool) {
	holders := map[int64]int64{}
	for _, m := range moves {
		from, to := chapters[m.from], chapters[m.to]
		if from.FileID == nil || math.Trunc(from.NumberSort) == from.NumberSort {
			continue
		}
		if to.FileID != nil || (holders[m.to] != 0 && holders[m.to] != m.from) ||
			storyTitle(from.Title) != storyTitle(to.Title) || !compatibleVolume(from.Volume, to.Volume) {
			return nil, false
		}
		holders[m.to] = m.from
	}
	if len(holders) == 0 {
		return moves, true
	}
	var out []assignment
	for _, m := range moves {
		if keeper, ok := holders[m.to]; ok {
			if m.from == keeper {
				continue
			}
			m.to = keeper
		}
		out = append(out, m)
	}
	for _, p := range primary {
		if id, ok := holders[p.chapter]; ok {
			out = append(out, assignment{p.chapter, id, p.releases})
			delete(holders, p.chapter)
		}
	}
	return out, len(holders) == 0
}

// Reconcile all enabled catalogs, including the ones that were not due
// this time. Never use a failed check as evidence for a new assignment.
func reconcileCatalogs(ctx context.Context, tx bun.Tx, s *model.Series, links []model.SeriesSource, since time.Time) (int, int, error) {
	var rels []model.ChapterRelease
	if err := tx.NewSelect().Model(&rels).Column("id", "chapter_id", "series_source_id", "name", "raw_number", "removed").
		Where("series_id = ? AND chapter_id IS NOT NULL", s.ID).Scan(ctx); err != nil {
		return 0, 0, err
	}
	grouped := map[int64][]model.ChapterRelease{}
	counts := map[int64]int{}
	for _, rel := range rels {
		counts[*rel.ChapterID]++ // include removed releases and disabled sources
		grouped[rel.SeriesSourceID] = append(grouped[rel.SeriesSourceID], rel)
	}
	primary := catalog(grouped[links[0].ID])
	if len(primary) < 3 {
		return 0, 0, nil
	}
	var rows []model.Chapter
	if err := tx.NewSelect().Model(&rows).Where("series_id = ?", s.ID).Scan(ctx); err != nil {
		return 0, 0, err
	}
	chapters := make(map[int64]*model.Chapter, len(rows))
	for i := range rows {
		chapters[rows[i].ID] = &rows[i]
	}
	var moves []assignment
	for _, link := range links[1:] {
		if link.LastError != "" || sourcepriority.Language(link.Lang) != sourcepriority.Language(links[0].Lang) {
			continue
		}
		moves = append(moves, assignments(primary, catalog(grouped[link.ID]), chapters)...)
	}
	if len(moves) == 0 {
		return 0, 0, nil
	}
	moves, ok := preferImported(moves, primary, chapters)
	if !ok {
		return 0, 0, nil
	}
	// A shared old number can still belong to a different primary chapter
	// in an overlapping run. Only remove positions that become truly empty.
	var moved, ids []int64
	donors := map[int64]*model.Chapter{}
	keep := map[int64]bool{}
	for _, p := range primary {
		keep[p.chapter] = true
	}
	for _, m := range moves {
		ids = append(ids, m.from, m.to)
		donors[m.from] = chapters[m.from]
		moved = append(moved, m.releases...)
		counts[m.from] -= len(m.releases)
		counts[m.to] += len(m.releases)
		for _, id := range []int64{m.from, m.to} {
			ch := chapters[id]
			if ch.CleanedAt != nil || (ch.State != model.ChapterMissing && ch.State != model.ChapterImported) {
				return 0, 0, nil
			}
		}
	}
	var drop []*model.Chapter
	for id, n := range counts {
		if n != 0 {
			continue
		}
		ch := chapters[id]
		if ch == nil || ch.FileID != nil || ch.State != model.ChapterMissing {
			return 0, 0, nil
		}
		drop = append(drop, ch)
	}
	for _, m := range moves {
		n := chapters[m.from].NumberSort
		shared := keep[m.from] && math.Trunc(n) == n
		if counts[m.from] < 0 || (counts[m.from] > 0 && !shared) || counts[m.to] <= 0 {
			return 0, 0, nil
		}
	}
	safe, err := safeAssignments(ctx, tx, s, ids, moved, drop, donors)
	if err != nil || !safe {
		return 0, 0, err
	}
	for _, m := range moves {
		res, err := tx.NewUpdate().Table("chapter_releases").Set("chapter_id = ?", m.to).
			Where("series_id = ? AND chapter_id = ? AND id IN (?)", s.ID, m.from, bun.List(m.releases)).Exec(ctx)
		if err != nil {
			return 0, 0, err
		}
		if err := requireCount(res, len(m.releases)); err != nil {
			return 0, 0, err
		}
	}
	added := 0
	for _, ch := range drop {
		res, err := tx.NewDelete().Model(ch).WherePK().Where("file_id IS NULL AND state = ?", model.ChapterMissing).
			Where("NOT EXISTS (SELECT 1 FROM chapter_releases WHERE chapter_id = ?)", ch.ID).Exec(ctx)
		if err != nil {
			return 0, 0, err
		}
		if err := requireCount(res, 1); err != nil {
			return 0, 0, err
		}
		if !ch.FirstSeenAt.Before(since) {
			added++
		}
	}
	return len(moved), added, nil
}

func requireCount(result sql.Result, want int) error {
	count, err := result.RowsAffected()
	if err != nil {
		return err
	}
	if count != int64(want) {
		return errors.New("chapter assignments changed during refresh")
	}
	return nil
}

// No file or job (including retries) may follow a release to another
// chapter. An empty-looking alias may still own progress in a different
// edition of the same title, or have dependencies without foreign keys.
func safeAssignments(ctx context.Context, tx bun.Tx, s *model.Series, ids, moved []int64, drop []*model.Chapter, donors map[int64]*model.Chapter) (bool, error) {
	var busy bool
	err := tx.NewRaw(`SELECT EXISTS(SELECT 1 FROM chapter_files WHERE release_id IN (?))
 OR EXISTS(SELECT 1 FROM download_jobs WHERE release_id IN (?) OR
 (chapter_id IN (?) AND status <> ?))
 OR EXISTS(SELECT 1 FROM import_files WHERE chapter_id IN (?))`,
		bun.List(moved), bun.List(moved), bun.List(ids), model.JobCompleted, bun.List(ids)).Scan(ctx, &busy)
	if err != nil || busy {
		return false, err
	}
	var old []int64
	for _, ch := range drop {
		old = append(old, ch.ID)
	}
	if len(old) > 0 {
		for _, table := range []string{"chapter_files", "download_jobs"} {
			used, err := tx.NewSelect().Table(table).Where("chapter_id IN (?)", bun.List(old)).Exists(ctx)
			if err != nil || used {
				return false, err
			}
		}
	}
	old = nil
	var keys []string
	var numbers []float64
	for _, ch := range donors {
		old = append(old, ch.ID)
		keys = append(keys, ch.NumberKey)
		numbers = append(numbers, ch.NumberSort)
	}
	for _, table := range []string{"history", "blocklist", "read_events", "reading_sessions", "koreader_documents", "recycled_files", "title_read_states"} {
		used, err := tx.NewSelect().Table(table).Where("chapter_id IN (?)", bun.List(old)).Exists(ctx)
		if err != nil || used {
			return false, err
		}
	}
	err = tx.NewRaw(`SELECT EXISTS(SELECT 1 FROM title_read_states WHERE title_id = ? AND number_key IN (?))
 OR EXISTS(SELECT 1 FROM soundtrack_dismissals WHERE series_id = ? AND chapter_number IN (?))
 OR EXISTS(SELECT 1 FROM soundtrack_cues c JOIN soundtracks s ON s.id = c.soundtrack_id WHERE s.series_id = ? AND c.chapter_number IN (?))`,
		readstate.TitleID(s), bun.List(keys), s.ID, bun.List(numbers), s.ID, bun.List(numbers)).Scan(ctx, &busy)
	return !busy, err
}
