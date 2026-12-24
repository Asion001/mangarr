package all

import (
	"reflect"
	"slices"
	"strings"
	"testing"

	"github.com/Asion001/mangarr/internal/modules"
	"github.com/Asion001/mangarr/internal/settings"
)

// TestScoreProviders: every metadata provider can be picked for the score
// the library shows.
func TestScoreProviders(t *testing.T) {
	f, _ := reflect.TypeFor[settings.Metadata]().FieldByName("LibraryScore")
	got := strings.Split(f.Tag.Get("enum"), ",")
	want := []string{settings.ScoreAverage, settings.ScorePrimary, settings.ScoreOff}
	for _, impl := range modules.Implementations(modules.KindMetadata) {
		want = append(want, impl.Name)
	}
	slices.Sort(got)
	slices.Sort(want)
	if !slices.Equal(got, want) {
		t.Errorf("settings.Metadata.LibraryScore takes %v, want %v", got, want)
	}
}
