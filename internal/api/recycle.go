package api

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"mime"
	"net/http"
	"os"
	"path/filepath"
	"time"

	"github.com/Asion001/mangarr/internal/cbz"
	"github.com/Asion001/mangarr/internal/downloads"
	"github.com/Asion001/mangarr/internal/events"
	"github.com/Asion001/mangarr/internal/library"
	"github.com/Asion001/mangarr/internal/model"
	"github.com/Asion001/mangarr/internal/reading"
	"github.com/danielgtaylor/huma/v2"
	"github.com/uptrace/bun"
)

func init() { register((*Server).registerRecycle) }

type RecycledResource struct {
	model.RecycledFile
	Chapter      string             `json:"chapter"`
	Current      *model.ChapterFile `json:"current,omitempty"`
	PurgeAt      *time.Time         `json:"purgeAt,omitempty"`
	CountChanged bool               `json:"countChanged"`
	Library      string             `json:"library,omitempty" doc:"Name of the library the title is in"`
}

type RecycleGroup struct {
	SeriesID    *int64 `json:"seriesId,omitempty"`
	SeriesTitle string `json:"seriesTitle"`
	Count       int    `json:"count"`
	Size        int64  `json:"size"`
	// Current is how many of the files' chapters have a file in the library.
	Current int `json:"current"`
	// Oldest is what gets purged first, Newest what was recycled last.
	Oldest  time.Time  `json:"oldest"`
	Newest  time.Time  `json:"newest"`
	PurgeAt *time.Time `json:"purgeAt,omitempty" bun:"-"`
}

type RecycleList struct {
	Items  []RecycledResource `json:"items"`
	Groups []RecycleGroup     `json:"groups"`
	// Reasons counts the files per reason under every filter but the reason.
	Reasons         map[string]int `json:"reasons"`
	Total           int            `json:"total"`
	All             int            `json:"all" doc:"Files without the search"`
	Size            int64          `json:"size"`
	Page            int            `json:"page"`
	PageSize        int            `json:"pageSize"`
	RetentionDays   int            `json:"retentionDays"`
	RetentionLocked bool           `json:"retentionLocked"`
}

type RecycleResult struct {
	ID       int64  `json:"id"`
	JobID    int64  `json:"jobId,omitempty"`
	SeriesID int64  `json:"seriesId,omitempty"`
	Error    string `json:"error,omitempty"`
}

type RecycleIDs struct {
	IDs []int64 `json:"ids" minItems:"1" maxItems:"500"`
}

type RecycleRun struct {
	IDs       []int64              `json:"ids" minItems:"1" maxItems:"500"`
	StartFrom string               `json:"startFrom,omitempty" enum:",recycled,current,download"`
	Release   string               `json:"release,omitempty" enum:",same,best"`
	ProfileID int64                `json:"profileId,omitempty" minimum:"0"`
	Config    *model.ProfileConfig `json:"config,omitempty"`
}

func recycleError(err error) error {
	if errors.Is(err, sql.ErrNoRows) || errors.Is(err, os.ErrNotExist) {
		return huma.Error404NotFound("recycled file not found")
	}
	if errors.Is(err, library.ErrRecycleConflict) {
		return huma.Error409Conflict(err.Error())
	}
	return toHTTPError(err)
}

func (s *Server) recycleResources(ctx context.Context, rows []model.RecycledFile) ([]RecycledResource, error) {
	mm, err := s.app.Settings.MediaManagement(ctx)
	if err != nil {
		return nil, err
	}
	ids := []int64{}
	for _, r := range rows {
		if r.ChapterID != nil {
			ids = append(ids, *r.ChapterID)
		}
	}
	files := []model.ChapterFile{}
	chapters := []model.Chapter{}
	if len(ids) > 0 {
		if err := s.app.DB.NewSelect().Model(&files).Where("chapter_id IN (?)", bun.List(ids)).Scan(ctx); err != nil {
			return nil, err
		}
		if err := s.app.DB.NewSelect().Model(&chapters).Where("id IN (?)", bun.List(ids)).Scan(ctx); err != nil {
			return nil, err
		}
	}
	byChapter := map[int64]*model.ChapterFile{}
	numbers := map[int64]string{}
	libraries, err := s.recycleLibraries(ctx, rows)
	if err != nil {
		return nil, err
	}
	for i := range files {
		byChapter[files[i].ChapterID] = &files[i]
	}
	for _, ch := range chapters {
		numbers[ch.ID] = ch.NumberKey
	}
	out := make([]RecycledResource, 0, len(rows))
	for _, r := range rows {
		v := RecycledResource{RecycledFile: r}
		if mm.RecycleBinDays > 0 {
			at := r.RecycledAt.Add(time.Duration(mm.RecycleBinDays) * 24 * time.Hour)
			v.PurgeAt = &at
		}
		if r.ChapterID != nil {
			v.Current, v.Chapter = byChapter[*r.ChapterID], numbers[*r.ChapterID]
		}
		if r.SeriesID != nil {
			v.Library = libraries[*r.SeriesID]
		}
		v.CountChanged = v.Current != nil && v.PageCount != v.Current.PageCount
		out = append(out, v)
	}
	return out, nil
}

