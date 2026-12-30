// Package storage keeps the storages root folders are kept on: folders on
// this server ("local", each with its own root, e.g. an HDD or SSD mount)
// and S3-compatible buckets, one of them the primary. It mounts each root
// folder on its storage (see libfs).
package storage

import (
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"fmt"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/uptrace/bun"

	"github.com/Asion001/mangarr/internal/db"
	"github.com/Asion001/mangarr/internal/fsutil"
	"github.com/Asion001/mangarr/internal/libfs"
	"github.com/Asion001/mangarr/internal/model"
	"github.com/Asion001/mangarr/internal/settings"
)

// ErrInUse is returned when removing a storage that root folders use.
var ErrInUse = errors.New("root folders are kept on this storage; move them first")

// ErrNotFound is returned for a storage that doesn't exist.
var ErrNotFound = errors.New("storage not found")

// ErrLocked is returned for a change to storages while they are set by
// MANGARR_STORAGE_LOCKED or storage.json.
var ErrLocked = errors.New("storage settings are locked: they come from storage.json and the environment")

// ErrPrimary is returned when removing the primary storage.
var ErrPrimary = errors.New("this is the primary storage: make another storage the primary first")

// DiskName is the name of the local storage made for the folders that were
// on this server's disk before storages had kinds.
const DiskName = "This server's disk"

// Input is what an admin enters for a storage. An empty SecretKey on an
// update keeps the stored one.
type Input struct {
	Name string `json:"name" minLength:"1" maxLength:"100"`
	// Kind is "local" or "s3" (empty: s3). It can't change once saved.
	Kind string `json:"kind,omitempty" enum:",local,s3"`
	// Root is a local storage's folder on this server.
	Root           string `json:"root,omitempty" doc:"A local storage's folder, e.g. /mnt/hdd"`
	Endpoint       string `json:"endpoint,omitempty" doc:"Service URL; empty for AWS"`
	PublicEndpoint string `json:"publicEndpoint,omitempty" doc:"The service's URL as reading apps reach it (Endpoint when empty)"`
	Region         string `json:"region,omitempty"`
	Bucket         string `json:"bucket,omitempty"`
	Prefix         string `json:"prefix,omitempty"`
	AccessKey      string `json:"accessKey,omitempty"`
	SecretKey      string `json:"secretKey,omitempty" doc:"Write-only; empty keeps the stored one"`
	PathStyle      bool   `json:"pathStyle,omitempty"`
}

// Service keeps the storages and the connections to them.
type Service struct {
	db       *db.DB
	settings *settings.Store
	// TempDir holds files being uploaded.
	TempDir string
	// Locked refuses every change to storages and to which storage a root
	// folder is on (MANGARR_STORAGE_LOCKED).
	Locked bool

	mu    sync.Mutex
	conns map[int64]*libfs.S3
}

func New(d *db.DB, st *settings.Store, tempDir string) *Service {
	return &Service{db: d, settings: st, TempDir: tempDir, conns: map[int64]*libfs.S3{}}
}

// List returns the storages, the primary first, then by name.
func (s *Service) List(ctx context.Context) ([]model.Storage, error) {
	out := []model.Storage{}
	err := s.db.NewSelect().Model(&out).OrderExpr("is_primary DESC, name").Scan(ctx)
	return out, err
}

// Get loads one storage.
func (s *Service) Get(ctx context.Context, id int64) (*model.Storage, error) {
	var st model.Storage
	if err := s.db.NewSelect().Model(&st).Where("id = ?", id).Scan(ctx); err != nil {
		return nil, fmt.Errorf("%w: %d", ErrNotFound, id)
	}
	return &st, nil
}

// ByName loads a storage by its name.
func (s *Service) ByName(ctx context.Context, name string) (*model.Storage, error) {
	var st model.Storage
	if err := s.db.NewSelect().Model(&st).Where("name = ?", name).Limit(1).Scan(ctx); err != nil {
		return nil, fmt.Errorf("%w: %q", ErrNotFound, name)
	}
	return &st, nil
}

// Primary is the primary storage.
func (s *Service) Primary(ctx context.Context) (*model.Storage, error) {
	var st model.Storage
	if err := s.db.NewSelect().Model(&st).Where("is_primary = ?", true).OrderExpr("id").Limit(1).Scan(ctx); err != nil {
		return nil, fmt.Errorf("%w: no primary storage", ErrNotFound)
	}
	return &st, nil
}

