package sourcesearch

import (
	"slices"
	"testing"
)

func TestOtherNames(t *testing.T) {
	names := []string{"灰の塔", " tower of ash", "Hai no Tou", "Башня пепла", "หอคอย", "Ashen Tower", "Third Name"}
	for _, c := range []struct {
		langs, want []string
	}{
		{[]string{"en"}, []string{"Hai no Tou", "Ashen Tower"}},
		{[]string{"ru", "en"}, []string{"Hai no Tou", "Башня пепла"}},
		{[]string{"ja"}, []string{"灰の塔", "Hai no Tou"}},
	} {
		if got := otherNames("Tower of Ash", names, c.langs); !slices.Equal(got, c.want) {
			t.Errorf("%v: %q, want %q", c.langs, got, c.want)
		}
	}
}
