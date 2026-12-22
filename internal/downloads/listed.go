package downloads

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/Asion001/mangarr/internal/model"
	"github.com/Asion001/mangarr/internal/modules/source"
	"github.com/Asion001/mangarr/internal/sourcegov"
)

// maxListProbes bounds how many releases of one chapter a job turns down
// from their page lists before it downloads one anyway (screenPages then
// checks the real pages).
const maxListProbes = 20

// listPages resolves the job's page list. When the source lists the pages'
// sizes, the profile's low-resolution rule is applied before anything is
// downloaded: a release that is too narrow is blocklisted and, with "try
// another source", the job moves to the next release right away, until one
// is wide enough, its sizes are unknown, or none is left (the last one is
// then kept, as screenPages would keep it).
func (m *Manager) listPages(ctx context.Context, jc *jobCtx) (source.Module, []source.Page, error) {
	for probes := 0; ; probes++ {
		mod, ref, err := m.sourceFor(ctx, jc)
		if err != nil {
			return nil, nil, err
		}
		pctx, cancel := context.WithTimeout(ctx, 3*time.Minute)
		list, err := mod.Pages(pctx, ref)
		cancel()
		if err != nil {
			if errors.Is(err, source.ErrNotFound) || errors.Is(err, source.ErrScrambled) || errors.Is(err, source.ErrNeedsAccount) {
				// gone, or an order that would put the pages out of place:
				// the next release, from another source, is the way on
				return nil, nil, permanent(err)
			}
			return nil, nil, classify(err)
		}
		if min := jc.profile.Config.MinPages; min > 0 && len(list) < min {
			return nil, nil, permanent(fmt.Errorf("chapter has %d pages, profile requires at least %d", len(list), min))
		}
		moved, err := m.screenListed(ctx, jc, list, probes)
		if err != nil {
			return nil, nil, err
		}
		if !moved {
			return mod, list, nil
		}
	}
}

// screenListed applies the low-resolution rule to the sizes a page list
// carries. moved reports that the job now points at another release, whose
// pages are to be listed instead.
func (m *Manager) screenListed(ctx context.Context, jc *jobCtx, list []source.Page, probes int) (moved bool, err error) {
	cfg := jc.profile.Config
	want := cfg.LowRes.MinWidth()
	if want <= 0 {
		return false, nil
	}
	w := listedWidth(list, cfg.Pages.JunkSize())
	if w == 0 || w >= want {
		return false, nil
	}
	msg := fmt.Sprintf("low resolution: the source lists most pages %d px wide, the profile wants %d", w, want)
	if cfg.LowRes.Action == model.LowResReject {
		return false, permanent(errors.New(msg))
	}
	if jc.release == nil || jc.link == nil || jc.job.PinRelease || probes >= maxListProbes {
		return false, nil // download it; screenPages decides on the real pages
	}
	if other, _ := m.searcher.HasAlternative(ctx, jc.series.ID, jc.chapter.ID, jc.release.ID); !other {
		return false, nil // the last one left is kept
	}
	from := *jc.release
	if err := BlocklistRelease(ctx, m.db, from.ID, msg+"; trying another source"); err != nil {
		return false, infraError{err}
	}
	cand, upgrade, err := m.nextCandidate(ctx, jc)
	if err != nil {
		return false, infraError{err}
	}
	if cand == nil {
		return false, permanent(errors.New("no downloadable release left for this chapter"))
	}
	prev := sourcegov.Key{ModuleID: jc.link.ModuleID, SourceID: jc.link.SourceID}
	rel, link := cand.Release, cand.Source
	jc.release, jc.link = &rel, &link
	jc.job.ReleaseID, jc.job.IsUpgrade = &rel.ID, upgrade
	if _, err := m.db.NewUpdate().Model(jc.job).Column("release_id", "is_upgrade").WherePK().Exec(ctx); err != nil {
		return false, infraError{err}
	}
	m.log.Info("low-resolution release skipped before downloading", "job", jc.job.ID, "series", jc.series.Title,
		"chapter", jc.chapter.NumberKey, "scanlator", from.Scanlator, "width", w, "next", rel.Scanlator)
	if next := (sourcegov.Key{ModuleID: link.ModuleID, SourceID: link.SourceID}); next != prev && m.Gov != nil {
		// another catalog: it gets the pause between chapters a download
		// from it would have had
		m.Gov.Fallback(prev)
		if err := m.Gov.Pace(ctx, next, "chapter"); err != nil {
			return false, err
		}
	}
	return true, nil
}

// listedWidth is the median page width a source listed, junk images left
// out the way screenPages leaves them out; 0 unless every page has a size.
func listedWidth(list []source.Page, junk int) int {
	var real []PageFile
	for _, p := range list {
		if p.Width <= 0 || p.Height <= 0 {
			return 0
		}
		if !model.IsJunk(p.Width, p.Height, junk) {
			real = append(real, PageFile{Width: p.Width, Height: p.Height})
		}
	}
	return medianPageWidth(real)
}