// Of is the storage a root folder is on (nil id: the primary).
func (s *Service) Of(ctx context.Context, id *int64) (*model.Storage, error) {
	if id == nil {
		return s.Primary(ctx)
	}
	return s.Get(ctx, *id)
}

// UsedBy counts the root folders on each storage.
func (s *Service) UsedBy(ctx context.Context) (map[int64]int, error) {
	var rows []struct {
		StorageID int64 `bun:"storage_id"`
		N         int   `bun:"n"`
	}
	err := s.db.NewSelect().Model((*model.RootFolder)(nil)).ColumnExpr("storage_id, COUNT(*) AS n").
		Where("storage_id IS NOT NULL").GroupExpr("storage_id").Scan(ctx, &rows)
	out := map[int64]int{}
	for _, r := range rows {
		out[r.StorageID] = r.N
	}
	return out, err
}

func (in *Input) clean() error {
	in.Name = strings.TrimSpace(in.Name)
	in.Kind = strings.ToLower(strings.TrimSpace(in.Kind))
	if in.Kind == "" {
		in.Kind = model.StorageS3
	}
	if in.Name == "" {
		return errors.New("a storage needs a name")
	}
	switch in.Kind {
	case model.StorageLocal:
		in.Root = strings.TrimSpace(in.Root)
		if in.Root == "" || !filepath.IsAbs(in.Root) {
			return errors.New("a local storage needs its folder as an absolute path, e.g. /mnt/hdd")
		}
		in.Root = filepath.Clean(in.Root)
		return nil
	case model.StorageS3:
	default:
		return fmt.Errorf("unknown storage kind %q (local or s3)", in.Kind)
	}
	in.Endpoint = strings.TrimRight(strings.TrimSpace(in.Endpoint), "/")
	in.PublicEndpoint = strings.TrimRight(strings.TrimSpace(in.PublicEndpoint), "/")
	in.Region = strings.TrimSpace(in.Region)
	in.Bucket = strings.TrimSpace(in.Bucket)
	in.Prefix = strings.Trim(strings.TrimSpace(in.Prefix), "/")
	in.AccessKey = strings.TrimSpace(in.AccessKey)
	if in.Region == "" {
		in.Region = "us-east-1"
	}
	switch {
	case in.Bucket == "":
		return errors.New("a storage needs a bucket")
	case in.AccessKey == "":
		return errors.New("a storage needs an access key")
	}
	for _, u := range []string{in.Endpoint, in.PublicEndpoint} {
		if u != "" && !strings.HasPrefix(u, "http://") && !strings.HasPrefix(u, "https://") {
			return fmt.Errorf("%s: use an http:// or https:// address", u)
		}
	}
	return nil
}

// Config is how to reach a bucket from what was entered; root is the path
// its keys are counted from.
func (s *Service) Config(in Input, root string) libfs.S3Config {
	return libfs.S3Config{Endpoint: in.Endpoint, Bucket: in.Bucket, Region: in.Region, Prefix: in.Prefix,
		AccessKey: in.AccessKey, SecretKey: in.SecretKey, PathStyle: in.PathStyle, TempDir: s.TempDir,
		PublicEndpoint: in.PublicEndpoint, Root: root}
}

// inputOf is what a saved storage was entered as (without its secret).
func inputOf(st *model.Storage) Input {
	return Input{Name: st.Name, Kind: st.Kind, Root: st.Root, Endpoint: st.Endpoint, PublicEndpoint: st.PublicEndpoint, Region: st.Region,
		Bucket: st.Bucket, Prefix: st.Prefix, AccessKey: st.AccessKey, PathStyle: st.PathStyle}
}

// localWritable checks that a local storage can be written: in the library
// folders kept on it (id, 0 for a new storage), or in its own folder when it
// has none. The whole disk (/) is only where paths start: nothing is written
// there, and in a container nobody can.
func (s *Service) localWritable(ctx context.Context, id int64, root string) error {
	var folders []string
	if id != 0 {
		if err := s.db.NewSelect().Model((*model.RootFolder)(nil)).Column("path").Where("storage_id = ?", id).Order("path").Scan(ctx, &folders); err != nil {
			return err
		}
	}
	for _, dir := range folders {
		if err := fsutil.Writable(dir); err != nil {
			return err
		}
	}
	if len(folders) > 0 || root == "/" {
		return nil
	}
	return fsutil.Writable(root)
}

