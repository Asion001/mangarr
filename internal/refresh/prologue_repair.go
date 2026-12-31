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

// Reconcile old decimal keys in the same transaction as the release upserts.
// A downloaded chapter keeps its ID, file path and progress. Never choose
// between two files or change a chapter underneath a running job.
func reconcilePrologues(ctx context.Context, tx bun.Tx, s *model.Series, chs []source.Chapter, chapters map[string]*model.Chapter, releases map[string]*model.ChapterRelease) (map[string]float64, error) {
	numbers := prologueNumbers(chs)
	complete := len(numbers)
	for _, c := range chs {
		rel := releases[c.URL]
		if rel == nil || rel.ChapterID == nil {
			continue
		}
		match := prologueHeading.FindStringSubmatch(strings.TrimSpace(c.Name))
		if match == nil || len(match[1]) != 1 {
			continue
		}
		oldKey, key := "0."+match[1], "0.0"+match[1]
		old, target := chapters[oldKey], chapters[key]
		// Partial refreshes must not undo an established URL mapping.
		if target != nil && target.ID == *rel.ChapterID {
			if numbers == nil {
				numbers = make(map[string]float64)
			}
			numbers[c.URL] = target.NumberSort
			continue
		}
		n, ok := numbers[c.URL]
		if !ok || old == nil || old.ID != *rel.ChapterID {
			continue
		}

		// 0.1 and 0.10 shared one key. Keep it for 10 only if that is
		// demonstrably the file it owns, or it is unused. Otherwise leave it
		// alone: a new 10 might overwrite the first file at its old path.
		shared := complete >= int(match[1][0]-'0')*10
		owner := rel
		if shared {
			owner = nil
			for url, pos := range numbers {
				if pos == old.NumberSort {
					owner = releases[url]
					break
				}
			}
		}
		safe, err := canMovePrologue(ctx, tx, s, old, owner, key, shared)
		if err != nil {
			return nil, err
		}
		if !safe {
			delete(numbers, c.URL)
			continue
		}
		if shared {
			if old.Title == ChapterTitle(rel.Name) {
				old.Title, old.UpdatedAt = ChapterTitle(owner.Name), time.Now().UTC()
				if _, err := tx.NewUpdate().Model(old).Column("title", "updated_at").WherePK().Exec(ctx); err != nil {
					return nil, err
				}
			}
			continue // the URL upsert will separate the first release
		}
		if target != nil {
			empty, err := unusedAlternate(ctx, tx, target, ChapterTitle(rel.Name))
			if err != nil {
				return nil, err
			}
			if !empty {
				delete(numbers, c.URL)
				continue
			}
			if _, err := tx.NewUpdate().Model((*model.ChapterRelease)(nil)).Set("chapter_id = ?", old.ID).Where("chapter_id = ?", target.ID).Exec(ctx); err != nil {
				return nil, err
			}
			if _, err := tx.NewDelete().Model(target).WherePK().Exec(ctx); err != nil {
				return nil, err
			}
			if old.Volume == "" {
				old.Volume = target.Volume
			}
		}
		if _, err := tx.NewUpdate().Model((*model.TitleReadState)(nil)).Set("number_key = ?", key).
			Where("title_id = ? AND number_key = ? AND chapter_id = ?", readstate.TitleID(s), oldKey, old.ID).Exec(ctx); err != nil {
			return nil, err
		}
		delete(chapters, oldKey)
		old.NumberKey, old.NumberSort, old.UpdatedAt = chapternum.Key(n), n, time.Now().UTC()
		if _, err := tx.NewUpdate().Model(old).Column("number_key", "number_sort", "volume", "updated_at").WherePK().Exec(ctx); err != nil {
			return nil, err
		}
		chapters[key] = old
	}
	return numbers, nil
}

func canMovePrologue(ctx context.Context, tx bun.Tx, s *model.Series, old *model.Chapter, owner *model.ChapterRelease, key string, shared bool) (bool, error) {
	if owner == nil || owner.ChapterID == nil || *owner.ChapterID != old.ID || old.CleanedAt != nil || (old.State != model.ChapterMissing && old.State != model.ChapterImported) {
		return false, nil
	}
	if old.FileID != nil {
		matches, err := tx.NewSelect().Table("chapter_files").Where("id = ? AND chapter_id = ? AND release_id = ?", *old.FileID, old.ID, owner.ID).Exists(ctx)
		if err != nil || !matches {
			return false, err
		}
	} else if old.State != model.ChapterMissing {
		return false, nil
	}
	active, err := tx.NewSelect().Table("download_jobs").Where("chapter_id = ? AND status NOT IN ('completed','failed')", old.ID).Exists(ctx)
	if err != nil || active {
		return false, err
	}
	titleID := readstate.TitleID(s)
	if shared {
		if old.FileID != nil {
			return true, nil
		}
		read, err := tx.NewSelect().Table("title_read_states").Where("title_id = ? AND number_key = ?", titleID, old.NumberKey).Exists(ctx)
		return !read, err
	}
	// No renumbering across language editions, unrelated releases, custom
	// soundtrack positions or progress recorded against another chapter.
	var conflict bool
	err = tx.NewRaw(`SELECT EXISTS(SELECT 1 FROM series WHERE work_id = ? AND id <> ?)
 OR EXISTS(SELECT 1 FROM chapter_releases WHERE chapter_id = ? AND id <> ?)
 OR EXISTS(SELECT 1 FROM title_read_states WHERE title_id = ? AND (number_key = ? OR (number_key = ? AND chapter_id <> ?)))
 OR EXISTS(SELECT 1 FROM soundtrack_dismissals WHERE series_id = ? AND chapter_number = ?)
 OR EXISTS(SELECT 1 FROM soundtrack_cues c JOIN soundtracks s ON s.id = c.soundtrack_id WHERE s.series_id = ? AND c.chapter_number = ?)`,
		titleID, s.ID, old.ID, owner.ID, titleID, key, old.NumberKey, old.ID, s.ID, old.NumberSort, s.ID, old.NumberSort).Scan(ctx, &conflict)
	return !conflict, err
}

// Only absorb an empty alias with matching titles. Check both foreign keys
// and historical references that a cascading delete would leave dangling.
func unusedAlternate(ctx context.Context, tx bun.Tx, target *model.Chapter, title string) (bool, error) {
	if target.FileID != nil || target.State != model.ChapterMissing || target.CleanedAt != nil || title == "" {
		return false, nil
	}
	matches := func(t string) bool { return strings.EqualFold(title, strings.TrimSuffix(t, " (LQ)")) }
	if !matches(target.Title) {
		return false, nil
	}
	var names []string
	if err := tx.NewSelect().Table("chapter_releases").Column("name").Where("chapter_id = ?", target.ID).Scan(ctx, &names); err != nil {
		return false, err
	}
	if len(names) == 0 {
		return false, nil
	}
	for _, name := range names {
		if !matches(ChapterTitle(name)) {
			return false, nil
		}
	}
	for _, table := range []string{"chapter_files", "download_jobs", "history", "blocklist", "read_events", "reading_sessions", "koreader_documents", "recycled_files", "title_read_states",
		"import_files",
	} {
		used, err := tx.NewSelect().Table(table).Where("chapter_id = ?", target.ID).Exists(ctx)
		if err != nil || used {
			return false, err
		}
	}
	return true, nil
}
