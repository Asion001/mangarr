// Package storage keeps the S3-compatible storages that root folders can
// be kept on, and mounts each root folder on its own (see libfs). A root
// folder without a storage stays on the default: the local disk, or the
// bucket set with the MANGARR_S3_* variables.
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
	"strings"
	"sync"
	"time"

	"github.com/Asion001/mangarr/internal/db"
	"github.com/Asion001/mangarr/internal/libfs"
	"github.com/Asion001/mangarr/internal/model"
	"github.com/Asion001/mangarr/internal/settings"
)

// ErrInUse is returned when removing a storage that root folders use.
var ErrInUse = errors.New("root folders are kept on this storage; move them first")

// ErrNotFound is returned for a storage that doesn't exist.
var ErrNotFound = errors.New("storage not found")

// Input is what an admin enters for a storage. An empty SecretKey on an
// update keeps the stored one.
type Input struct {
	Name           string `json:"name" minLength:"1" maxLength:"100"`
	Endpoint       string `json:"endpoint" doc:"Service URL; empty for AWS"`
	PublicEndpoint string `json:"publicEndpoint" doc:"The service's URL as reading apps reach it (Endpoint when empty)"`
	Region         string `json:"region"`
	Bucket         string `json:"bucket" minLength:"1"`
	Prefix         string `json:"prefix"`
	AccessKey      string `json:"accessKey" minLength:"1"`
	SecretKey      string `json:"secretKey,omitempty" doc:"Write-only; empty keeps the stored one"`
	PathStyle      bool   `json:"pathStyle"`
}

// Service keeps the saved storages and the connections to them.
type Service struct {
	db       *db.DB
	settings *settings.Store
	// TempDir holds files being uploaded.
	TempDir string
	// Default is the bucket from the MANGARR_S3_* variables (nil: none),
	// which holds the root folders without a storage of their own.
	Default *libfs.S3

	mu    sync.Mutex
	conns map[int64]*libfs.S3
}

func New(d *db.DB, st *settings.Store, tempDir string) *Service {
	return &Service{db: d, settings: st, TempDir: tempDir, conns: map[int64]*libfs.S3{}}
}

