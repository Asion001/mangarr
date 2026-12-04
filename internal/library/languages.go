package library

import (
	"context"
	"errors"
	"fmt"
	"path"
	"path/filepath"
	"sort"
	"strings"

	"github.com/Asion001/mangarr/internal/model"
	"github.com/Asion001/mangarr/internal/settings"
)

// AnyLanguage is the old language of the automatic root folder, still
// accepted in MANGARR_ROOT_FOLDERS and storage.json ("|*"): a library for
// any language with a subfolder per language.
const AnyLanguage = "*"

// NoFolderError means no library takes a language.
type NoFolderError struct{ Language string }

func (e NoFolderError) Error() string {
	return fmt.Sprintf("no library takes %q: add the language to one in Settings → Media management, or make one for any language", e.Language)
}

// NormalizeLanguage lower-cases a language code. Multi-language catalog codes
// ("all", "multi") are not an edition language and come back empty.
func NormalizeLanguage(lang string) string {
	lang = strings.ToLower(strings.TrimSpace(lang))
	if lang == "all" || lang == "multi" {
		return ""
	}
	return lang
}

// Settings returns the settings store (for callers that need language defaults).
func (l *Library) Settings() *settings.Store { return l.settings }

// Accepts reports whether a library takes titles in lang.
func Accepts(rf *model.RootFolder, lang string) bool {
	if len(rf.Languages) == 0 {
		return true
	}
	lang = NormalizeLanguage(lang)
	for _, l := range rf.Languages {
		if NormalizeLanguage(l) == lang {
			return true
		}
	}
	return false
}

// LibrariesFor lists the libraries that take titles in lang, best first:
// the ones that list it, then the ones for any language (those with a
// subfolder per language first), the oldest first among equals.
func (l *Library) LibrariesFor(ctx context.Context, lang string) ([]model.RootFolder, error) {
	lang = NormalizeLanguage(lang)
	var all []model.RootFolder
	if err := l.db.NewSelect().Model(&all).Order("id").Scan(ctx); err != nil {
		return nil, err
	}
	rank := func(rf *model.RootFolder) int {
		switch {
		case len(rf.Languages) > 0:
			return 0
		case rf.LanguageFolders:
			return 1
		}
		return 2
	}
	out := []model.RootFolder{}
	for i := range all {
		if Accepts(&all[i], lang) {
			out = append(out, all[i])
		}
	}
	sort.SliceStable(out, func(i, j int) bool { return rank(&out[i]) < rank(&out[j]) })
	return out, nil
}

// FolderForLanguage is the library a title in lang goes to when nobody
// picked one: the first of LibrariesFor.
func (l *Library) FolderForLanguage(ctx context.Context, lang string) (*model.RootFolder, error) {
	lang = NormalizeLanguage(lang)
	if lang == "" || lang == AnyLanguage {
		return nil, errors.New("pick a language for this edition")
	}
	list, err := l.LibrariesFor(ctx, lang)
	if err != nil {
		return nil, err
	}
	if len(list) == 0 {
		return nil, NoFolderError{Language: lang}
	}
	return &list[0], nil
}

// PlanFolder says where a language's titles go: the folder new titles in
// it are made in.
func (l *Library) PlanFolder(ctx context.Context, lang string) (path string, exists bool, err error) {
	rf, err := l.FolderForLanguage(ctx, lang)
	if err != nil {
		return "", false, err
	}
	dir := rf.Path
	if rf.LanguageFolders {
		dir = filepath.Join(dir, NormalizeLanguage(lang))
	}
	return dir, true, nil
}

// SeriesFolder is a new title's path inside its library: its folder name,
// under its language's folder when the library keeps one per language.
func SeriesFolder(rf *model.RootFolder, lang, name string) string {
	if lang = NormalizeLanguage(lang); rf.LanguageFolders && lang != "" {
		return path.Join(lang, name)
	}
	return name
}

// Renamed is a title's path with its own folder renamed, under the same
// language folder.
func Renamed(rel, name string) string {
	if dir := path.Dir(filepath.ToSlash(rel)); dir != "." {
		return path.Join(dir, name)
	}
	return name
}

// FolderOf is the title's own folder name, without a language folder.
func FolderOf(rel string) string { return path.Base(filepath.ToSlash(rel)) }

// NameLibraries gives libraries without a name their folder's name. It
// runs at every start and only fills blanks.
func (l *Library) NameLibraries(ctx context.Context) error {
	var roots []model.RootFolder
	if err := l.db.NewSelect().Model(&roots).Where("name = ''").Scan(ctx); err != nil {
		return err
	}
	for _, rf := range roots {
		if _, err := l.db.NewUpdate().Model((*model.RootFolder)(nil)).Set("name = ?", DefaultName(rf.Path)).Where("id = ?", rf.ID).Exec(ctx); err != nil {
			return err
		}
	}
	return nil
}

// DefaultName names a library after its folder.
func DefaultName(p string) string { return model.DefaultLibraryName(p) }