// try checks that a storage (id, 0 for a new one) can be used: its folders
// written, or its bucket listed, written and read.
func (s *Service) try(ctx context.Context, id int64, in Input) error {
	if in.Kind == model.StorageLocal {
		return s.localWritable(ctx, id, in.Root)
	}
	if in.SecretKey == "" {
		return errors.New("a storage needs a secret key")
	}
	return probe(ctx, s.Config(in, "/"))
}

// Test checks what was entered for a storage (filling an empty secret
// from the stored storage id, when given).
func (s *Service) Test(ctx context.Context, id int64, in Input) error {
	if err := in.clean(); err != nil {
		return err
	}
	if in.Kind == model.StorageS3 && in.SecretKey == "" && id != 0 {
		st, err := s.Get(ctx, id)
		if err != nil {
			return err
		}
		if in.SecretKey, err = s.open(ctx, st.SecretKeyEnc); err != nil {
			return err
		}
	}
	return s.try(ctx, id, in)
}

func probe(ctx context.Context, cfg libfs.S3Config) error {
	fs, err := libfs.NewS3(cfg)
	if err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()
	return fs.Probe(ctx)
}

// Check tries a saved storage.
func (s *Service) Check(ctx context.Context, id int64) error {
	st, err := s.Get(ctx, id)
	if err != nil {
		return err
	}
	if st.Kind == model.StorageLocal {
		return s.localWritable(ctx, id, st.Root)
	}
	fs, err := s.backend(ctx, id)
	if err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()
	return fs.Probe(ctx)
}

// Create saves a new storage after checking that it works. A bucket's keys
// start at its own root (/.storage/<id>), so two buckets never mix.
func (s *Service) Create(ctx context.Context, in Input) (*model.Storage, error) {
	if s.Locked {
		return nil, ErrLocked
	}
	return s.create(ctx, in, "", "")
}

func (s *Service) create(ctx context.Context, in Input, root, managedBy string) (*model.Storage, error) {
	if err := in.clean(); err != nil {
		return nil, err
	}
	if err := s.try(ctx, 0, in); err != nil {
		return nil, fmt.Errorf("can't use the storage: %w", err)
	}
	sealed := ""
	if in.Kind == model.StorageS3 {
		var err error
		if sealed, err = s.seal(ctx, in.SecretKey); err != nil {
			return nil, err
		}
	}
	now := time.Now().UTC()
	st := &model.Storage{CreatedAt: now, ManagedBy: managedBy}
	fill(st, in, sealed, now)
	if in.Kind == model.StorageS3 {
		st.Root = root
	}
	if st.Root == "" {
		st.Root = "/"
	}
	n, err := s.db.NewSelect().Model((*model.Storage)(nil)).Where("is_primary = ?", true).Count(ctx)
	if err != nil {
		return nil, err
	}
	st.Primary = n == 0
	if _, err := s.db.NewInsert().Model(st).Exec(ctx); err != nil {
		return nil, fmt.Errorf("a storage named %q already exists", in.Name)
	}
	if in.Kind == model.StorageS3 && root == "" {
		st.Root = fmt.Sprintf("/.storage/%d", st.ID)
		if _, err := s.db.NewUpdate().Model(st).Column("root").WherePK().Exec(ctx); err != nil {
			return nil, err
		}
	}
	return st, nil
}

func fill(st *model.Storage, in Input, sealed string, now time.Time) {
	st.Name, st.Kind, st.Endpoint, st.PublicEndpoint, st.Region = in.Name, in.Kind, in.Endpoint, in.PublicEndpoint, in.Region
	st.Bucket, st.Prefix, st.AccessKey, st.PathStyle = in.Bucket, in.Prefix, in.AccessKey, in.PathStyle
	st.SecretKeyEnc, st.UpdatedAt = sealed, now
	if in.Kind == model.StorageLocal {
		st.Root = in.Root
	}
}

// Update changes a storage after checking that it works, and remounts the
// root folders on it.
func (s *Service) Update(ctx context.Context, id int64, in Input) (*model.Storage, error) {
	if s.Locked {
		return nil, ErrLocked
	}
	st, err := s.Get(ctx, id)
	if err != nil {
		return nil, err
	}
	if st.ManagedBy != "" {
		return nil, ErrLocked
	}
	return s.update(ctx, st, in)
}

