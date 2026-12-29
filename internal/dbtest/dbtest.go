// Package dbtest provides test databases. SQLite always runs; Postgres runs
// when MANGARR_TEST_POSTGRES is set to a DSN of a disposable database server
// (each test gets its own freshly created database).
package dbtest

import (
	"context"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/Asion001/mangarr/internal/db"
)

var counter atomic.Int64

// SQLite returns a migrated SQLite database in a temp dir.
func SQLite(t testing.TB) *db.DB {
	t.Helper()
	path := filepath.Join(t.TempDir(), "test.db")
	copySQLiteTemplate(t, path)
	d, err := db.Open(context.Background(), "sqlite://"+path)
	if err != nil {
		t.Fatal(err)
	}
	if err := d.Migrate(context.Background()); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = d.Close() })
	return d
}

// Postgres returns a migrated database on the server in MANGARR_TEST_POSTGRES,
// or skips the test when it is unset.
func Postgres(t testing.TB) *db.DB {
	t.Helper()
	ctx := context.Background()
	d, err := db.Open(ctx, PostgresDSN(t))
	if err != nil {
		t.Fatal(err)
	}
	if err := d.Migrate(ctx); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = d.Close() })
	return d
}

// PostgresDSN is the DSN of a new database like Postgres's, dropped when the
// test ends.
func PostgresDSN(t testing.TB) string {
	t.Helper()
	base := os.Getenv("MANGARR_TEST_POSTGRES")
	if base == "" {
		t.Skip("MANGARR_TEST_POSTGRES not set")
	}
	ctx := context.Background()
	admin, err := db.Open(ctx, base)
	if err != nil {
		t.Fatal(err)
	}
	name := fmt.Sprintf("mangarr_test_%d_%d", time.Now().UnixNano()%1e9, counter.Add(1))
	if _, err := admin.ExecContext(ctx, "CREATE DATABASE "+name+" TEMPLATE "+postgresTemplate(t, base)); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		_, _ = admin.ExecContext(context.Background(), "DROP DATABASE IF EXISTS "+name+" WITH (FORCE)")
		_ = admin.Close()
	})
	u, _ := url.Parse(base)
	u.Path = "/" + name
	return u.String()
}

// ForEachDialect runs fn as a subtest against SQLite and (if configured) Postgres.
func ForEachDialect(t *testing.T, fn func(t *testing.T, d *db.DB)) {
	t.Run("sqlite", func(t *testing.T) { fn(t, SQLite(t)) })
	t.Run("postgres", func(t *testing.T) { fn(t, Postgres(t)) })
}

// Name returns a sanitized name for logs.
func Name(d *db.DB) string { return strings.ToLower(string(d.Kind)) }

// DSNs returns database DSNs for app-level tests: a fresh SQLite file and,
// when MANGARR_TEST_POSTGRES is set, a freshly created Postgres database.
func DSNs(t *testing.T) map[string]string {
	t.Helper()
	path := filepath.Join(t.TempDir(), "app.db")
	copySQLiteTemplate(t, path)
	out := map[string]string{"sqlite": "sqlite://" + path}
	base := os.Getenv("MANGARR_TEST_POSTGRES")
	if base == "" {
		return out
	}
	ctx := context.Background()
	admin, err := db.Open(ctx, base)
	if err != nil {
		t.Fatal(err)
	}
	name := fmt.Sprintf("mangarr_app_%d_%d", time.Now().UnixNano()%1e9, counter.Add(1))
	if _, err := admin.ExecContext(ctx, "CREATE DATABASE "+name+" TEMPLATE "+postgresTemplate(t, base)); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		_, _ = admin.ExecContext(context.Background(), "DROP DATABASE IF EXISTS "+name+" WITH (FORCE)")
		_ = admin.Close()
	})
	u, _ := url.Parse(base)
	u.Path = "/" + name
	out["postgres"] = u.String()
	return out
}

// SQLiteFile writes a migrated SQLite database to path, for tests that
// open the database themselves (an app started on "sqlite://"+path).
func SQLiteFile(t testing.TB, path string) {
	t.Helper()
	copySQLiteTemplate(t, path)
}

// Migrating a fresh database runs every migration, which takes seconds
// under -race; each test package migrates one template SQLite file once
// and copies it.
var sqliteTemplate struct {
	once sync.Once
	data []byte
	err  error
}

func copySQLiteTemplate(t testing.TB, path string) {
	t.Helper()
	sqliteTemplate.once.Do(func() {
		dir, err := os.MkdirTemp("", "mangarr-dbtest-")
		if err != nil {
			sqliteTemplate.err = err
			return
		}
		defer os.RemoveAll(dir)
		file := filepath.Join(dir, "template.db")
		ctx := context.Background()
		d, err := db.Open(ctx, "sqlite://"+file)
		if err != nil {
			sqliteTemplate.err = err
			return
		}
		if err := d.Migrate(ctx); err != nil {
			_ = d.Close()
			sqliteTemplate.err = err
			return
		}
		if err := d.Close(); err != nil {
			sqliteTemplate.err = err
			return
		}
		sqliteTemplate.data, sqliteTemplate.err = os.ReadFile(file)
	})
	if sqliteTemplate.err != nil {
		t.Fatal(sqliteTemplate.err)
	}
	if err := os.WriteFile(path, sqliteTemplate.data, 0o600); err != nil {
		t.Fatal(err)
	}
}

// The Postgres counterpart: a migrated database, made once per test
// package, that the tests' databases are created from. It outlives the
// package (nothing runs once the tests end), so templates over an hour old,
// left by earlier runs, are dropped when a new one is made.
var pgTemplate struct {
	once sync.Once
	name string
	err  error
}

func postgresTemplate(t testing.TB, base string) string {
	t.Helper()
	pgTemplate.once.Do(func() {
		pgTemplate.name, pgTemplate.err = makePostgresTemplate(base)
	})
	if pgTemplate.err != nil {
		t.Fatal(pgTemplate.err)
	}
	return pgTemplate.name
}

func makePostgresTemplate(base string) (string, error) {
	ctx := context.Background()
	admin, err := db.Open(ctx, base)
	if err != nil {
		return "", err
	}
	defer admin.Close()
	now := time.Now()
	rows, err := admin.QueryContext(ctx, "SELECT datname FROM pg_database WHERE datname LIKE 'mangarr_tpl_%'")
	if err != nil {
		return "", err
	}
	var stale []string
	for rows.Next() {
		var old string
		if err := rows.Scan(&old); err != nil {
			rows.Close()
			return "", err
		}
		var made, n int64
		if _, err := fmt.Sscanf(old, "mangarr_tpl_%d_%d", &made, &n); err == nil && now.Unix()-made > 3600 {
			stale = append(stale, old)
		}
	}
	rows.Close()
	for _, old := range stale {
		_, _ = admin.ExecContext(ctx, "DROP DATABASE IF EXISTS "+old+" WITH (FORCE)")
	}
	name := fmt.Sprintf("mangarr_tpl_%d_%d", now.Unix(), now.UnixNano()%1e9)
	if _, err := admin.ExecContext(ctx, "CREATE DATABASE "+name); err != nil {
		return "", err
	}
	u, err := url.Parse(base)
	if err != nil {
		return "", err
	}
	u.Path = "/" + name
	d, err := db.Open(ctx, u.String())
	if err != nil {
		return "", err
	}
	if err := d.Migrate(ctx); err != nil {
		_ = d.Close()
		return "", err
	}
	// CREATE DATABASE ... TEMPLATE refuses while anyone is connected to it
	if err := d.Close(); err != nil {
		return "", err
	}
	return name, nil
}
