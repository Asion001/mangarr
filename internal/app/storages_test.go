package app_test

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/Asion001/mangarr/internal/dbtest"
	"github.com/Asion001/mangarr/internal/libfs"
	"github.com/Asion001/mangarr/internal/libfs/libfstest"
	"github.com/Asion001/mangarr/internal/model"
	"github.com/Asion001/mangarr/internal/storage"
)

// TestMoveRootFolderBetweenStorages moves a root folder from the disk to a
// saved S3 storage and back: its series are copied over, then removed from
// where they were, and the folder reads from its new storage.
func TestMoveRootFolderBetweenStorages(t *testing.T) {
	dsn := dbtest.DSNs(t)["sqlite"]
	e := newTestApp(t, dsn)
	t.Cleanup(func() { libfs.Use(nil) })
	fake := libfstest.NewServer(t)
	cfg := fake.Config(t)
	st, err := e.App.Storages.Create(e.Ctx, storage.Input{Name: "Bucket", Endpoint: cfg.Endpoint, Bucket: cfg.Bucket, Region: cfg.Region,
		Prefix: "library", AccessKey: cfg.AccessKey, SecretKey: cfg.SecretKey, PathStyle: true})
	if err != nil {
		t.Fatal(err)
	}

	now := time.Now().UTC()
	ser := &model.Series{Title: "Mover", SortTitle: "Mover", Status: model.StatusOngoing, RootFolderID: e.RFID, ProfileID: 1,
		Path: "Mover", Language: "en", Tags: []int64{}, AddedAt: now, UpdatedAt: now}
	if _, err := e.App.DB.NewInsert().Model(ser).Exec(e.Ctx); err != nil {
		t.Fatal(err)
	}
	onDisk := filepath.Join(e.Root, "Mover", "Chapter 1.cbz")
	if err := os.MkdirAll(filepath.Dir(onDisk), 0o775); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(onDisk, []byte("pages"), 0o664); err != nil {
		t.Fatal(err)
	}

	e.runCommand(t, "MoveRootFolder", map[string]any{"rootFolderId": e.RFID, "path": e.Root, "moveFiles": true, "storageId": st.ID})
	var rf model.RootFolder
	_ = e.App.DB.NewSelect().Model(&rf).Where("id = ?", e.RFID).Scan(e.Ctx)
	if rf.StorageID == nil || *rf.StorageID != st.ID {
		t.Fatalf("storage not recorded: %v", rf.StorageID)
	}
	if _, err := os.Stat(onDisk); !os.IsNotExist(err) {
		t.Fatalf("the disk copy should be gone: %v", err)
	}
	keys := strings.Join(fake.Keys(), " ")
	if !strings.Contains(keys, "library/") || !strings.Contains(keys, "Chapter 1.cbz") {
		t.Fatalf("not in the bucket: %s", keys)
	}
	if libfs.IsLocal(e.Root) {
		t.Fatal("the folder should be read from the bucket now")
	}
	if b, err := libfs.ReadFile(onDisk); err != nil || string(b) != "pages" {
		t.Fatalf("read through the bucket: %q %v", b, err)
	}
	// a storage in use can't be removed
	if err := e.App.Storages.Delete(e.Ctx, st.ID); err == nil {
		t.Fatal("removed a storage a root folder is on")
	}

	// and back to the disk
	e.runCommand(t, "MoveRootFolder", map[string]any{"rootFolderId": e.RFID, "path": e.Root, "moveFiles": true, "storageId": 0})
	if b, err := os.ReadFile(onDisk); err != nil || string(b) != "pages" {
		t.Fatalf("back on the disk: %q %v", b, err)
	}
	if k := fake.Keys(); len(k) != 0 {
		t.Fatalf("left in the bucket: %v", k)
	}
	if !libfs.IsLocal(e.Root) {
		t.Fatal("the folder should be on the disk again")
	}
	if err := e.App.Storages.Delete(e.Ctx, st.ID); err != nil {
		t.Fatal(err)
	}
}