func (s *Service) update(ctx context.Context, st *model.Storage, in Input) (*model.Storage, error) {
	if in.Kind == "" {
		in.Kind = st.Kind
	}
	if err := in.clean(); err != nil {
		return nil, err
	}
	if in.Kind != st.Kind {
		return nil, errors.New("a storage's kind can't change")
	}
	if in.Kind == model.StorageLocal && in.Root != st.Root {
		n, err := s.db.NewSelect().Model((*model.RootFolder)(nil)).Where("storage_id = ?", st.ID).Count(ctx)
		if err != nil {
			return nil, err
		}
		if n > 0 {
			return nil, errors.New("root folders are on this storage: its folder can't change; move them first")
		}
	}
	sealed := st.SecretKeyEnc
	if in.Kind == model.StorageS3 {
		var err error
		if in.SecretKey == "" {
			if in.SecretKey, err = s.open(ctx, st.SecretKeyEnc); err != nil {
				return nil, err
			}
		} else if sealed, err = s.seal(ctx, in.SecretKey); err != nil {
			return nil, err
		}
	}
	if err := s.try(ctx, st.ID, in); err != nil {
		return nil, fmt.Errorf("can't use the storage: %w", err)
	}
	fill(st, in, sealed, time.Now().UTC())
	if _, err := s.db.NewUpdate().Model(st).WherePK().Exec(ctx); err != nil {
		return nil, fmt.Errorf("a storage named %q already exists", in.Name)
	}
	s.mu.Lock()
	delete(s.conns, st.ID)
	s.mu.Unlock()
	return st, s.MountAll(ctx)
}

// SetPrimary makes a storage the primary. Nothing moves.
func (s *Service) SetPrimary(ctx context.Context, id int64) error {
	if s.Locked {
		return ErrLocked
	}
	return s.setPrimary(ctx, id)
}

func (s *Service) setPrimary(ctx context.Context, id int64) error {
	if _, err := s.Get(ctx, id); err != nil {
		return err
	}
	return s.db.RunInTx(ctx, nil, func(ctx context.Context, tx bun.Tx) error {
		if _, err := tx.NewUpdate().Model((*model.Storage)(nil)).Set("is_primary = ?", false).Where("id <> ?", id).Exec(ctx); err != nil {
			return err
		}
		_, err := tx.NewUpdate().Model((*model.Storage)(nil)).Set("is_primary = ?", true).Where("id = ?", id).Exec(ctx)
		return err
	})
}

// Delete removes a storage no root folder uses. A bucket's objects are
// left alone.
func (s *Service) Delete(ctx context.Context, id int64) error {
	if s.Locked {
		return ErrLocked
	}
	st, err := s.Get(ctx, id)
	if err != nil {
		return err
	}
	if st.ManagedBy != "" {
		return ErrLocked
	}
	return s.delete(ctx, st)
}

func (s *Service) delete(ctx context.Context, st *model.Storage) error {
	if st.Primary {
		return ErrPrimary
	}
	n, err := s.db.NewSelect().Model((*model.RootFolder)(nil)).Where("storage_id = ?", st.ID).Count(ctx)
	if err != nil {
		return err
	}
	if n > 0 {
		return ErrInUse
	}
	if _, err := s.db.NewDelete().Model((*model.Storage)(nil)).Where("id = ?", st.ID).Exec(ctx); err != nil {
		return err
	}
	s.mu.Lock()
	delete(s.conns, st.ID)
	s.mu.Unlock()
	return nil
}

// backend is the connection to a bucket.
func (s *Service) backend(ctx context.Context, id int64) (*libfs.S3, error) {
	s.mu.Lock()
	fs, ok := s.conns[id]
	s.mu.Unlock()
	if ok {
		return fs, nil
	}
	st, err := s.Get(ctx, id)
	if err != nil {
		return nil, err
	}
	if st.Kind != model.StorageS3 {
		return nil, fmt.Errorf("storage %s is not a bucket", st.Name)
	}
	secret, err := s.open(ctx, st.SecretKeyEnc)
	if err != nil {
		return nil, fmt.Errorf("storage %s: the secret key can't be read: %w", st.Name, err)
	}
	in := inputOf(st)
	in.SecretKey = secret
	fs, err = libfs.NewS3(s.Config(in, st.Root))
	if err != nil {
		return nil, err
	}
	s.mu.Lock()
	if have, ok := s.conns[id]; ok {
		fs = have
	} else {
		s.conns[id] = fs
	}
	s.mu.Unlock()
	return fs, nil
}

