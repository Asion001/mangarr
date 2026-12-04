package storage

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"log/slog"
	"os"
	"regexp"
	"strings"
	"time"

	"github.com/uptrace/bun"

	"github.com/Asion001/mangarr/internal/model"
)

// ManagedFile marks storages and root folders that come from storage.json.
const ManagedFile = "file"

// File is storage.json: storages, the primary one and root folders, applied
// at every start. Entries may carry fields this version doesn't know; they
// are ignored.
type File struct {
	// Primary names the primary storage.
	Primary  string        `json:"primary"`
	Storages []FileStorage `json:"storages"`
	// RootFolders are put on their storages (created when missing).
	RootFolders []FileRootFolder `json:"rootFolders"`
}

// FileStorage is one storage in storage.json.
type FileStorage struct {
	Name string `json:"name"`
	// Type is "local" or "s3".
	Type string `json:"type"`
	// Path is a local storage's folder.
	Path            string `json:"path"`
	Endpoint        string `json:"endpoint"`
	PublicEndpoint  string `json:"publicEndpoint"`
	Region          string `json:"region"`
	Bucket          string `json:"bucket"`
	Prefix          string `json:"prefix"`
	AccessKeyID     string `json:"accessKeyId"`
	SecretAccessKey string `json:"secretAccessKey"`
	// PathStyle defaults to true.
	PathStyle *bool `json:"pathStyle"`
}

// FileRootFolder is one root folder in storage.json; its path is relative
// to its storage (an absolute path must be inside it).
type FileRootFolder struct {
	Storage string `json:"storage"`
	Path    string `json:"path"`
	// Name is the library's name (empty: kept, or the folder's name).
	Name string `json:"name,omitempty"`
	// Language is the short form: a code, "en,ru", or "*" for any language
	// with a subfolder per language.
	Language string `json:"language,omitempty"`
	// Languages and LanguageFolders say the same in full; given, they win.
	Languages       []string `json:"languages,omitempty"`
	LanguageFolders *bool    `json:"languageFolders,omitempty"`
}

var envRef = regexp.MustCompile(`\$\{([A-Za-z_][A-Za-z0-9_]*)\}`)