func (s *Server) registerRecycle() {
	tags := []string{"Recycle bin"}
	huma.Register(s.api, huma.Operation{OperationID: "recycle-list", Method: http.MethodGet, Path: "/api/v1/recycle-bin", Tags: tags},
		func(ctx context.Context, in *struct {
			RecycleFind
			Sort     string `query:"sort" maxLength:"200" doc:"Columns to order by, separated by commas, - for descending"`
			Page     int    `query:"page" default:"1" minimum:"1"`
			PageSize int    `query:"pageSize" default:"50" minimum:"1" maximum:"200"`
		}) (*struct{ Body RecycleList }, error) {
			base := func(change func(*RecycleFind)) (*bun.SelectQuery, error) {
				f := in.RecycleFind
				change(&f)
				return s.recycleMatch(ctx, f)
			}
			out := RecycleList{Items: []RecycledResource{}, Groups: []RecycleGroup{}, Page: in.Page, PageSize: in.PageSize, Reasons: map[string]int{}}
			mm, err := s.app.Settings.MediaManagement(ctx)
			if err != nil {
				return nil, toHTTPError(err)
			}
			out.RetentionDays = mm.RecycleBinDays
			out.RetentionLocked = s.app.Cfg.Env["MANGARR_MEDIA_RECYCLE_BIN_DAYS"] != ""
			// the titles found: every one, also when only one's files are asked for
			q, err := base(func(f *RecycleFind) { f.Series, f.Title, f.ByTitle = 0, "", false })
			if err != nil {
				return nil, toHTTPError(err)
			}
			if err := q.ColumnExpr("rf.series_id, rf.series_title, COUNT(*) AS count, COALESCE(SUM(rf.size), 0) AS size").
				ColumnExpr("COUNT(cf.id) AS current, MIN(rf.recycled_at) AS oldest, MAX(rf.recycled_at) AS newest").
				GroupExpr("rf.series_id, rf.series_title").OrderExpr("MAX(rf.recycled_at) DESC, rf.series_title").Scan(ctx, &out.Groups); err != nil {
				return nil, toHTTPError(err)
			}
			if mm.RecycleBinDays > 0 {
				for i := range out.Groups {
					at := out.Groups[i].Oldest.Add(time.Duration(mm.RecycleBinDays) * 24 * time.Hour)
					out.Groups[i].PurgeAt = &at
				}
			}
			var reasons []struct {
				Reason string `bun:"reason"`
				Count  int    `bun:"count"`
			}
			if q, err = base(func(f *RecycleFind) { f.Reason = "" }); err != nil {
				return nil, toHTTPError(err)
			}
			if err := q.ColumnExpr("rf.reason, COUNT(*) AS count").GroupExpr("rf.reason").Scan(ctx, &reasons); err != nil {
				return nil, toHTTPError(err)
			}
			for _, r := range reasons {
				out.Reasons[r.Reason] = r.Count
			}
			if q, err = base(func(*RecycleFind) {}); err != nil {
				return nil, toHTTPError(err)
			}
			if err := q.Clone().ColumnExpr("COUNT(*), COALESCE(SUM(rf.size), 0)").Scan(ctx, &out.Total, &out.Size); err != nil {
				return nil, toHTTPError(err)
			}
			all, err := s.app.DB.NewSelect().Model((*model.RecycledFile)(nil)).Count(ctx)
			if err != nil {
				return nil, toHTTPError(err)
			}
			out.All = int(all)
			var rows []model.RecycledFile
			if in.Sort != "" {
				q = recycleSorts.Order(q, in.Sort)
			} else {
				q = q.OrderExpr("rf.series_title")
			}
			if err := q.OrderExpr("rf.recycled_at DESC, rf.id DESC").Limit(int64(in.PageSize)).Offset(int64((in.Page-1)*in.PageSize)).Scan(ctx, &rows); err != nil {
				return nil, toHTTPError(err)
			}
			out.Items, err = s.recycleResources(ctx, rows)
			return &struct{ Body RecycleList }{out}, toHTTPError(err)
		})
	huma.Register(s.api, huma.Operation{OperationID: "recycle-keys", Method: http.MethodGet, Path: "/api/v1/recycle-bin/keys", Tags: tags,
		Summary: "The ids of every file a search finds, to select all of them"},
		func(ctx context.Context, in *RecycleFind) (*struct{ Body []RecycleKey }, error) {
			out := []RecycleKey{}
			q, err := s.recycleMatch(ctx, *in)
			if err == nil {
				err = q.ColumnExpr("rf.id, rf.series_id, rf.series_title").OrderExpr("rf.id").Scan(ctx, &out)
			}
			return &struct{ Body []RecycleKey }{out}, toHTTPError(err)
		})
	huma.Register(s.api, huma.Operation{OperationID: "recycle-get", Method: http.MethodGet, Path: "/api/v1/recycle-bin/{id}", Tags: tags},
		func(ctx context.Context, in *IDPath) (*struct{ Body RecycledResource }, error) {
			var row model.RecycledFile
			if err := s.app.DB.NewSelect().Model(&row).Where("id = ?", in.ID).Scan(ctx); err != nil {
				return nil, recycleError(err)
			}
			rows, err := s.recycleResources(ctx, []model.RecycledFile{row})
			if err != nil {
				return nil, toHTTPError(err)
			}
			return &struct{ Body RecycledResource }{rows[0]}, nil
		})
	huma.Register(s.api, huma.Operation{OperationID: "recycle-rescan", Method: http.MethodPost, Path: "/api/v1/recycle-bin/rescan", Tags: tags},
		func(ctx context.Context, _ *struct{}) (*struct {
			Body struct {
				Indexed int `json:"indexed"`
			}
		}, error) {
			n, err := s.app.Library.RescanRecycleBin(ctx)
			out := &struct {
				Body struct {
					Indexed int `json:"indexed"`
				}
			}{}
			out.Body.Indexed = n
			s.app.Bus.Changed("recycle-bin", "sync", 0)
			return out, toHTTPError(err)
		})
	huma.Register(s.api, huma.Operation{OperationID: "recycle-restore", Method: http.MethodPost, Path: "/api/v1/recycle-bin/restore", Tags: tags},
		func(ctx context.Context, in *struct{ Body RecycleIDs }) (*struct{ Body []RecycleResult }, error) {
			out := []RecycleResult{}
			for _, id := range uniqueRecycleIDs(in.Body.IDs) {
				sid, err := s.app.Library.RestoreRecycled(ctx, id)
				result := RecycleResult{ID: id, SeriesID: sid}
				if err != nil {
					result.Error = err.Error()
				} else {
					_, _ = s.app.Queue.Push(ctx, "DiskScan", map[string]any{"seriesId": sid}, "recycle-restore")
					s.app.Bus.Changed("series", "updated", sid)
					s.app.Bus.Changed("chapter", "sync", 0)
					if series, err := s.app.Series.Get(ctx, sid); err == nil {
						if dir, err := s.app.Library.SeriesDir(ctx, series); err == nil {
							s.app.Bus.Publish(events.Event{Type: downloads.EventFileWritten, SeriesID: sid, Payload: filepath.Join(dir, "restored.cbz")})
						}
					}
				}
				out = append(out, result)
			}
			s.app.Bus.Changed("recycle-bin", "sync", 0)
			return &struct{ Body []RecycleResult }{out}, nil
		})
	huma.Register(s.api, huma.Operation{OperationID: "recycle-reprocess", Method: http.MethodPost, Path: "/api/v1/recycle-bin/reprocess", Tags: tags},
		func(ctx context.Context, in *struct{ Body RecycleRun }) (*struct{ Body []RecycleResult }, error) {
			out := []RecycleResult{}
			for _, id := range uniqueRecycleIDs(in.Body.IDs) {
				result := RecycleResult{ID: id}
				err := s.app.Library.WithRecycled(ctx, id, func(r *model.RecycledFile, _ string) error {
					job, err := s.queueRecycled(ctx, r, in.Body)
					if job != nil {
						result.JobID = job.ID
					}
					return err
				})
				if err != nil {
					result.Error = err.Error()
				}
				out = append(out, result)
			}
			return &struct{ Body []RecycleResult }{out}, nil
		})
	huma.Register(s.api, huma.Operation{OperationID: "recycle-delete", Method: http.MethodDelete, Path: "/api/v1/recycle-bin", Tags: tags},
		func(ctx context.Context, in *struct {
			All  bool `query:"all"`
			Body *struct {
				IDs []int64 `json:"ids,omitempty" maxItems:"500"`
			}
		}) (*struct{ Body []RecycleResult }, error) {
			var ids []int64
			if in.Body != nil {
				ids = in.Body.IDs
			}
			if in.All {
				if len(ids) > 0 {
					return nil, huma.Error400BadRequest("choose ids or all")
				}
				if err := s.app.DB.NewSelect().Model((*model.RecycledFile)(nil)).Column("id").Order("id").Scan(ctx, &ids); err != nil {
					return nil, toHTTPError(err)
				}
			} else if len(ids) == 0 {
				return nil, huma.Error400BadRequest("ids are required")
			}
			out := []RecycleResult{}
			for _, id := range uniqueRecycleIDs(ids) {
				result := RecycleResult{ID: id}
				if err := s.app.Library.DeleteRecycled(ctx, id); err != nil {
					result.Error = err.Error()
				}
				out = append(out, result)
			}
			s.app.Bus.Changed("recycle-bin", "sync", 0)
			return &struct{ Body []RecycleResult }{out}, nil
		})
	huma.Register(s.api, huma.Operation{OperationID: "chapter-versions", Method: http.MethodGet, Path: "/api/v1/chapters/{id}/versions", Tags: tags},
		func(ctx context.Context, in *IDPath) (*struct {
			Body struct {
				Current  *model.ChapterFile `json:"current,omitempty"`
				Recycled []RecycledResource `json:"recycled"`
			}
		}, error) {
			exists, err := s.app.DB.NewSelect().Model((*model.Chapter)(nil)).Where("id = ?", in.ID).Exists(ctx)
			if err != nil {
				return nil, toHTTPError(err)
			}
			if !exists {
				return nil, huma.Error404NotFound("chapter not found")
			}
			out := &struct {
				Body struct {
					Current  *model.ChapterFile `json:"current,omitempty"`
					Recycled []RecycledResource `json:"recycled"`
				}
			}{}
			var current model.ChapterFile
			err = s.app.DB.NewSelect().Model(&current).Where("chapter_id = ?", in.ID).Scan(ctx)
			if err == nil {
				out.Body.Current = &current
			} else if !errors.Is(err, sql.ErrNoRows) {
				return nil, toHTTPError(err)
			}
			rows := []model.RecycledFile{}
			if err := s.app.DB.NewSelect().Model(&rows).Where("chapter_id = ?", in.ID).Order("recycled_at DESC", "id DESC").Scan(ctx); err != nil {
				return nil, toHTTPError(err)
			}
			out.Body.Recycled, err = s.recycleResources(ctx, rows)
			return out, toHTTPError(err)
		})
	s.registerRecycleReader(tags)
	s.registerRecycleDownload(tags)
}

