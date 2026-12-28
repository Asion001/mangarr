package model

import (
	"time"

	"github.com/uptrace/bun"
)

// TitleLookup remembers what a metadata provider says about a title that
// isn't in the library, by its normalized name.
type TitleLookup struct {
	bun.BaseModel `bun:"table:title_lookups"`
	TitleKey      string `bun:"title_key,pk"`
	// Info is nil when no provider has the title.
	Info      *TitleInfo `bun:"info,type:jsonb"`
	FetchedAt time.Time  `bun:"fetched_at,notnull"`
}

// TitleInfo is a title's short facts, and the provider's record they are from.
type TitleInfo struct {
	ModuleID int64    `json:"moduleId"`
	Provider string   `json:"provider"`
	ID       string   `json:"id"`
	Format   string   `json:"format,omitempty"`
	Year     int      `json:"year,omitempty"`
	Status   string   `json:"status,omitempty"`
	Genres   []string `json:"genres,omitempty"`
	Tags     []string `json:"tags,omitempty"`
	Adult    bool     `json:"adult,omitempty"`
	Rating   *Rating  `json:"rating,omitempty"`
}

// AllGenres are the genres and tags, as groups hide titles by them.
func (t *TitleInfo) AllGenres() []string {
	return append(append([]string{}, t.Genres...), t.Tags...)
}