// Backend is what keeps the files of a storage (nil: the primary).
func (s *Service) Backend(ctx context.Context, id *int64) (libfs.FS, error) {
	st, err := s.Of(ctx, id)
	if err != nil {
		if id == nil {
			return libfs.Local{}, nil // no storages yet (before Ensure)
		}
		return nil, err
	}
	if st.Kind == model.StorageLocal {
		return libfs.Local{}, nil
	}
	return s.backend(ctx, st.ID)
}

// Resolve turns a root folder's path on a storage (nil: the primary) into
// the path the server keeps it at: relative paths start at the storage's
// root; an absolute one must be inside it. It also returns the storage.
func (s *Service) Resolve(ctx context.Context, id *int64, path string) (string, *model.Storage, error) {
	st, err := s.Of(ctx, id)
	if err != nil {
		return "", nil, err
	}
	path = strings.TrimSpace(path)
	if path == "" {
		return "", nil, errors.New("a root folder needs a path")
	}
	root := filepath.Clean(st.Root)
	var abs string
	switch {
	case filepath.IsAbs(path) && within(filepath.Clean(path), root):
		abs = filepath.Clean(path)
	case filepath.IsAbs(path) && st.Kind == model.StorageLocal:
		return "", nil, fmt.Errorf("%s is not inside the storage's folder %s", path, root)
	default:
		abs = filepath.Join(root, strings.TrimLeft(path, "/"))
	}
	if abs == root && root != "/" && st.Kind == model.StorageS3 {
		return "", nil, errors.New("give the root folder a path inside the bucket, e.g. manga")
	}
	return abs, st, nil
}

// Relative is a root folder's path within its storage.
func Relative(st *model.Storage, path string) string {
	root := filepath.Clean(st.Root)
	p := filepath.Clean(path)
	if !within(p, root) {
		return p
	}
	rel := strings.TrimPrefix(strings.TrimPrefix(p, root), "/")
	if rel == "" {
		return "."
	}
	return rel
}

func within(p, dir string) bool {
	return p == dir || dir == "/" || strings.HasPrefix(p, dir+"/")
}

// Mount puts a root folder on its storage.
func (s *Service) Mount(ctx context.Context, rf *model.RootFolder) error {
	fs, err := s.Backend(ctx, rf.StorageID)
	if err != nil {
		return err
	}
	libfs.MountOn(rf.Path, fs)
	return nil
}

// MountAll puts every root folder on its storage. A storage that can't be
// set up leaves its folders unmounted (their files then can't be found,
// which is reported where they're used) rather than stopping the others.
func (s *Service) MountAll(ctx context.Context) error {
	var roots []model.RootFolder
	if err := s.db.NewSelect().Model(&roots).Scan(ctx); err != nil {
		return err
	}
	var errs []error
	for i := range roots {
		if err := s.Mount(ctx, &roots[i]); err != nil {
			errs = append(errs, fmt.Errorf("%s: %w", roots[i].Path, err))
		}
	}
	return errors.Join(errs...)
}

// key is the secret-key encryption key, from the instance secret.
func (s *Service) key(ctx context.Context) ([]byte, error) {
	g, err := s.settings.General(ctx)
	if err != nil {
		return nil, err
	}
	if g.SessionSecret == "" {
		return nil, errors.New("the instance secret isn't set")
	}
	sum := sha256.Sum256([]byte("storage-secret-key:" + g.SessionSecret))
	return sum[:], nil
}

func (s *Service) gcm(ctx context.Context) (cipher.AEAD, error) {
	key, err := s.key(ctx)
	if err != nil {
		return nil, err
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	return cipher.NewGCM(block)
}

// seal encrypts a secret (AES-GCM; base64 of nonce and ciphertext).
func (s *Service) seal(ctx context.Context, plain string) (string, error) {
	gcm, err := s.gcm(ctx)
	if err != nil {
		return "", err
	}
	nonce := make([]byte, gcm.NonceSize())
	if _, err := rand.Read(nonce); err != nil {
		return "", err
	}
	return base64.RawStdEncoding.EncodeToString(gcm.Seal(nonce, nonce, []byte(plain), nil)), nil
}

func (s *Service) open(ctx context.Context, sealed string) (string, error) {
	gcm, err := s.gcm(ctx)
	if err != nil {
		return "", err
	}
	raw, err := base64.RawStdEncoding.DecodeString(sealed)
	if err != nil {
		return "", err
	}
	if len(raw) < gcm.NonceSize() {
		return "", errors.New("sealed secret too short")
	}
	plain, err := gcm.Open(nil, raw[:gcm.NonceSize()], raw[gcm.NonceSize():], nil)
	return string(plain), err
}