// ReadFile reads storage.json; ${VAR} anywhere in it is replaced by that
// environment variable (an unset one is an error), so secrets can stay in
// the environment. A missing file is (nil, nil).
func ReadFile(path string) (*File, error) {
	raw, err := os.ReadFile(path)
	if errors.Is(err, fs.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	var missing []string
	raw = envRef.ReplaceAllFunc(raw, func(m []byte) []byte {
		name := string(envRef.FindSubmatch(m)[1])
		v, ok := os.LookupEnv(name)
		if !ok {
			missing = append(missing, name)
			return m
		}
		quoted, _ := json.Marshal(v)
		return quoted[1 : len(quoted)-1] // the value as it goes inside a JSON string
	})
	if len(missing) > 0 {
		return nil, fmt.Errorf("%s: unset variables %s", path, strings.Join(missing, ", "))
	}
	var f File
	dec := json.NewDecoder(bytes.NewReader(raw))
	if err := dec.Decode(&f); err != nil {
		return nil, fmt.Errorf("%s: %w", path, err)
	}
	names := map[string]bool{}
	for _, st := range f.Storages {
		if strings.TrimSpace(st.Name) == "" {
			return nil, fmt.Errorf("%s: a storage without a name", path)
		}
		if names[st.Name] {
			return nil, fmt.Errorf("%s: two storages named %q", path, st.Name)
		}
		names[st.Name] = true
	}
	if f.Primary != "" && !names[f.Primary] {
		return nil, fmt.Errorf("%s: the primary storage %q isn't in the file", path, f.Primary)
	}
	for _, rf := range f.RootFolders {
		if !names[rf.Storage] {
			return nil, fmt.Errorf("%s: root folder %q is on storage %q, which isn't in the file", path, rf.Path, rf.Storage)
		}
	}
	return &f, nil
}

func (fs FileStorage) input() Input {
	in := Input{Name: strings.TrimSpace(fs.Name), Kind: strings.ToLower(fs.Type), Root: fs.Path, Endpoint: fs.Endpoint, PublicEndpoint: fs.PublicEndpoint,
		Region: fs.Region, Bucket: fs.Bucket, Prefix: fs.Prefix, AccessKey: fs.AccessKeyID, SecretKey: fs.SecretAccessKey, PathStyle: true}
	if fs.PathStyle != nil {
		in.PathStyle = *fs.PathStyle
	}
	return in
}

// ApplyFile applies storage.json at path: its storages are created or
// updated and marked as coming from the file, the primary set, its root
// folders created or put on their storages. Storages and root folders no
// longer in the file stay, editable again. A missing file only does that.
func (s *Service) ApplyFile(ctx context.Context, path string, log *slog.Logger) error {
	f, err := ReadFile(path)
	if err != nil {
		return err
	}
	if f == nil {
		f = &File{}
	}
	keep := map[int64]bool{}
	for _, fst := range f.Storages {
		in := fst.input()
		var have model.Storage
		err := s.db.NewSelect().Model(&have).Where("name = ?", in.Name).Limit(1).Scan(ctx)
		var st *model.Storage
		switch {
		case err != nil:
			st, err = s.create(ctx, in, "", ManagedFile)
		case have.Kind != in.Kind && in.Kind != "":
			err = fmt.Errorf("storage %q is %s here and %s in the file", in.Name, have.Kind, in.Kind)
		case sameStorage(&have, in):
			st = &have
		default:
			st, err = s.update(ctx, &have, in)
		}
		if err != nil {
			return fmt.Errorf("storage.json: %s: %w", in.Name, err)
		}
		keep[st.ID] = true
		if st.ManagedBy != ManagedFile {
			if _, err := s.db.NewUpdate().Model((*model.Storage)(nil)).Set("managed_by = ?", ManagedFile).Where("id = ?", st.ID).Exec(ctx); err != nil {
				return err
			}
		}
	}
	q := s.db.NewUpdate().Model((*model.Storage)(nil)).Set("managed_by = ''").Where("managed_by = ?", ManagedFile)
	if len(keep) > 0 {
		ids := make([]int64, 0, len(keep))
		for id := range keep {
			ids = append(ids, id)
		}
		q = q.Where("id NOT IN (?)", bun.List(ids))
	}
	if _, err := q.Exec(ctx); err != nil {
		return err
	}
	if f.Primary != "" {
		var st model.Storage
		if err := s.db.NewSelect().Model(&st).Where("name = ?", f.Primary).Limit(1).Scan(ctx); err != nil {
			return err
		}
		if !st.Primary {
			if err := s.setPrimary(ctx, st.ID); err != nil {
				return err
			}
		}
	}
	return s.applyRootFolders(ctx, f.RootFolders, log)
}

// sameStorage reports whether a saved storage already is what the file
// says (the secret key can't be compared: an S3 storage is updated when it
// changes anything else).
func sameStorage(st *model.Storage, in Input) bool {
	if err := in.clean(); err != nil {
		return false
	}
	if in.Kind == model.StorageLocal {
		return st.Root == in.Root
	}
	return st.Endpoint == in.Endpoint && st.PublicEndpoint == in.PublicEndpoint && st.Region == in.Region && st.Bucket == in.Bucket &&
		st.Prefix == in.Prefix && st.AccessKey == in.AccessKey && st.PathStyle == in.PathStyle
}

func (s *Service) applyRootFolders(ctx context.Context, list []FileRootFolder, log *slog.Logger) error {
	keep := []int64{}
	for _, frf := range list {
		var st model.Storage
		if err := s.db.NewSelect().Model(&st).Where("name = ?", frf.Storage).Limit(1).Scan(ctx); err != nil {
			return fmt.Errorf("storage.json: root folder %q: storage %q: %w", frf.Path, frf.Storage, err)
		}
		abs, _, err := s.Resolve(ctx, &st.ID, frf.Path)
		if err != nil {
			return fmt.Errorf("storage.json: root folder %q: %w", frf.Path, err)
		}
		var rf model.RootFolder
		if err := s.db.NewSelect().Model(&rf).Where("path = ?", abs).Limit(1).Scan(ctx); err != nil {
			rf = model.RootFolder{Path: abs, Name: frf.Name, Languages: []string{}, StorageID: &st.ID, ManagedBy: ManagedFile, CreatedAt: time.Now().UTC()}
			rf.SetLanguages(frf.Language)
			if frf.Languages != nil {
				rf.Languages = frf.Languages
			}
			if frf.LanguageFolders != nil {
				rf.LanguageFolders = *frf.LanguageFolders
			}
			if _, err := s.db.NewInsert().Model(&rf).Exec(ctx); err != nil {
				return fmt.Errorf("storage.json: root folder %q: %w", frf.Path, err)
			}
			keep = append(keep, rf.ID)
			continue
		}
		keep = append(keep, rf.ID)
		cols := []string{"managed_by"}
		rf.ManagedBy = ManagedFile
		if rf.SetLanguages(frf.Language) {
			cols = append(cols, "languages", "language_folders")
		}
		if frf.Languages != nil {
			rf.Languages = frf.Languages
			cols = append(cols, "languages")
		}
		if frf.LanguageFolders != nil {
			rf.LanguageFolders = *frf.LanguageFolders
			cols = append(cols, "language_folders")
		}
		if frf.Name != "" && frf.Name != rf.Name {
			rf.Name = frf.Name
			cols = append(cols, "name")
		}
		if rf.StorageID == nil || *rf.StorageID != st.ID {
			n, err := s.db.NewSelect().Model((*model.Series)(nil)).Where("root_folder_id = ?", rf.ID).Count(ctx)
			if err != nil {
				return err
			}
			if n > 0 {
				// its files are elsewhere: they don't move by themselves
				log.Warn("storage.json puts a root folder with series on another storage; it stays where its files are until they are moved", "path", abs, "storage", st.Name)
			} else {
				rf.StorageID = &st.ID
				cols = append(cols, "storage_id")
			}
		}
		if _, err := s.db.NewUpdate().Model(&rf).Column(cols...).WherePK().Exec(ctx); err != nil {
			return err
		}
	}
	q := s.db.NewUpdate().Model((*model.RootFolder)(nil)).Set("managed_by = ''").Where("managed_by = ?", ManagedFile)
	if len(keep) > 0 {
		q = q.Where("id NOT IN (?)", bun.List(keep))
	}
	_, err := q.Exec(ctx)
	return err
}
