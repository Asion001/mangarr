package api

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"time"

	"github.com/danielgtaylor/huma/v2"

	"github.com/Asion001/mangarr/internal/cbz"
	"github.com/Asion001/mangarr/internal/comparing"
	"github.com/Asion001/mangarr/internal/imagecheck"
	"github.com/Asion001/mangarr/internal/model"
	"github.com/Asion001/mangarr/internal/settings"
)

func init() { register((*Server).registerComparing) }

// comparedFile reads the pages of a chapter's library file, or of a file in
// the recycle bin, and says which title and chapter they are of (none when
// a recycled file's are gone).
func (s *Server) comparedFile(ctx context.Context, chapterID, recycledID int64) (pages []cbz.Page, c comparing.Comparison, of model.Chapter, err error) {
	read := func(path string) (err error) {
		if pages, _, err = cbz.Read(path); err != nil {
			return huma.Error422UnprocessableEntity("read chapter: " + err.Error())
		}
		return nil
	}
	number := func(id int64) (ch model.Chapter, err error) {
		err = s.app.DB.NewSelect().Model(&ch).Where("id = ?", id).Scan(ctx)
		return ch, err
	}
	if recycledID > 0 {
		c.RecycledID = recycledID
		err := s.app.Library.WithRecycled(ctx, recycledID, func(r *model.RecycledFile, path string) error {
			if r.Kind != "file" {
				return huma.Error400BadRequest("only chapter archives can be compared")
			}
			c.SeriesTitle = r.SeriesTitle
			if r.ChapterID != nil {
				if ch, err := number(*r.ChapterID); err == nil {
					c.Chapter, of = ch.NumberKey, ch
				}
			}
			return read(path)
		})
		if err != nil {
			return nil, c, of, recycleError(err)
		}
		return pages, c, of, nil
	}
	c.ChapterID = chapterID
	var f model.ChapterFile
	if err := s.app.DB.NewSelect().Model(&f).Where("chapter_id = ?", chapterID).Scan(ctx); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, c, of, huma.Error404NotFound("chapter has no file")
		}
		return nil, c, of, toHTTPError(err)
	}
	var ser model.Series
	if err := s.app.DB.NewSelect().Model(&ser).Where("id = ?", f.SeriesID).Scan(ctx); err != nil {
		return nil, c, of, toHTTPError(err)
	}
	ch, err := number(chapterID)
	if err != nil {
		return nil, c, of, toHTTPError(err)
	}
	c.SeriesTitle, c.Chapter = ser.Title, ch.NumberKey
	dir, err := s.app.Library.SeriesDir(ctx, &ser)
	if err != nil {
		return nil, c, of, toHTTPError(err)
	}
	return pages, c, ch, read(filepath.Join(dir, f.RelativePath))
}

func comparingError(err error) error {
	if errors.Is(err, comparing.ErrNotFound) {
		return huma.Error404NotFound("this comparison is gone")
	}
	return toHTTPError(err)
}

