// Package activity holds the filters the queue and history lists share.
package activity

import (
	"context"
	"strconv"
	"strings"

	"github.com/uptrace/bun"

	"github.com/Asion001/mangarr/internal/model"
)

// Search limits sel to rows matching every word of query: a word is part of
// one of the title's names (in any language) or a chapter's number. series
// and chapter are the aliases of the joined tables.
func Search(ctx context.Context, db bun.IDB, sel *bun.SelectQuery, query, series, chapter string) (*bun.SelectQuery, error) {
	words := searchWords(query)
	if len(words) == 0 {
		return sel, nil
	}
	var all []model.Series
	if err := db.NewSelect().Model(&all).Column("id", "title", "metadata").Scan(ctx); err != nil {
		return nil, err
	}
	names := make([]string, len(all))
	for i, s := range all {
		list := append([]string{s.Title}, s.Metadata.AltTitles...)
		for _, name := range s.Metadata.Titles {
			list = append(list, name)
		}
		names[i] = strings.ToLower(strings.Join(list, "\n"))
	}
	for _, w := range words {
		ids := []int64{0} // never empty: IN () is not valid SQL
		for i := range all {
			if strings.Contains(names[i], w) {
				ids = append(ids, all[i].ID)
			}
		}
		sel = sel.Where("("+series+".id IN (?) OR LOWER("+chapter+".number_key) = ?)", bun.List(ids), w)
	}
	return sel, nil
}

// searchWords splits a query, leaving out "chapter" and "ch." before a number.
func searchWords(query string) []string {
	var out []string
	fields := strings.Fields(strings.ToLower(query))
	for i, w := range fields {
		if i+1 < len(fields) && (w == "chapter" || w == "ch" || w == "ch.") {
			if _, err := strconv.ParseFloat(fields[i+1], 64); err == nil {
				continue
			}
		}
		out = append(out, w)
	}
	return out
}

// Values of the requester filter besides a user's id.
const (
	ByAuto    = "auto"
	ByAPIKey  = "apikey"
	ByAdmin   = "admin"   // someone on a server without sign-in
	ByUnknown = "unknown" // from before it was recorded
)

// RequesterValue is the filter value that finds by's rows.
func RequesterValue(by model.RequestedBy) string {
	switch {
	case by.UserID != nil:
		return strconv.FormatInt(*by.UserID, 10)
	case by.Via == "":
		return ByUnknown
	case by.Via == model.ViaAuto:
		return ByAuto
	case by.Via == model.ViaAPIKey:
		return ByAPIKey
	}
	return ByAdmin
}

// WhereRequester limits sel to the rows of table alias asked for by value
// (see RequesterValue); "" is anyone, anything unknown matches nothing.
func WhereRequester(sel *bun.SelectQuery, alias, value string) *bun.SelectQuery {
	by, via := alias+".requested_by", alias+".requested_via"
	switch value {
	case "":
		return sel
	case ByUnknown:
		return sel.Where(by+" IS NULL AND "+via+" = ?", "")
	case ByAuto, ByAPIKey:
		return sel.Where(by+" IS NULL AND "+via+" = ?", value)
	case ByAdmin:
		return sel.Where(by+" IS NULL AND "+via+" NOT IN (?)", bun.List([]string{"", model.ViaAuto, model.ViaAPIKey}))
	}
	id, err := strconv.ParseInt(value, 10, 64)
	if err != nil {
		return sel.Where("1 = 0")
	}
	return sel.Where(by+" = ?", id)
}
