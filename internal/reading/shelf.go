package reading

import (
	"context"
	"fmt"
	"sort"
	"time"

	"github.com/uptrace/bun"

	"github.com/Asion001/mangarr/internal/db"
	"github.com/Asion001/mangarr/internal/model"
)

// NextUp is the next chapter to read in a series.
type NextUp struct {
	Series SeriesInfo
	Book   BookInfo
}

// OnDeck lists, for each series the reader has started and not finished,
// the chapter they are in the middle of (see LeftOpen) or else the first
// unread one after the last one read, most recently read series first.
//
// It is remembered until something changes, since it reads every chapter of
// the series started; callers get their own list of shared items.
func (s *Service) OnDeck(ctx context.Context, userID int64) ([]NextUp, error) {
	key := fmt.Sprintf("on deck %d %q", userID, languagesOf(ctx))
	if sc := scopeOf(ctx); sc != nil {
		key += fmt.Sprintf(" %+v", *sc)
	}
	list, err := db.Memo(ctx, s.DB, key, func(ctx context.Context) ([]NextUp, error) { return s.onDeck(ctx, userID) })
	if err != nil {
		return nil, err
	}
	return append(make([]NextUp, 0, len(list)), list...), nil
}

func (s *Service) onDeck(ctx context.Context, userID int64) ([]NextUp, error) {
	series, err := s.AllSeries(ctx, userID, 0)
	if err != nil {
		return nil, err
	}
	started := map[int64]SeriesInfo{}
	for _, si := range series {
		if (si.Read > 0 || si.InProgress > 0) && si.Read < si.Books {
			started[si.Series.ID] = si
		}
	}
	if len(started) == 0 {
		return []NextUp{}, nil
	}
	ids := make([]int64, 0, len(started))
	for id := range started {
		ids = append(ids, id)
	}
	books, err := s.booksIn(ctx, userID, ids) // without files: only the picks need them
	if err != nil {
		return nil, err
	}
	bySeries := map[int64][]BookInfo{}
	for _, b := range books {
		bySeries[b.Chapter.SeriesID] = append(bySeries[b.Chapter.SeriesID], b)
	}
	out := []NextUp{}
	for sid, list := range bySeries { // list is ordered by number
		states := make([]*model.ChapterReadState, len(list))
		last := -1
		for i, b := range list {
			states[i] = b.State
			if b.State != nil && b.State.Completed {
				last = i
			}
		}
		if i := LeftOpen(states); i >= 0 {
			out = append(out, NextUp{Series: started[sid], Book: list[i]})
			continue
		}
		for i := last + 1; i < len(list); i++ {
			if list[i].State == nil || !list[i].State.Completed {
				out = append(out, NextUp{Series: started[sid], Book: list[i]})
				break
			}
		}
	}
	sort.SliceStable(out, func(i, j int) bool {
		return lastRead(out[i].Series).After(lastRead(out[j].Series))
	})
	out = oncePerTitle(out, bySeries)
	picked := make([]BookInfo, len(out))
	for i := range out {
		picked[i] = out[i].Book
	}
	if err := s.complete(ctx, picked); err != nil {
		return nil, err
	}
	for i := range out {
		out[i].Book = picked[i]
	}
	return out, nil
}

// LeftOpen finds the chapter someone is in the middle of: the one of a
// title's read states (nil for a chapter never opened) they opened last, when
// it was left before its end. -1 when they finished that one. A chapter
// abandoned before others were read is not it.
func LeftOpen(states []*model.ChapterReadState) int {
	at := func(st *model.ChapterReadState) time.Time {
		if st.ReadAt != nil {
			return *st.ReadAt
		}
		return time.Time{} // from an app that doesn't say when: older than any that does
	}
	last := -1
	for i, st := range states {
		if st == nil || (!st.Completed && st.Page <= 0) {
			continue
		}
		// of two at the same moment (marked together), the finished one counts
		if last < 0 || at(st).After(at(states[last])) || (at(st).Equal(at(states[last])) && st.Completed) {
			last = i
		}
	}
	if last < 0 || states[last].Completed {
		return -1
	}
	return last
}

