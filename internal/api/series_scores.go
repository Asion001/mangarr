package api

import (
	"context"
	"math"

	"github.com/Asion001/mangarr/internal/model"
	"github.com/Asion001/mangarr/internal/settings"
)

// scoreView is whose score a library listing shows and sorts by.
type scoreView struct {
	// order is the providers to take the score of, the first preferred, or
	// none for their average.
	order []string
	// on is false when the library shows no score.
	on bool
	// picked says the listing asked for this score itself.
	picked bool
	// minVotes leaves out ratings from fewer people (0: none).
	minVotes int
}

// scoreView is the score a listing asked for: the average, one provider's
// alone, or with from empty what the server is set to show.
func (s *Server) scoreView(ctx context.Context, from string, minVotes int) scoreView {
	v := scoreView{on: true, picked: from != "", minVotes: minVotes}
	switch from {
	case "":
		v.order, v.on = s.scoreOrder(ctx)
	case settings.ScoreAverage:
	default:
		v.order = []string{from}
	}
	return v
}

// from names whose score it is: average, the (first) provider, or off.
func (v scoreView) from() string {
	switch {
	case !v.on:
		return settings.ScoreOff
	case len(v.order) == 0:
		return settings.ScoreAverage
	}
	return v.order[0]
}

// voted is a title's metadata with only the ratings that have enough votes.
// A rating whose site doesn't say how many voted has too few.
func (v scoreView) voted(md model.SeriesMetadata) model.SeriesMetadata {
	if v.minVotes <= 0 {
		return md
	}
	ratings := map[string]model.Rating{}
	for provider, r := range md.Ratings {
		if r.Votes >= v.minVotes {
			ratings[provider] = r
		}
	}
	md.Ratings = ratings
	return md
}

// apply sets the items' scores and leaves out those without enough votes,
// saying how many that were.
func (v scoreView) apply(items []SeriesResource) (kept []SeriesResource, hidden int) {
	if !v.picked && v.minVotes <= 0 {
		return items, 0 // they already have the server's score
	}
	kept = make([]SeriesResource, 0, len(items))
	for _, item := range items {
		score, ok := v.voted(item.Metadata).Score(v.order)
		if !ok && v.minVotes > 0 {
			hidden++
			continue
		}
		item.Score = nil
		if ok && v.on {
			score = math.Round(score*10) / 10
			item.Score = &score
		}
		kept = append(kept, item)
	}
	return kept, hidden
}

// addRanks weighs the items' scores by their votes for the rating sort,
// against what each provider's ratings in the whole library look like.
func (v scoreView) addRanks(items []SeriesResource, library []model.Series) {
	if !v.on {
		return
	}
	titles := make([]model.SeriesMetadata, len(library))
	for i := range library {
		titles[i] = library[i].Metadata
	}
	weights := model.NewVoteWeights(titles)
	for i := range items {
		if score, ok := v.voted(items[i].Metadata).RankScore(v.order, weights); ok {
			items[i].rankScore = &score
		}
	}
}
