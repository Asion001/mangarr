package access

import (
	"context"

	"github.com/Asion001/mangarr/internal/model"
)

// WithBy says who the work started with ctx is for, when that isn't the
// request's own principal: a command's or a job's requester, a reader, the
// person whose request is being fulfilled.
func WithBy(ctx context.Context, by model.RequestedBy) context.Context {
	return context.WithValue(ctx, byKey{}, by)
}

type byKey struct{}

// ByFrom is who the work started with ctx is for: what WithBy said, else
// the request's principal, else nobody (schedules, background work).
func ByFrom(ctx context.Context) model.RequestedBy {
	if by, ok := ctx.Value(byKey{}).(model.RequestedBy); ok {
		return by
	}
	p := From(ctx)
	switch {
	case p == nil || p.Kind == KindWorker:
		return model.RequestedBy{Via: model.ViaAuto}
	case p.Kind == KindAPIKey:
		return model.RequestedBy{Via: model.ViaAPIKey}
	case p.UserID == 0:
		return model.RequestedBy{Via: model.ViaManual}
	}
	return ByUser(p.UserID, model.ViaManual)
}

// ByUser is work for a user.
func ByUser(id int64, via string) model.RequestedBy {
	if id == 0 {
		return model.RequestedBy{Via: via}
	}
	return model.RequestedBy{UserID: &id, Via: via}
}

// Requester kinds.
const (
	RequesterUser    = "user"    // Name is the person
	RequesterOther   = "other"   // a person the viewer may not see the name of
	RequesterDeleted = "deleted" // a person whose account is gone
	RequesterAdmin   = "admin"   // someone on a server without sign-in
	RequesterAPIKey  = "apikey"
	RequesterAuto    = "auto"
	RequesterUnknown = "unknown" // from before this was recorded
)

// JobRequester is who asked for a job, as a viewer may see it.
type JobRequester struct {
	Kind string `json:"kind" enum:"user,other,deleted,admin,apikey,auto,unknown"`
	Name string `json:"name,omitempty" doc:"The person's name (kind user)"`
	Via  string `json:"via,omitempty" enum:",manual,reading,request,apikey,auto" doc:"reading: they read up to it; request: their request was approved"`
}

// RequesterOf shows by to viewer: people who run the queue or handle
// requests see every name, everyone else only their own. names holds the
// names of the users that still exist.
func RequesterOf(viewer *Principal, by model.RequestedBy, names map[int64]string) JobRequester {
	r := JobRequester{Via: by.Via}
	switch {
	case by.UserID != nil:
		name, exists := names[*by.UserID]
		own := viewer != nil && viewer.UserID == *by.UserID
		switch {
		case !own && !viewer.Can(QueueManage) && !viewer.Can(RequestsManage):
			r.Kind = RequesterOther
		case !exists:
			r.Kind = RequesterDeleted
		default:
			r.Kind, r.Name = RequesterUser, name
		}
	case by.Via == "":
		r.Kind = RequesterUnknown
	case by.Via == model.ViaAuto:
		r.Kind = RequesterAuto
	case by.Via == model.ViaAPIKey:
		r.Kind = RequesterAPIKey
	default:
		r.Kind = RequesterAdmin
	}
	return r
}
