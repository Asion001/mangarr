package model

import (
	"time"

	"github.com/uptrace/bun"
)

// UIPreferences belong to the account, independently of its reader settings.
type UIPreferences struct {
	bun.BaseModel `bun:"table:user_ui_preferences"`
	UserID        int64     `bun:"user_id,pk" json:"-"`
	Locale        string    `bun:"locale,notnull" json:"locale" enum:"auto,en,ru,uk"`
	Mode          string    `bun:"mode,notnull" json:"mode" enum:"reading,editing"`
	Options       UIOptions `bun:"options,notnull" json:"options"`
	UpdatedAt     time.Time `bun:"updated_at,notnull" json:"updatedAt"`
}

// UIOptions are the account's interface options; a missing one means the
// default.
type UIOptions struct {
	// OtherLanguageChapters lists chapters only another language edition
	// of the title has in an edition's chapter list (nil = on).
	OtherLanguageChapters *bool `json:"otherLanguageChapters,omitempty"`
	// Theme, Accent and StartPage override the instance's (empty = its).
	Theme     string `json:"theme,omitempty" enum:"dark,light,system,"`
	Accent    string `json:"accent,omitempty" pattern:"^(#[0-9a-fA-F]{6})?$"`
	StartPage string `json:"startPage,omitempty" enum:"series,discover,updates,continue,"`
	// SidebarCollapsed starts the sidebar narrow; HiddenNav hides sidebar
	// items (by path, e.g. "/discover").
	SidebarCollapsed *bool    `json:"sidebarCollapsed,omitempty"`
	HiddenNav        []string `json:"hiddenNav,omitempty" maxItems:"20"`
	// HideReadingOn are the kinds of device whose library doesn't show the
	// titles being read.
	HideReadingOn []string `json:"hideReadingOn,omitempty" maxItems:"3" enum:"phone,tablet,computer"`
	// Library view defaults for a device that has none of its own.
	LibraryView     string `json:"libraryView,omitempty" enum:"posters,table,"`
	LibrarySort     string `json:"librarySort,omitempty" maxLength:"20"`
	LibraryPageSize string `json:"libraryPageSize,omitempty" maxLength:"4"`
	// LibraryScoreFrom is whose score the library shows you (empty: what the
	// server is set to); LibraryMinVotes hides titles with fewer votes.
	LibraryScoreFrom string `json:"libraryScoreFrom,omitempty" maxLength:"40"`
	LibraryMinVotes  string `json:"libraryMinVotes,omitempty" maxLength:"7"`
	// LibraryColumns are the table view's columns, in order (empty: the default).
	LibraryColumns []string `json:"libraryColumns,omitempty" maxItems:"30"`
	// Tables are the lists' settings by kind of device (phone, tablet,
	// computer), then by list ("queue").
	Tables map[string]map[string]TableView `json:"tables,omitempty" maxProperties:"3"`
}

// TableView is how someone set up one list; a missing part is the list's own
// default.
type TableView struct {
	// Columns are the ones shown, in order.
	Columns []string `json:"columns,omitempty" maxItems:"60"`
	// Group is what rows are grouped by, outside first ("day,title"; "-" for
	// no grouping).
	Group string `json:"group,omitempty" maxLength:"100"`
	// Sort is a column, with "-" in front for the largest first.
	Sort string `json:"sort,omitempty" maxLength:"40"`
	// Titles is whether titles stand on the left, with one's rows beside them.
	Titles string `json:"titles,omitempty" enum:"left,inside,"`
	// Scroll loads more rows on scrolling instead of showing pages.
	Scroll string `json:"scroll,omitempty" enum:"endless,pages,"`
	// Size is how many rows a page has.
	Size int `json:"size,omitempty" minimum:"0" maximum:"100"`
	// View is whether a list that has covers shows them or its table.
	View string `json:"view,omitempty" enum:"covers,table,"`
	// Widths are the columns' widths in pixels, once someone dragged one.
	Widths map[string]int `json:"widths,omitempty" maxProperties:"60"`
}
