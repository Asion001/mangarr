package api

import (
	"context"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/uptrace/bun"

	"github.com/Asion001/mangarr/internal/access"
	"github.com/Asion001/mangarr/internal/activity"
	"github.com/Asion001/mangarr/internal/downloads"
	"github.com/Asion001/mangarr/internal/model"
)

// requesters resolves who asked for work to what the viewer may see.
func (s *Server) requesters(ctx context.Context, by []model.RequestedBy) ([]access.JobRequester, error) {
	seen := map[int64]bool{}
	var ids []int64
	for _, b := range by {
		if b.UserID != nil && !seen[*b.UserID] {
			seen[*b.UserID] = true
			ids = append(ids, *b.UserID)
		}
	}
	names := map[int64]string{}
	if len(ids) > 0 {
		var users []model.User
		if err := s.app.DB.NewSelect().Model(&users).Column("id", "username", "display_name").Where("id IN (?)", bun.List(ids)).Scan(ctx); err != nil {
			return nil, err
		}
		for _, u := range users {
			names[u.ID] = u.DisplayName
			if u.DisplayName == "" {
				names[u.ID] = u.Username
			}
		}
	}
	viewer := access.From(ctx)
	out := make([]access.JobRequester, len(by))
	for i, b := range by {
		out[i] = access.RequesterOf(viewer, b, names)
	}
	return out, nil
}

// nameJobRequesters fills in who asked for each job.
func (s *Server) nameJobRequesters(ctx context.Context, items []downloads.JobView) error {
	by := make([]model.RequestedBy, len(items))
	for i := range items {
		by[i] = items[i].By
	}
	named, err := s.requesters(ctx, by)
	if err != nil {
		return err
	}
	for i := range items {
		items[i].Requester = &named[i]
	}
	return nil
}

// ActivityFilters are the choices the queue and history filters offer.
type ActivityFilters struct {
	Requesters []RequesterOption       `json:"requesters" nullable:"false"`
	Sources    []downloads.QueueSource `json:"sources" nullable:"false"`
}

// RequesterOption is one choice of the requestedBy filter.
type RequesterOption struct {
	Value string              `json:"value" doc:"For the requestedBy parameter"`
	By    access.JobRequester `json:"by"`
}

// requesterOptions are the choices for a list with work asked for by these:
// people by name, then the rest. People the viewer may not see the name of
// are left out.
func (s *Server) requesterOptions(ctx context.Context, by []model.RequestedBy) ([]RequesterOption, error) {
	named, err := s.requesters(ctx, by)
	if err != nil {
		return nil, err
	}
	out := []RequesterOption{}
	seen := map[string]bool{}
	for i, who := range named {
		value := activity.RequesterValue(by[i])
		if seen[value] || who.Kind == access.RequesterOther {
			continue
		}
		seen[value] = true
		who.Via = ""
		out = append(out, RequesterOption{Value: value, By: who})
	}
	rank := map[string]int{access.RequesterUser: 0, access.RequesterDeleted: 1, access.RequesterAdmin: 2, access.RequesterAPIKey: 3, access.RequesterAuto: 4, access.RequesterUnknown: 5}
	sort.SliceStable(out, func(i, j int) bool {
		a, b := out[i], out[j]
		if rank[a.By.Kind] != rank[b.By.Kind] {
			return rank[a.By.Kind] < rank[b.By.Kind]
		}
		if x, y := strings.ToLower(a.By.Name), strings.ToLower(b.By.Name); x != y {
			return x < y
		}
		return a.Value < b.Value
	})
	return out, nil
}

// maySeeRequester says whether the viewer may filter by value: another
// person only for those who see everyone's names.
func maySeeRequester(ctx context.Context, value string) bool {
	id, err := strconv.ParseInt(value, 10, 64)
	return err != nil || namesRequesters(ctx, id)
}

// maySeeRequesters is maySeeRequester for several values.
func maySeeRequesters(ctx context.Context, values []string) bool {
	for _, v := range values {
		if !maySeeRequester(ctx, v) {
			return false
		}
	}
	return true
}

// namesRequesters says whether the viewer may see that user userID asked
// for or added something.
func namesRequesters(ctx context.Context, userID int64) bool {
	viewer := access.From(ctx)
	return viewer.Can(access.QueueManage) || viewer.Can(access.RequestsManage) || viewer != nil && viewer.UserID == userID
}

// titlePeople is who asked for a title, when the first did, and who added
// it, as far as the viewer may see.
type titlePeople struct {
	RequestedBy []SeriesRequester
	RequestedAt *time.Time
	AddedBy     *access.JobRequester
}

// peopleOf finds who asked for and who added each of these series. A
// request for any language of a title counts for all of them.
func (s *Server) peopleOf(ctx context.Context, series []model.Series) (map[int64]titlePeople, error) {
	out := make(map[int64]titlePeople, len(series))
	if len(series) == 0 {
		return out, nil
	}
	var works []int64
	for _, ser := range series {
		if ser.WorkID != 0 {
			works = append(works, ser.WorkID)
		}
	}
	editions := map[int64][]EditionSummary{}
	if len(works) > 0 {
		var all []model.Series
		if err := s.app.DB.NewSelect().Model(&all).Column("id", "work_id").Where("work_id IN (?)", bun.List(works)).Scan(ctx); err != nil {
			return nil, err
		}
		for _, e := range all {
			editions[e.WorkID] = append(editions[e.WorkID], EditionSummary{ID: e.ID})
		}
	}
	items := make([]SeriesResource, len(series))
	by := make([]model.RequestedBy, len(series))
	for i, ser := range series {
		items[i] = SeriesResource{Series: ser, Editions: editions[ser.WorkID]}
		by[i] = model.RequestedBy{UserID: ser.AddedBy, Via: ser.AddedVia}
	}
	if _, err := s.addRequesters(ctx, items); err != nil {
		return nil, err
	}
	added, err := s.requesters(ctx, by)
	if err != nil {
		return nil, err
	}
	all := namesRequesters(ctx, -1)
	for i, item := range items {
		var p titlePeople
		for _, who := range item.RequestedBy {
			if namesRequesters(ctx, who.ID) {
				p.RequestedBy = append(p.RequestedBy, who)
			}
		}
		if len(p.RequestedBy) > 0 && all {
			p.RequestedAt = item.RequestedAt
		}
		// everyone else hears only about what they added themselves
		if all || by[i].UserID != nil && namesRequesters(ctx, *by[i].UserID) {
			p.AddedBy = &added[i]
		}
		out[item.ID] = p
	}
	return out, nil
}