func uniqueRecycleIDs(ids []int64) []int64 {
	seen := map[int64]bool{}
	out := []int64{}
	for _, id := range ids {
		if !seen[id] {
			seen[id] = true
			out = append(out, id)
		}
	}
	return out
}

func (s *Server) queueRecycled(ctx context.Context, r *model.RecycledFile, in RecycleRun) (*model.DownloadJob, error) {
	if r.Kind != "file" || r.SeriesID == nil || r.ChapterID == nil {
		return nil, fmt.Errorf("%w: a linked chapter file is required", library.ErrRecycleConflict)
	}
	var series model.Series
	if err := s.app.DB.NewSelect().Model(&series).Where("id = ?", *r.SeriesID).Scan(ctx); err != nil {
		return nil, err
	}
	pid := series.ProfileID
	if in.ProfileID > 0 {
		pid = in.ProfileID
	}
	var profile model.Profile
	if err := s.app.DB.NewSelect().Model(&profile).Where("id = ?", pid).Scan(ctx); err != nil {
		return nil, err
	}
	cfg := profile.Config
	if in.Config != nil {
		cfg = *in.Config
	}
	cfg.ProcessTiming = "inline"
	options := downloads.JobOptions{Config: &cfg, ProfileName: profile.Name}
	kind := model.JobKindReprocess
	var release *int64
	if r.FileSnapshot != nil {
		release = r.FileSnapshot.ReleaseID
	}
	switch in.StartFrom {
	case "", "recycled":
		options.RecycledFileID = &r.ID
	case "current":
		var file model.ChapterFile
		if err := s.app.DB.NewSelect().Model(&file).Where("chapter_id = ?", *r.ChapterID).Scan(ctx); err != nil {
			return nil, err
		}
		release = file.ReleaseID
	case "download":
		kind, options.ForceDownload = model.JobKindDownload, true
		if in.Release == "best" {
			release = nil
		} else {
			if release == nil {
				return nil, fmt.Errorf("%w: original release is unknown", library.ErrRecycleConflict)
			}
			exists, err := s.app.DB.NewSelect().Model((*model.ChapterRelease)(nil)).Where("id = ? AND chapter_id = ? AND removed = ?", *release, *r.ChapterID, false).Exists(ctx)
			if err != nil {
				return nil, err
			}
			if !exists {
				return nil, fmt.Errorf("%w: original release is no longer available", library.ErrRecycleConflict)
			}
			options.PinRelease = true
		}
	}
	job, created, err := s.app.DLQueue.EnqueueConfigured(ctx, series.ID, *r.ChapterID, release, kind, true, 0, options)
	if err == nil && !created {
		return nil, fmt.Errorf("%w: chapter already has an active job", library.ErrRecycleConflict)
	}
	return job, err
}

