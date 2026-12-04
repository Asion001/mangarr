package envcfg

import (
	"context"
	"fmt"
	"path/filepath"
	"strings"
	"time"

	"github.com/uptrace/bun"

	"github.com/Asion001/mangarr/internal/db"
	"github.com/Asion001/mangarr/internal/model"
)

// ManagedEnv marks rows created from environment variables.
const ManagedEnv = "env"

type rootFolder struct{ storage, path, lang string }

// parseRootFolders reads "path|lang" entries; "storage:path|lang" puts the
// folder on a named storage, its path relative to the storage's root.
func parseRootFolders(v string) ([]rootFolder, error) {
	var out []rootFolder
	for _, part := range splitList(v) {
		p, lang, _ := strings.Cut(part, "|")
		p = strings.TrimSpace(p)
		storage := ""
		if name, rest, ok := strings.Cut(p, ":"); ok && name != "" && !strings.ContainsAny(name, `/\`) {
			storage, p = strings.TrimSpace(name), strings.TrimSpace(rest)
		}
		if storage == "" {
			p = filepath.Clean(p)
			if !filepath.IsAbs(p) {
				return nil, fmt.Errorf("%s: %q is not an absolute path (or storage:path)", RootFoldersVar, p)
			}
		}
		out = append(out, rootFolder{storage, p, strings.TrimSpace(lang)})
	}
	return out, nil
}

// ResolveStorage turns a folder on a named storage into the path the
// server keeps it at and the storage's id.
type ResolveStorage func(ctx context.Context, storage, path string) (string, int64, error)

// SyncRootFolders creates the root folders listed in MANGARR_ROOT_FOLDERS and
// marks them managed. Folders removed from the variable become editable again.
func SyncRootFolders(ctx context.Context, d *db.DB, env map[string]string, resolve ResolveStorage) error {
	v, set := env[RootFoldersVar]
	var folders []rootFolder
	if set {
		var err error
		if folders, err = parseRootFolders(v); err != nil {
			return err
		}
	}
	storageOf := map[string]int64{}
	for i, f := range folders {
		if f.storage == "" {
			continue
		}
		if resolve == nil {
			return fmt.Errorf("%s: %q names a storage, which isn't available here", RootFoldersVar, f.storage+":"+f.path)
		}
		abs, id, err := resolve(ctx, f.storage, f.path)
		if err != nil {
			return fmt.Errorf("%s: %s:%s: %w", RootFoldersVar, f.storage, f.path, err)
		}
		folders[i].path = abs
		storageOf[abs] = id
	}
	return d.RunInTx(ctx, nil, func(ctx context.Context, tx bun.Tx) error {
		keep := []string{}
		for _, f := range folders {
			var rf model.RootFolder
			err := tx.NewSelect().Model(&rf).Where("path = ?", f.path).Limit(1).Scan(ctx)
			if err != nil {
				rf = model.RootFolder{Path: f.path, Languages: []string{}, ManagedBy: ManagedEnv, CreatedAt: time.Now().UTC()}
				rf.SetLanguages(f.lang)
				if id, ok := storageOf[f.path]; ok {
					rf.StorageID = &id
				}
				if _, err := tx.NewInsert().Model(&rf).Exec(ctx); err != nil {
					return fmt.Errorf("root folder %s: %w", f.path, err)
				}
			} else {
				q := tx.NewUpdate().Model(&rf).Set("managed_by = ?", ManagedEnv).WherePK()
				if id, ok := storageOf[f.path]; ok && rf.StorageID == nil {
					q = q.Set("storage_id = ?", id)
				}
				if rf.SetLanguages(f.lang) {
					q = q.Set("languages = ?", rf.Languages).Set("language_folders = ?", rf.LanguageFolders)
				}
				if _, err := q.Exec(ctx); err != nil {
					return err
				}
			}
			keep = append(keep, f.path)
		}
		q := tx.NewUpdate().Model((*model.RootFolder)(nil)).Set("managed_by = ''").Where("managed_by = ?", ManagedEnv)
		if len(keep) > 0 {
			q = q.Where("path NOT IN (?)", bun.List(keep))
		}
		_, err := q.Exec(ctx)
		return err
	})
}
