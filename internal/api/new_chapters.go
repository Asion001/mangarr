package api

import (
	"context"
	"time"

	"github.com/Asion001/mangarr/internal/access"
)

// newChapterDays is how long a chapter can count as new, as in Updates.
const newChapterDays = 30

// newChapters are the chapters the caller has neither seen in Updates nor
// read, with the series each belongs to: one title's, or everyone's
// (seriesID 0).
func (s *Server) newChapters(ctx context.Context, seriesID int64) (map[int64]int64, error) {
	viewer := access.From(ctx)
	seen, err := s.updateSeen(ctx, viewer)
	if err != nil {
		return nil, err
	}
	cutoff := time.Now().UTC().AddDate(0, 0, -newChapterDays)
	q := s.chapterUpdateQuery(ctx, viewer, cutoff, nil, updateFilter{Unseen: true, SeriesID: seriesID}, seen).
		Where("NOT EXISTS (SELECT 1 FROM chapter_read_states AS nr WHERE nr.chapter_id = c.id AND nr.completed = ? AND (? = 0 OR nr.user_id = ?))",
			true, seen.UserID, seen.UserID)
	var rows []updateFeedRow
	if err := q.Scan(ctx, &rows); err != nil {
		return nil, err
	}
	out := make(map[int64]int64, len(rows))
	for _, r := range rows {
		out[r.ChapterID] = r.SeriesID
	}
	return out, nil
}

// addNewCounts sets NewCount on library rows, adding up a title's editions.
func (s *Server) addNewCounts(ctx context.Context, items []SeriesResource) error {
	if len(items) == 0 {
		return nil
	}
	fresh, err := s.newChapters(ctx, 0)
	if err != nil {
		return err
	}
	count := map[int64]int{}
	for _, series := range fresh {
		count[series]++
	}
	for i := range items {
		items[i].Stats.NewCount = 0
		if len(items[i].Editions) == 0 {
			items[i].Stats.NewCount = count[items[i].ID]
		}
		for _, edition := range items[i].Editions {
			items[i].Stats.NewCount += count[edition.ID]
		}
	}
	return nil
}
