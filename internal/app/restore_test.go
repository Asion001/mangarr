package app_test

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/Asion001/mangarr/internal/access"
	"github.com/Asion001/mangarr/internal/api"
	"github.com/Asion001/mangarr/internal/auth"
	"github.com/Asion001/mangarr/internal/dbtest"
	"github.com/Asion001/mangarr/internal/model"
)

// TestRestoreHoldsSignIns: restoring empties the live sessions table, which
// signs everyone out; signing in again before the restart must not add a
// session to the table being copied (#86: "sessions: copied 10 rows but
// the target has 11").
func TestRestoreHoldsSignIns(t *testing.T) {
	ctx := context.Background()
	for name, dsn := range dbtest.DSNs(t) {
		t.Run(name, func(t *testing.T) {
			e := newTestApp(t, dsn)
			a := e.App
			if _, err := a.Auth.CreateUser(ctx, auth.NewUser{Username: "ann", Password: "ann-pass-12"}); err != nil {
				t.Fatal(err)
			}
			u, _ := a.Auth.PrincipalByName(ctx, "ann")
			if _, err := a.Auth.StartSession(ctx, u.UserID, access.Client{}); err != nil {
				t.Fatal(err)
			}
			b, err := a.Backups.Create(ctx, "manual")
			if err != nil {
				t.Fatal(err)
			}
			path, _ := a.Backups.Path(b.Name)
			// sessions made after the backup are gone once it's restored
			if _, err := a.Auth.StartSession(ctx, u.UserID, access.Client{}); err != nil {
				t.Fatal(err)
			}

			srv := httptest.NewServer(api.New(a))
			defer srv.Close()
			if err := a.RestoreBackup(path, b.Name); err != nil {
				t.Fatal(err)
			}
			resp, err := http.Post(srv.URL+"/api/v1/auth/login", "application/json", strings.NewReader(`{"username":"ann","password":"ann-pass-12"}`))
			if err != nil {
				t.Fatal(err)
			}
			resp.Body.Close()
			if resp.StatusCode != http.StatusServiceUnavailable {
				t.Fatalf("sign-in during the restore: %d", resp.StatusCode)
			}
			if _, err := a.Auth.StartSession(ctx, u.UserID, access.Client{}); !errors.Is(err, auth.ErrSessionsHeld) {
				t.Fatalf("session during the restore: %v", err)
			}
			waitFor(t, 30*time.Second, "restore done", func() bool { st := a.MoveState(); return st.Stage == "done" || st.Stage == "failed" })
			if st := a.MoveState(); st.Stage != "done" || st.Result.Rows["sessions"] != 1 {
				t.Fatalf("restore %+v", st)
			}
			if n, _ := a.DB.NewSelect().Model((*model.Session)(nil)).Count(ctx); n != 1 {
				t.Fatalf("sessions after the restore: %d", n)
			}
		})
	}
}