// List returns the saved storages by name.
func (s *Service) List(ctx context.Context) ([]model.Storage, error) {
	out := []model.Storage{}
	err := s.db.NewSelect().Model(&out).Order("name").Scan(ctx)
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
	case in.Name == "":
		return errors.New("a storage needs a name")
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

// Config is how to reach a bucket from what was entered.
func (s *Service) Config(in Input) libfs.S3Config {
	return libfs.S3Config{Endpoint: in.Endpoint, Bucket: in.Bucket, Region: in.Region, Prefix: in.Prefix,
		AccessKey: in.AccessKey, SecretKey: in.SecretKey, PathStyle: in.PathStyle, TempDir: s.TempDir,
		PublicEndpoint: in.PublicEndpoint}
}

// Test connects to the bucket in (filling an empty secret from the stored
// storage id, when given) and checks it can be listed, written and read.
func (s *Service) Test(ctx context.Context, id int64, in Input) error {
	if err := in.clean(); err != nil {
		return err
	}
	if in.SecretKey == "" && id != 0 {
		st, err := s.Get(ctx, id)
		if err != nil {
			return err
		}
		if in.SecretKey, err = s.open(ctx, st.SecretKeyEnc); err != nil {
			return err
		}
	}
	if in.SecretKey == "" {
		return errors.New("a storage needs a secret key")
	}
	return probe(ctx, s.Config(in))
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

// Check probes a saved storage (0: the default bucket).
func (s *Service) Check(ctx context.Context, id int64) error {
	var fs *libfs.S3
	if id == 0 {
		if fs = s.Default; fs == nil {
			return ErrNotFound
		}
	} else {
		var err error
		if fs, err = s.backend(ctx, id); err != nil {
			return err
		}
	}
	ctx, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()
	return fs.Probe(ctx)
}

// Create saves a new storage after checking that it works.
func (s *Service) Create(ctx context.Context, in Input) (*model.Storage, error) {
	if err := in.clean(); err != nil {
		return nil, err
	}
	if in.SecretKey == "" {
		return nil, errors.New("a storage needs a secret key")
	}
	if err := probe(ctx, s.Config(in)); err != nil {
		return nil, fmt.Errorf("can't use the bucket: %w", err)
	}
	sealed, err := s.seal(ctx, in.SecretKey)
	if err != nil {
		return nil, err
	}
	now := time.Now().UTC()
	st := &model.Storage{CreatedAt: now}
	fill(st, in, sealed, now)
	if _, err := s.db.NewInsert().Model(st).Exec(ctx); err != nil {
		return nil, fmt.Errorf("a storage named %q already exists", in.Name)
	}
	return st, nil
}

func fill(st *model.Storage, in Input, sealed string, now time.Time) {
	st.Name, st.Endpoint, st.PublicEndpoint, st.Region = in.Name, in.Endpoint, in.PublicEndpoint, in.Region
	st.Bucket, st.Prefix, st.AccessKey, st.PathStyle = in.Bucket, in.Prefix, in.AccessKey, in.PathStyle
	st.SecretKeyEnc, st.UpdatedAt = sealed, now
}

// Update changes a storage after checking that it works, and moves the
// root folders on it to the new connection.
func (s *Service) Update(ctx context.Context, id int64, in Input) (*model.Storage, error) {
	st, err := s.Get(ctx, id)
	if err != nil {
		return nil, err
	}
	if err := in.clean(); err != nil {
		return nil, err
	}
	sealed := st.SecretKeyEnc
	if in.SecretKey == "" {
		if in.SecretKey, err = s.open(ctx, st.SecretKeyEnc); err != nil {
			return nil, err
		}
	} else if sealed, err = s.seal(ctx, in.SecretKey); err != nil {
		return nil, err
	}
	if err := probe(ctx, s.Config(in)); err != nil {
		return nil, fmt.Errorf("can't use the bucket: %w", err)
	}
	fill(st, in, sealed, time.Now().UTC())
	if _, err := s.db.NewUpdate().Model(st).WherePK().Exec(ctx); err != nil {
		return nil, fmt.Errorf("a storage named %q already exists", in.Name)
	}
	s.mu.Lock()
	delete(s.conns, id)
	s.mu.Unlock()
	return st, s.MountAll(ctx)
}

// Delete removes a storage no root folder uses.
func (s *Service) Delete(ctx context.Context, id int64) error {
	n, err := s.db.NewSelect().Model((*model.RootFolder)(nil)).Where("storage_id = ?", id).Count(ctx)
	if err != nil {
		return err
	}
	if n > 0 {
		return ErrInUse
	}
	if _, err := s.db.NewDelete().Model((*model.Storage)(nil)).Where("id = ?", id).Exec(ctx); err != nil {
		return err
	}
	s.mu.Lock()
	delete(s.conns, id)
	s.mu.Unlock()
	return nil
}

// backend is the connection to a saved storage.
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
	secret, err := s.open(ctx, st.SecretKeyEnc)
	if err != nil {
		return nil, fmt.Errorf("storage %s: the secret key can't be read: %w", st.Name, err)
	}
	fs, err = libfs.NewS3(s.Config(Input{Endpoint: st.Endpoint, PublicEndpoint: st.PublicEndpoint, Region: st.Region, Bucket: st.Bucket,
		Prefix: st.Prefix, AccessKey: st.AccessKey, SecretKey: secret, PathStyle: st.PathStyle}))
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

// Backend is what keeps the files of a storage: a saved one, or for nil
// the default (the MANGARR_S3_* bucket, else the local disk).
func (s *Service) Backend(ctx context.Context, id *int64) (libfs.FS, error) {
	if id == nil {
		if s.Default != nil {
			return s.Default, nil
		}
		return libfs.Local{}, nil
	}
	return s.backend(ctx, *id)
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