func (s *Server) registerComparing() {
	tags := []string{"processing"}
	type one struct{ Body comparing.Comparison }
	type byID struct {
		ID string `path:"id"`
	}

	huma.Register(s.api, huma.Operation{OperationID: "comparisons-list", Method: http.MethodGet, Path: "/api/v1/comparisons", Tags: tags,
		Summary: fmt.Sprintf("Comparisons of upscale models, newest first (the last %d are kept)", comparing.Keep)},
		func(context.Context, *struct{}) (*struct{ Body []comparing.Comparison }, error) {
			return &struct{ Body []comparing.Comparison }{s.app.Comparing.List()}, nil
		})

	huma.Register(s.api, huma.Operation{OperationID: "comparisons-start", Method: http.MethodPost, Path: "/api/v1/comparisons", Tags: tags,
		Summary: "Run upscale models on the same pages, to compare them",
		Description: "Every page is upscaled at least twice with exactly the models named. It answers at once and runs from the " +
			"processing queue with high priority, after comparisons started before it; read how it is doing with its id."},
		func(ctx context.Context, in *struct {
			Body struct {
				ChapterID  int64    `json:"chapterId,omitempty" minimum:"0" doc:"The chapter whose library file to use; or give recycledId"`
				RecycledID int64    `json:"recycledId,omitempty" minimum:"0" doc:"A file in the recycle bin to use instead"`
				Pages      []int    `json:"pages" minItems:"1" maxItems:"6" uniqueItems:"true" doc:"Which pages, from 0"`
				Models     []string `json:"models" minItems:"1" maxItems:"12" uniqueItems:"true"`
				Noise      int      `json:"noise" minimum:"-1" maximum:"3"`
				Target     int64    `json:"target" minimum:"-1" doc:"The upscaler to use: a worker's id, -1 for this server, 0 for the best one that has the model"`
			}
		}) (*one, error) {
			if s.app.Processing == nil || s.app.Processing.Up == nil {
				return nil, huma.Error409Conflict("no upscaler available: upscaling is not set up on this server")
			}
			pages, c, of, err := s.comparedFile(ctx, in.Body.ChapterID, in.Body.RecycledID)
			if err != nil {
				return nil, err
			}
			slices.Sort(in.Body.Pages)
			c.ID, c.Noise, c.Target = settings.RandomHex(8), in.Body.Noise, in.Body.Target
			dir, err := s.app.Comparing.Folder(c.ID)
			if err != nil {
				return nil, toHTTPError(err)
			}
			fail := func(err error) (*one, error) {
				_ = os.RemoveAll(dir)
				return nil, err
			}
			for _, i := range in.Body.Pages {
				if i < 0 || i >= len(pages) {
					return fail(huma.Error422UnprocessableEntity(fmt.Sprintf("the chapter has no page %d", i+1)))
				}
				info, err := imagecheck.Detect(pages[i].Data)
				if err != nil {
					return fail(huma.Error422UnprocessableEntity(fmt.Sprintf("page %d: %v", i+1, err)))
				}
				name := comparing.SafeName(i, info.Format)
				if err := os.WriteFile(filepath.Join(dir, name), pages[i].Data, 0o664); err != nil {
					return fail(toHTTPError(err))
				}
				c.Pages = append(c.Pages, comparing.ComparedPage{Index: i, Width: info.Width, Height: info.Height, Format: info.Format, File: name})
			}
			c.Queued = of.ID != 0
			c = s.app.Comparing.Add(c, in.Body.Models)
			if c.Queued {
				if _, err := s.app.DLQueue.EnqueueComparison(ctx, of.SeriesID, of.ID, c.ID); err != nil {
					_ = s.app.Comparing.Delete(c.ID)
					return nil, toHTTPError(err)
				}
			}
			return &one{c}, nil
		})

	huma.Register(s.api, huma.Operation{OperationID: "comparisons-get", Method: http.MethodGet, Path: "/api/v1/comparisons/{id}", Tags: tags,
		Summary: "How a comparison of upscale models is doing, and its results"},
		func(_ context.Context, in *byID) (*one, error) {
			c, err := s.app.Comparing.Get(in.ID)
			if err != nil {
				return nil, comparingError(err)
			}
			return &one{c}, nil
		})

	huma.Register(s.api, huma.Operation{OperationID: "comparisons-stop", Method: http.MethodPost, Path: "/api/v1/comparisons/{id}/stop", Tags: tags,
		Summary: "Stop a comparison; models that are done keep their pictures"},
		func(_ context.Context, in *byID) (*struct{}, error) {
			if err := s.app.Comparing.Stop(in.ID); err != nil {
				return nil, comparingError(err)
			}
			return nil, nil
		})

	huma.Register(s.api, huma.Operation{OperationID: "comparisons-delete", Method: http.MethodDelete, Path: "/api/v1/comparisons/{id}", Tags: tags,
		Summary: "Remove a comparison with its pictures"},
		func(_ context.Context, in *byID) (*struct{}, error) {
			if err := s.app.Comparing.Delete(in.ID); err != nil {
				return nil, comparingError(err)
			}
			return nil, nil
		})

	huma.Register(s.api, huma.Operation{OperationID: "comparisons-picture", Method: http.MethodGet, Path: "/api/v1/comparisons/{id}/pages/{n}", Tags: tags,
		Summary: "A page of a comparison, as it was or as a model made it"},
		func(ctx context.Context, in *struct {
			ID    string `path:"id"`
			N     int    `path:"n" doc:"The page's place in the comparison, from 0"`
			Model string `query:"model" doc:"Empty for the original"`
		}) (*imageOutput, error) {
			path, err := s.app.Comparing.File(in.ID, in.Model, in.N)
			if err != nil {
				return nil, comparingError(err)
			}
			data, err := os.ReadFile(path)
			if err != nil {
				return nil, huma.Error404NotFound("this comparison is gone")
			}
			return imageReply(ctx, data, cachePrivate(24*time.Hour)), nil
		})
}
