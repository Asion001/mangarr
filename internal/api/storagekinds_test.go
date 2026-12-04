package api_test

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/Asion001/mangarr/internal/api"
	"github.com/Asion001/mangarr/internal/config"
	"github.com/Asion001/mangarr/internal/libfs"
	"github.com/Asion001/mangarr/internal/libfs/libfstest"
	"github.com/Asion001/mangarr/internal/model"
)

// TestLocalStorages: several local storages, each with its own folder; a
// root folder's path is relative to its storage, the primary takes the
// root folders that don't name one, and the primary can't be removed.
func TestLocalStorages(t *testing.T) {
	srv, a := newServer(t, true)
	c := caller{t, http.DefaultClient, srv.URL}
	hdd, ssd := t.TempDir(), t.TempDir()

	var disk []api.StorageResource
	if code := c.do("GET", "/api/v1/storages", "", &disk); code != 200 || len(disk) != 1 || disk[0].Kind != "local" || !disk[0].Primary || disk[0].Root != "/" {
		t.Fatalf("a fresh server's storages: %d %+v", code, disk)
	}
	var h, s api.StorageResource
	if code := c.do("POST", "/api/v1/storages", fmt.Sprintf(`{"name":"hdd","kind":"local","root":%q}`, hdd), &h); code != 200 || h.Kind != "local" || h.Root != hdd || h.Primary {
		t.Fatalf("hdd: %d %+v", code, h)
	}
	if code := c.do("POST", "/api/v1/storages", fmt.Sprintf(`{"name":"ssd","kind":"local","root":%q}`, ssd), &s); code != 200 {
		t.Fatalf("ssd: %d %+v", code, s)
	}
	if code := c.do("POST", "/api/v1/storages", `{"name":"nowhere","kind":"local","root":"relative"}`, nil); code != 400 {
		t.Fatalf("a local storage without an absolute folder: %d", code)
	}
	if code := c.do("POST", fmt.Sprint("/api/v1/storages/", h.ID, "/primary"), "", nil); code != 204 {
		t.Fatalf("make hdd primary: %d", code)
	}

	// no storage named: the primary; the path counts from its folder
	var rf model.RootFolder
	if code := c.do("POST", "/api/v1/rootfolders", `{"path":"manga/en","language":"en"}`, &rf); code != 200 || rf.Path != filepath.Join(hdd, "manga", "en") || *rf.StorageID != h.ID {
		t.Fatalf("root folder on the primary: %d %+v", code, rf)
	}
	if code := c.do("POST", "/api/v1/rootfolders", fmt.Sprintf(`{"path":%q,"language":"ja","storageId":%d}`, filepath.Join(hdd, "x"), s.ID), nil); code != 400 {
		t.Fatalf("an absolute path outside the storage's folder: %d", code)
	}
	var onSSD model.RootFolder
	if code := c.do("POST", "/api/v1/rootfolders", fmt.Sprintf(`{"path":"webtoons","language":"ko","storageId":%d}`, s.ID), &onSSD); code != 200 || onSSD.Path != filepath.Join(ssd, "webtoons") {
		t.Fatalf("root folder on ssd: %d %+v", code, onSSD)
	}
	var folders []api.RootFolderResource
	c.do("GET", "/api/v1/rootfolders", "", &folders)
	rel := map[int64]string{}
	for _, f := range folders {
		rel[f.ID] = f.RelativePath
	}
	if rel[rf.ID] != "manga/en" || rel[onSSD.ID] != "webtoons" {
		t.Fatalf("relative paths: %v", rel)
	}

	if code := c.do("DELETE", fmt.Sprint("/api/v1/storages/", h.ID), "", nil); code != 409 {
		t.Fatalf("removing the primary: %d", code)
	}
	if code := c.do("DELETE", fmt.Sprint("/api/v1/storages/", disk[0].ID), "", nil); code != 204 && code != 200 {
		t.Fatalf("removing the unused disk storage: %d", code)
	}
	_ = a
}

