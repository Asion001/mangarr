package api_test

import (
	"context"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/Asion001/mangarr/internal/api"
	"github.com/Asion001/mangarr/internal/libfs"
	"github.com/Asion001/mangarr/internal/libfs/libfstest"
	"github.com/Asion001/mangarr/internal/model"
)

// TestSavedStorages saves an S3 storage, adds a root folder on it, and
// checks the secret key is kept encrypted and never sent back.
func TestSavedStorages(t *testing.T) {
	srv, a := newServer(t, true)
	t.Cleanup(func() { libfs.Use(nil) })
	c := caller{t, http.DefaultClient, srv.URL}
	fake := libfstest.NewServer(t)
	cfg := fake.Config(t)
	body := func(secret string) string {
		return fmt.Sprintf(`{"name":"Bucket","endpoint":%q,"publicEndpoint":"","region":"","bucket":%q,"prefix":"/lib/","accessKey":"AK","secretKey":%q,"pathStyle":true}`,
			cfg.Endpoint, cfg.Bucket, secret)
	}

	var test api.StorageTest
	if code := c.do("POST", "/api/v1/storages/test", body("very-secret"), &test); code != 200 || !test.OK {
		t.Fatalf("test: %d %+v", code, test)
	}
	var st api.StorageResource
	if code := c.do("POST", "/api/v1/storages", body("very-secret"), &st); code != 200 || st.ID == 0 || st.Prefix != "lib" || st.Region != "us-east-1" {
		t.Fatalf("create: %d %+v", code, st)
	}
	var row model.Storage
	_ = a.DB.NewSelect().Model(&row).Where("id = ?", st.ID).Scan(context.Background())
	if row.SecretKeyEnc == "" || strings.Contains(row.SecretKeyEnc, "very-secret") {
		t.Fatalf("secret stored as %q", row.SecretKeyEnc)
	}
	if code := c.do("POST", "/api/v1/storages", body("x"), nil); code != 400 {
		t.Fatalf("a second storage with the same name: %d", code)
	}
	// editing without a secret keeps the stored one
	if code := c.do("PUT", fmt.Sprint("/api/v1/storages/", st.ID), body(""), &st); code != 200 {
		t.Fatalf("update: %d", code)
	}
	if code := c.do("POST", fmt.Sprint("/api/v1/storages/test?id=", st.ID), body(""), &test); code != 200 || !test.OK {
		t.Fatalf("test with the stored secret: %d %+v", code, test)
	}
	bad := strings.Replace(body("s"), cfg.Endpoint, "http://127.0.0.1:1", 1)
	if code := c.do("POST", "/api/v1/storages/test", bad, &test); code != 200 || test.OK || test.Error == "" {
		t.Fatalf("an unreachable storage: %d %+v", code, test)
	}

	// a root folder's path is relative to its storage
	var rf model.RootFolder
	if code := c.do("POST", "/api/v1/rootfolders", fmt.Sprintf(`{"path":"webtoons","language":"ko","storageId":%d}`, st.ID), &rf); code != 200 {
		t.Fatalf("root folder on the storage: %d", code)
	}
	if rf.StorageID == nil || *rf.StorageID != st.ID {
		t.Fatalf("root folder storage: %v", rf.StorageID)
	}
	root := rf.Path
	if err := libfs.WriteFile(filepath.Join(root, "a.txt"), []byte("x"), 0o664); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(root); !os.IsNotExist(err) {
		t.Fatal("the folder landed on the disk")
	}
	if keys := fake.Keys(); len(keys) != 1 || keys[0] != "lib/webtoons/a.txt" {
		t.Fatalf("bucket keys: %v", keys)
	}
	var list []api.StorageResource
	if code := c.do("GET", "/api/v1/storages", "", &list); code != 200 || len(list) != 2 {
		t.Fatalf("list: %d %+v", code, list)
	}
	for _, s := range list {
		if s.ID == st.ID && (!s.OK || s.RootFolders != 1 || s.Kind != "s3" || s.Primary) {
			t.Fatalf("the bucket in the list: %+v", s)
		}
		if s.ID != st.ID && (s.Kind != "local" || !s.Primary || s.Root != "/") {
			t.Fatalf("the disk in the list: %+v", s)
		}
	}
	var folders []api.RootFolderResource
	c.do("GET", "/api/v1/rootfolders", "", &folders)
	for _, f := range folders {
		if f.ID == rf.ID && (!f.ObjectStorage || !f.Accessible || f.RelativePath != "webtoons") {
			t.Fatalf("folder on S3: %+v", f)
		}
	}
	if code := c.do("DELETE", fmt.Sprint("/api/v1/storages/", st.ID), "", nil); code != 409 {
		t.Fatalf("removing a storage in use: %d", code)
	}
}

// TestDiskStorageCheck: the server's disk (/) is tried in the library
// folders kept on it, not in / itself, which a container can't write.
func TestDiskStorageCheck(t *testing.T) {
	srv, a := newServer(t, true)
	c := caller{t, http.DefaultClient, srv.URL}
	disk := func() api.StorageResource {
		var list []api.StorageResource
		if code := c.do("GET", "/api/v1/storages", "", &list); code != 200 || len(list) != 1 || list[0].Root != "/" {
			t.Fatalf("list: %d %+v", code, list)
		}
		return list[0]
	}
	check := func() api.StorageTest {
		var test api.StorageTest
		if code := c.do("POST", fmt.Sprintf("/api/v1/storages/%d/test", disk().ID), "", &test); code != 200 {
			t.Fatalf("check: %d", code)
		}
		return test
	}
	if _, err := a.DB.NewDelete().Model((*model.RootFolder)(nil)).Where("1 = 1").Exec(context.Background()); err != nil {
		t.Fatal(err)
	}
	if got := check(); !got.OK {
		t.Fatalf("no folder yet: %+v", got)
	}
	dir := filepath.Join(t.TempDir(), "manga")
	if err := os.Mkdir(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	if code := c.do("POST", "/api/v1/rootfolders", fmt.Sprintf(`{"path":%q,"storageId":%d}`, dir, disk().ID), nil); code != 200 {
		t.Fatalf("root folder: %d", code)
	}
	if got := check(); !got.OK {
		t.Fatalf("a writable folder: %+v", got)
	}
	if err := os.Remove(dir); err != nil {
		t.Fatal(err)
	}
	if got := check(); got.OK || got.Error == "" {
		t.Fatalf("a missing folder: %+v", got)
	}
}
