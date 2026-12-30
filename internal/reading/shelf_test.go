package reading

import (
	"testing"
	"time"

	"github.com/Asion001/mangarr/internal/model"
)

func TestLeftOpen(t *testing.T) {
	at := func(min int) *time.Time {
		v := time.Date(2026, 1, 1, 10, min, 0, 0, time.UTC)
		return &v
	}
	done := func(min int) *model.ChapterReadState {
		return &model.ChapterReadState{Completed: true, ReadAt: at(min)}
	}
	open := func(min int) *model.ChapterReadState { return &model.ChapterReadState{Page: 3, ReadAt: at(min)} }
	for name, c := range map[string]struct {
		states []*model.ChapterReadState
		want   int
	}{
		"nothing opened":                    {[]*model.ChapterReadState{nil, nil}, -1},
		"far in, none finished":             {[]*model.ChapterReadState{nil, nil, open(1)}, 2},
		"opened after the last finished":    {[]*model.ChapterReadState{open(5), done(1), nil}, 0},
		"abandoned, then others were read":  {[]*model.ChapterReadState{open(1), done(2), done(3), nil}, -1},
		"opened twice, the later one":       {[]*model.ChapterReadState{open(4), open(2)}, 0},
		"marked together: finished counts":  {[]*model.ChapterReadState{open(1), done(1)}, -1},
		"no date is older than any":         {[]*model.ChapterReadState{done(1), {Page: 2}}, -1},
		"no dates at all, nothing finished": {[]*model.ChapterReadState{nil, {Page: 2}}, 1},
		"opened but no page turned":         {[]*model.ChapterReadState{done(1), {ReadAt: at(9)}}, -1},
	} {
		if got := LeftOpen(c.states); got != c.want {
			t.Errorf("%s: %d, want %d", name, got, c.want)
		}
	}
}
