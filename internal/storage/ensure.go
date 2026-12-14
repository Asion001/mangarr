package storage

import (
	"context"
	"log/slog"
	"strings"
	"time"

	"github.com/Asion001/mangarr/internal/libfs"
	"github.com/Asion001/mangarr/internal/model"
)

// Ensure brings the storages up to date when the server starts:
//
//   - with no other primary, the local disk storage ("This server's
//     disk", root /) is saved and made the primary, so the folders from
//     before storages had kinds keep working; it isn't made again once
//     removed while another storage is the primary;
//   - a bucket still set with the old MANGARR_STORAGE=s3 / MANGARR_S3_*
//     variables (env, nil when unset) is saved once as a normal storage
//     ("Primary bucket", keys counted from /, as it kept them) and made the
//     primary when it is new or root folders relied on it; those folders
//     are put on it;
//   - every other root folder without a storage goes on the primary.
func (s *Service) Ensure(ctx context.Context, env *libfs.S3Config, log *slog.Logger) error {
	orphans, err := s.db.NewSelect().Model((*model.RootFolder)(nil)).Where("storage_id IS NULL").Count(ctx)
	if err != nil {
		return err
	}
	if env != nil {
		bucket, err := s.importEnv(ctx, *env, orphans > 0)
		if err != nil {
			return err
		}
		if orphans > 0 {
			if _, err := s.db.NewUpdate().Model((*model.RootFolder)(nil)).Set("storage_id = ?", bucket.ID).Where("storage_id IS NULL").Exec(ctx); err != nil {
				return err
			}
			log.Info("the bucket from MANGARR_S3_* is now a saved storage and the primary; the MANGARR_STORAGE and MANGARR_S3_* variables can be removed",
				"storage", bucket.Name, "rootFolders", orphans)
			orphans = 0
		}
	}
	if orphans > 0 {
		primary, err := s.Primary(ctx)
		if err != nil {
			if primary, err = s.diskAsPrimary(ctx); err != nil {
				return err
			}
		}
		if _, err := s.db.NewUpdate().Model((*model.RootFolder)(nil)).Set("storage_id = ?", primary.ID).Where("storage_id IS NULL").Exec(ctx); err != nil {
			return err
		}
	}
	if _, err := s.Primary(ctx); err != nil {
		_, err = s.diskAsPrimary(ctx)
		return err
	}
	return nil
}

// diskAsPrimary makes the local disk storage the primary, saving it first
// when there is none. It is only made when nothing else can be the primary,
// so once removed it stays gone while another storage is.
func (s *Service) diskAsPrimary(ctx context.Context) (*model.Storage, error) {
	var disk model.Storage
	err := s.db.NewSelect().Model(&disk).Where("kind = ? AND root = ?", model.StorageLocal, "/").OrderExpr("id").Limit(1).Scan(ctx)
	if err != nil {
		now := time.Now().UTC()
		disk = model.Storage{Name: DiskName, Kind: model.StorageLocal, Root: "/", CreatedAt: now, UpdatedAt: now}
		if _, err := s.db.NewInsert().Model(&disk).Exec(ctx); err != nil {
			// a storage already took the name
			disk.ID, disk.Name = 0, DiskName+" (/)"
			if _, err := s.db.NewInsert().Model(&disk).Exec(ctx); err != nil {
				return nil, err
			}
		}
	}
	return &disk, s.setPrimary(ctx, disk.ID)
}

// importEnv saves the MANGARR_S3_* bucket as a storage once (a storage on
// the same bucket and prefix whose keys are whole paths is it already);
// primary makes it the primary.
func (s *Service) importEnv(ctx context.Context, cfg libfs.S3Config, primary bool) (*model.Storage, error) {
	in := Input{Name: "Primary bucket", Kind: model.StorageS3, Endpoint: cfg.Endpoint, PublicEndpoint: cfg.PublicEndpoint, Region: cfg.Region,
		Bucket: cfg.Bucket, Prefix: cfg.Prefix, AccessKey: cfg.AccessKey, SecretKey: cfg.SecretKey, PathStyle: cfg.PathStyle}
	if err := in.clean(); err != nil {
		return nil, err
	}
	var have model.Storage
	err := s.db.NewSelect().Model(&have).Where("kind = ? AND bucket = ? AND prefix = ? AND endpoint = ? AND root = ?",
		model.StorageS3, in.Bucket, in.Prefix, in.Endpoint, "/").OrderExpr("id").Limit(1).Scan(ctx)
	if err == nil {
		if primary {
			return &have, s.setPrimary(ctx, have.ID)
		}
		return &have, nil
	}
	primary = true // the variables meant the library lives in this bucket
	sealed, err := s.seal(ctx, in.SecretKey)
	if err != nil {
		return nil, err
	}
	now := time.Now().UTC()
	st := &model.Storage{CreatedAt: now}
	fill(st, in, sealed, now)
	st.Root = "/"
	for i := 2; ; i++ {
		if _, err := s.db.NewInsert().Model(st).Exec(ctx); err == nil {
			break
		} else if i > 20 || !strings.Contains(strings.ToLower(err.Error()), "unique") {
			return nil, err
		}
		st.ID = 0
		st.Name = in.Name + " " + string(rune('0'+i%10))
	}
	if primary {
		return st, s.setPrimary(ctx, st.ID)
	}
	return st, nil
}
