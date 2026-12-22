package api

import (
	"context"
	"errors"
	"net/http"
	"time"

	"github.com/danielgtaylor/huma/v2"

	"github.com/Asion001/mangarr/internal/model"
	"github.com/Asion001/mangarr/internal/modules"
	"github.com/Asion001/mangarr/internal/modules/source"
)

// SourceSignIn is a catalog that takes an account, and its state. The
// sign-in itself is never returned.
type SourceSignIn struct {
	ModuleID int64 `json:"moduleId"`
	source.SignIn
}

// SourceSignInPath names a catalog (exported so its fields are read as
// parameters where it is embedded).
type SourceSignInPath struct {
	ModuleID int64  `path:"moduleId"`
	SourceID string `path:"sourceId"`
}

type sourceSignInOutput struct{ Body SourceSignIn }

func init() { register((*Server).registerSourceAccounts) }

func (s *Server) registerSourceAccounts() {
	tags := []string{"Sources"}
	const path = "/api/v1/sources/{moduleId}/{sourceId}/account"
	huma.Register(s.api, huma.Operation{OperationID: "source-accounts", Method: http.MethodGet, Path: "/api/v1/sources/accounts", Tags: tags,
		Summary: "Catalogs that can be read signed in, and whether they are"},
		func(ctx context.Context, _ *struct{}) (*struct{ Body []SourceSignIn }, error) {
			out := []SourceSignIn{}
			for _, l := range s.app.Modules.Active(modules.KindSource) {
				m, _, err := modules.GetAs[source.SignIns](s.app.Modules, l.Def.ID)
				if err != nil {
					continue
				}
				for _, in := range m.SignIns(ctx) {
					out = append(out, SourceSignIn{l.Def.ID, in})
				}
			}
			return &struct{ Body []SourceSignIn }{out}, nil
		})

	huma.Register(s.api, huma.Operation{OperationID: "source-account-sign-in", Method: http.MethodPut, Path: path, Tags: tags,
		Summary: "Sign a catalog in with an account of its site, for the whole server"},
		func(ctx context.Context, in *struct {
			SourceSignInPath
			Body struct {
				SignIn string `json:"signIn" minLength:"1" maxLength:"20000" doc:"The sign-in data of the site; checked with it, kept on this server and never returned"`
			}
		}) (*sourceSignInOutput, error) {
			return s.sourceSignIn(ctx, in.SourceSignInPath, func(m source.SignIns) (source.SignIn, error) {
				return m.SignIn(ctx, in.SourceID, in.Body.SignIn)
			})
		})

	huma.Register(s.api, huma.Operation{OperationID: "source-account-check", Method: http.MethodPost, Path: path + "/check", Tags: tags,
		Summary: "Ask the site whether the saved sign-in still works"},
		func(ctx context.Context, in *struct{ SourceSignInPath }) (*sourceSignInOutput, error) {
			return s.sourceSignIn(ctx, in.SourceSignInPath, func(m source.SignIns) (source.SignIn, error) {
				return m.CheckSignIn(ctx, in.SourceID)
			})
		})

	huma.Register(s.api, huma.Operation{OperationID: "source-account-sign-out", Method: http.MethodDelete, Path: path, Tags: tags,
		Summary: "Forget a catalog's sign-in and read it as a guest"},
		func(ctx context.Context, in *struct{ SourceSignInPath }) (*sourceSignInOutput, error) {
			return s.sourceSignIn(ctx, in.SourceSignInPath, func(m source.SignIns) (source.SignIn, error) {
				return m.SignOut(ctx, in.SourceID)
			})
		})
}

func (s *Server) sourceSignIn(ctx context.Context, p SourceSignInPath, do func(source.SignIns) (source.SignIn, error)) (*sourceSignInOutput, error) {
	m, _, err := modules.GetAs[source.SignIns](s.app.Modules, p.ModuleID)
	if err != nil {
		return nil, huma.Error400BadRequest(err.Error())
	}
	in, err := do(m)
	switch {
	case errors.Is(err, source.ErrUnauthorized), errors.Is(err, source.ErrAccount):
		return nil, huma.Error422UnprocessableEntity(err.Error())
	case errors.Is(err, source.ErrUnsupported):
		return nil, huma.Error400BadRequest(err.Error())
	case err != nil:
		return nil, huma.Error502BadGateway(err.Error())
	}
	if in.State == source.SignInOK {
		if err := s.recheckSource(ctx, p); err != nil {
			return nil, toHTTPError(err)
		}
	}
	return &sourceSignInOutput{SourceSignIn{p.ModuleID, in}}, nil
}

// recheckSource checks the series a catalog didn't give us again now that it
// is signed in.
func (s *Server) recheckSource(ctx context.Context, p SourceSignInPath) error {
	res, err := s.app.DB.NewUpdate().Model((*model.SeriesSource)(nil)).
		Set("fail_kind = ''").Set("last_error = ''").Set("consecutive_failures = 0").Set("backoff_until = NULL").
		Set("next_check_at = ?", time.Now().UTC()).
		Where("module_id = ? AND source_id = ? AND enabled = ?", p.ModuleID, p.SourceID, true).
		Where("fail_kind <> '' OR consecutive_failures > 0").
		// nothing checks an unmonitored series, so its state stays as it is
		Where("series_id IN (SELECT id FROM series WHERE monitored = ?)", true).Exec(ctx)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return nil
	}
	_, err = s.app.Queue.Push(ctx, "RefreshSources", nil, "account")
	return err
}
