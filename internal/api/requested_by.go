package api

import (
	"context"

	"github.com/uptrace/bun"

	"github.com/Asion001/mangarr/internal/access"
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