// TestStorageFileAndLock: storage.json makes storages (a bucket's secret
// from a variable), the primary and root folders, all locked in the API;
// MANGARR_STORAGE_LOCKED refuses every change to storages.
func TestStorageFileAndLock(t *testing.T) {
	fake := libfstest.NewServer(t)
	s3cfg := fake.Config(t)
	hdd := t.TempDir()
	t.Setenv("TEST_STORAGE_SECRET", `se"cret`)
	file := filepath.Join(t.TempDir(), "storage.json")
	doc := map[string]any{
		"primary": "bucket",
		"storages": []map[string]any{
			{"name": "hdd", "type": "local", "path": hdd},
			{"name": "bucket", "type": "s3", "endpoint": s3cfg.Endpoint, "bucket": s3cfg.Bucket, "prefix": "lib",
				"accessKeyId": "AK", "secretAccessKey": "${TEST_STORAGE_SECRET}", "extra": "ignored"},
		},
		"rootFolders": []map[string]any{
			{"storage": "hdd", "path": "manga", "language": "*", "name": "Manga"},
			{"storage": "bucket", "path": "manga/ja", "language": "ja"},
		},
	}
	raw, _ := json.Marshal(doc)
	if err := os.WriteFile(file, raw, 0o600); err != nil {
		t.Fatal(err)
	}
	srv, a := newServerWith(t, func(c *config.Config) {
		c.AuthDisabled, c.StorageFile, c.StorageLocked = true, file, true
		c.Env = map[string]string{"MANGARR_ROOT_FOLDERS": "hdd:extra|ru"}
	})
	t.Cleanup(func() { libfs.Use(nil) })
	c := caller{t, http.DefaultClient, srv.URL}

	var list []api.StorageResource
	c.do("GET", "/api/v1/storages", "", &list)
	byName := map[string]api.StorageResource{}
	for _, st := range list {
		byName[st.Name] = st
	}
	b, h := byName["bucket"], byName["hdd"]
	if !b.Primary || b.ManagedBy != "file" || !b.Locked || !b.OK || h.Root != hdd || h.ManagedBy != "file" {
		t.Fatalf("storages from the file: %+v", list)
	}
	var row model.Storage
	_ = a.DB.NewSelect().Model(&row).Where("id = ?", b.ID).Scan(context.Background())
	if row.SecretKeyEnc == "" || strings.Contains(row.SecretKeyEnc, "cret") {
		t.Fatalf("secret stored as %q", row.SecretKeyEnc)
	}

	var folders []api.RootFolderResource
	c.do("GET", "/api/v1/rootfolders", "", &folders)
	got := map[string]api.RootFolderResource{}
	for _, f := range folders {
		got[f.RelativePath] = f
	}
	if f := got["manga"]; f.Path != filepath.Join(hdd, "manga") || f.Name != "Manga" || !f.LanguageFolders || len(f.Languages) != 0 || f.ManagedBy != "file" {
		t.Fatalf("root folder on hdd: %+v", folders)
	}
	if f := got["manga/ja"]; f.StorageID == nil || *f.StorageID != b.ID || !f.ObjectStorage || f.ManagedBy != "file" {
		t.Fatalf("root folder in the bucket: %+v", folders)
	}
	if f := got["extra"]; f.Path != filepath.Join(hdd, "extra") || len(f.Languages) != 1 || f.Languages[0] != "ru" || f.ManagedBy != "env" {
		t.Fatalf("root folder from MANGARR_ROOT_FOLDERS with a storage: %+v", folders)
	}
	// the bucket keeps the folder under its own prefix and path
	if err := libfs.WriteFile(filepath.Join(got["manga/ja"].Path, "a.txt"), []byte("x"), 0o664); err != nil {
		t.Fatal(err)
	}
	if keys := fake.Keys(); len(keys) != 1 || keys[0] != "lib/manga/ja/a.txt" {
		t.Fatalf("bucket keys: %v", keys)
	}

	var settingsOut api.StorageSettings
	if code := c.do("GET", "/api/v1/storages/settings", "", &settingsOut); code != 200 || !settingsOut.Locked || settingsOut.File != file {
		t.Fatalf("storage settings: %d %+v", code, settingsOut)
	}
	for _, call := range []struct{ method, path, body string }{
		{"POST", "/api/v1/storages", fmt.Sprintf(`{"name":"more","kind":"local","root":%q}`, t.TempDir())},
		{"PUT", fmt.Sprint("/api/v1/storages/", h.ID), fmt.Sprintf(`{"name":"hdd","kind":"local","root":%q}`, hdd)},
		{"DELETE", fmt.Sprint("/api/v1/storages/", h.ID), ""},
		{"POST", fmt.Sprint("/api/v1/storages/", h.ID, "/primary"), ""},
		{"POST", "/api/v1/rootfolders", `{"path":"other","language":"de"}`},
	} {
		if code := c.do(call.method, call.path, call.body, nil); code != 403 {
			t.Fatalf("%s %s while locked: %d", call.method, call.path, code)
		}
	}
}