// booksIn loads the books of some listed series (as AllSeries shows them)
// the way Books(…, 0) lists them, without reading the rest of the library.
// Their chapters hold only what ordering and progress need, and their files
// are stand-ins (see withStates): complete fills in the ones kept.
func (s *Service) booksIn(ctx context.Context, userID int64, ids []int64) ([]BookInfo, error) {
	if len(languagesOf(ctx)) == 0 {
		chapters, err := s.chapterKeysOf(ctx, ids)
		if err != nil {
			return nil, err
		}
		return s.withStates(ctx, userID, chapters, ids)
	}
	// a device with a language order: the titles' other editions too
	var list []model.Series
	if err := s.DB.NewSelect().Model(&list).Column("id", "work_id", "language", "preview", "root_folder_id", "tags", "metadata").
		Where("preview = ?", false).Scan(ctx); err != nil {
		return nil, err
	}
	if sc := scopeOf(ctx); sc != nil {
		kept := list[:0]
		for i := range list {
			if sc.Allows(&list[i]) {
				kept = append(kept, list[i])
			}
		}
		list = kept
	}
	eds := editionsFor(ctx, list)
	var all []int64
	for _, id := range ids {
		if of := eds.of[id]; len(of) > 0 {
			for _, ed := range of {
				all = append(all, ed.ID)
			}
		} else {
			all = append(all, id)
		}
	}
	chapters, err := s.chapterKeysOf(ctx, all)
	if err != nil {
		return nil, err
	}
	books, err := s.withStates(ctx, userID, chapters, all)
	if err != nil {
		return nil, err
	}
	return eds.merge(books), nil
}

// complete fills in what booksIn left out of a few books: the rest of
// their chapter rows and their files.
func (s *Service) complete(ctx context.Context, books []BookInfo) error {
	if len(books) == 0 {
		return nil
	}
	ids := make([]int64, len(books))
	for i, b := range books {
		ids[i] = b.Chapter.ID
	}
	var full []model.Chapter
	if err := s.DB.NewSelect().Model(&full).Where("id IN (?)", bun.List(ids)).Scan(ctx); err != nil {
		return err
	}
	byID := make(map[int64]model.Chapter, len(full))
	for _, ch := range full {
		byID[ch.ID] = ch
	}
	for i := range books {
		if ch, ok := byID[books[i].Chapter.ID]; ok {
			ch.SeriesID = books[i].Chapter.SeriesID // the edition it is shown as
			books[i].Chapter = ch
		}
	}
	return s.attachFiles(ctx, books, nil)
}

// oncePerTitle keeps one entry per title: of a title's language editions
// (they share their progress) the one the reader last read in, else the
// first in order.
func oncePerTitle(list []NextUp, books map[int64][]BookInfo) []NextUp {
	title := func(n NextUp) int64 {
		if n.Series.Series.WorkID > 0 {
			return n.Series.Series.WorkID
		}
		return -n.Series.Series.ID
	}
	// the edition whose chapter the title's latest progress was reported on
	seriesOf := map[int64]int64{}
	for sid, bs := range books {
		for _, b := range bs {
			seriesOf[b.Chapter.ID] = sid
		}
	}
	lastIn := map[int64]int64{}
	latest := map[int64]time.Time{}
	for _, n := range list {
		for _, b := range books[n.Series.Series.ID] {
			if b.State == nil {
				continue
			}
			at := b.State.SyncedAt
			if sid, ok := seriesOf[b.State.SourceChapterID]; ok && (lastIn[title(n)] == 0 || at.After(latest[title(n)])) {
				lastIn[title(n)], latest[title(n)] = sid, at
			}
		}
	}
	out := make([]NextUp, 0, len(list))
	at := map[int64]int{}
	for _, n := range list {
		i, seen := at[title(n)]
		switch {
		case !seen:
			at[title(n)] = len(out)
			out = append(out, n)
		case lastIn[title(n)] == n.Series.Series.ID:
			out[i] = n
		}
	}
	return out
}

func lastRead(si SeriesInfo) time.Time {
	if si.LastRead == nil {
		return time.Time{}
	}
	return *si.LastRead
}

// chapterKeysOf is chaptersOf with only the columns that order chapters and
// tell whether they are downloaded.
func (s *Service) chapterKeysOf(ctx context.Context, ids []int64) ([]model.Chapter, error) {
	var chapters []model.Chapter
	err := s.DB.NewSelect().Model(&chapters).Column("id", "series_id", "number_key", "number_sort", "file_id").
		Where("series_id IN (?)", bun.List(ids)).Order("series_id", "number_sort", "id").Scan(ctx)
	return chapters, err
}