func (s *Server) registerRecycleReader(tags []string) {
	huma.Register(s.api, huma.Operation{OperationID: "recycle-read", Method: http.MethodGet, Path: "/api/v1/recycle-bin/{id}/read", Tags: tags, Summary: "Read a recycled archive without changing chapter progress"},
		func(ctx context.Context, in *IDPath) (*struct{ Body ReadChapter }, error) {
			out := ReadChapter{ID: in.ID, Downloaded: true, Pages: []ReadPage{}}
			err := s.app.Library.WithRecycled(ctx, in.ID, func(r *model.RecycledFile, path string) error {
				if r.Kind != "file" {
					return huma.Error400BadRequest("only chapter archives can be read")
				}
				out.SeriesTitle = r.SeriesTitle
				if r.SeriesID != nil {
					out.SeriesID = *r.SeriesID
					var series model.Series
					if err := s.app.DB.NewSelect().Model(&series).Where("id = ?", *r.SeriesID).Scan(ctx); err != nil {
						return err
					}
					out.ReadingDirection = series.ReadingDirection
				}
				if r.ChapterID != nil {
					var ch model.Chapter
					if err := s.app.DB.NewSelect().Model(&ch).Where("id = ?", *r.ChapterID).Scan(ctx); err != nil {
						return err
					}
					out.Number, out.Title, out.Volume = ch.NumberKey, ch.Title, ch.Volume
				}
				entries, err := cbz.Entries(path)
				if err != nil {
					return err
				}
				for i, e := range entries {
					out.Pages = append(out.Pages, ReadPage{Number: i + 1, MediaType: recycleMediaType(e.Name), Size: e.Size})
				}
				return nil
			})
			return &struct{ Body ReadChapter }{out}, recycleError(err)
		})
	huma.Register(s.api, huma.Operation{OperationID: "recycle-read-page", Method: http.MethodGet, Path: "/api/v1/recycle-bin/{id}/pages/{page}", Tags: tags},
		func(ctx context.Context, in *struct {
			ID          int64  `path:"id"`
			Page        int    `path:"page" minimum:"1"`
			IfNoneMatch string `header:"If-None-Match"`
		}) (*huma.StreamResponse, error) {
			var page *reading.PageContent
			err := s.app.Library.WithRecycled(ctx, in.ID, func(r *model.RecycledFile, path string) error {
				if r.Kind != "file" {
					return huma.Error400BadRequest("only chapter archives can be read")
				}
				entries, err := cbz.Entries(path)
				if err != nil {
					return err
				}
				if in.Page > len(entries) {
					return os.ErrNotExist
				}
				entry := entries[in.Page-1]
				body, size, err := cbz.OpenEntry(path, entry.Path)
				if err != nil {
					return err
				}
				page = &reading.PageContent{Body: body, Size: size, ContentType: recycleMediaType(entry.Name), ETag: fmt.Sprintf("\"%s-%d\"", r.SHA256, in.Page)}
				return nil
			})
			if err != nil {
				return nil, recycleError(err)
			}
			return streamImage(page, in.IfNoneMatch, "private, no-cache"), nil
		})
}

func recycleMediaType(name string) string {
	if ct := mime.TypeByExtension(filepath.Ext(name)); ct != "" {
		return ct
	}
	return "application/octet-stream"
}
