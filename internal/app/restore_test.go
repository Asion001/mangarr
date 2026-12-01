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
	"github.com/Asion001/mangarr/internal/settings"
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

// TestRestoreReloadsSettings: what the app keeps in memory (settings, the
// metadata and notification providers) follows the restored rows at once,
// not only after the restart (#85).
func TestRestoreReloadsSettings(t *testing.T) {
	ctx := context.Background()
	for name, dsn := range dbtest.DSNs(t) {
		t.Run(name, func(t *testing.T) {
			e := newTestApp(t, dsn)
			a := e.App
			md := settings.DefaultMetadata()
			md.LibraryScore = settings.ScoreOff
			if err := a.Settings.Set(ctx, settings.KeyMetadata, md); err != nil {
				t.Fatal(err)
			}
			kept := &model.ProviderDefinition{Kind: "metadata", Implementation: "adulttop", Name: "kept", Enabled: true, Priority: 1}
			if err := a.Modules.Create(ctx, kept); err != nil {
				t.Fatal(err)
			}
			b, err := a.Backups.Create(ctx, "manual")
			if err != nil {
				t.Fatal(err)
			}
			path, _ := a.Backups.Path(b.Name)

			// changed after the backup: the restore takes these back
			md.LibraryScore = settings.ScorePrimary
			if err := a.Settings.Set(ctx, settings.KeyMetadata, md); err != nil {
				t.Fatal(err)
			}
			if err := a.Settings.Set(ctx, settings.KeyMessenger, settings.Messenger{DigestHour: 3}); err != nil {
				t.Fatal(err)
			}
			later := &model.ProviderDefinition{Kind: "metadata", Implementation: "adultlow", Name: "later", Enabled: true, Priority: 2}
			if err := a.Modules.Create(ctx, later); err != nil {
				t.Fatal(err)
			}

			if err := a.RestoreBackup(path, b.Name); err != nil {
				t.Fatal(err)
			}
			waitFor(t, 30*time.Second, "restore done", func() bool { st := a.MoveState(); return st.Stage == "done" || st.Stage == "failed" })
			if st := a.MoveState(); st.Stage != "done" {
				t.Fatalf("restore %+v", st)
			}
			if got, _ := a.Settings.Metadata(ctx); got.LibraryScore != settings.ScoreOff {
				t.Fatalf("metadata settings after the restore: %+v", got)
			}
			if got, _ := a.Settings.Messenger(ctx); got.DigestHour == 3 {
				t.Fatalf("a setting stored only after the backup survived: %+v", got)
			}
			if _, ok := a.Modules.Get(kept.ID); !ok {
				t.Fatal("restored provider not loaded")
			}
			if _, ok := a.Modules.Get(later.ID); ok {
				t.Fatal("a provider added after the backup is still loaded")
			}
		})
	}
}
