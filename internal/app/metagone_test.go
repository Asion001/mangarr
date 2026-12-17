package app_test

import (
	"context"
	"errors"
	"testing"

	"github.com/Asion001/mangarr/internal/dbtest"
	"github.com/Asion001/mangarr/internal/metadataagg"
	"github.com/Asion001/mangarr/internal/model"
	"github.com/Asion001/mangarr/internal/modules"
	"github.com/Asion001/mangarr/internal/modules/metadata"
	"github.com/Asion001/mangarr/internal/series"
)

// goneMeta is a provider that has dropped every series it once had.
type goneMeta struct{}

func (goneMeta) Test(context.Context) error { return nil }
func (goneMeta) Search(context.Context, string, int) ([]metadata.SeriesMetadata, error) {
	return nil, nil
}
func (goneMeta) Get(context.Context, string) (*metadata.SeriesMetadata, error) {
	return nil, metadata.ErrNotFound
}

func init() {
	modules.Register(&modules.Implementation{Kind: modules.KindMetadata, Name: "gonemeta", DisplayName: "gonemeta",
		Settings: func() any { return &struct{}{} },
		New:      func(modules.Deps, any) (modules.Instance, error) { return goneMeta{}, nil }})
}

// TestMetadataRefreshDropsGoneIDs: an id a provider no longer has is dropped
// on refresh instead of being asked for again every night, whether or not
// another provider still answers.
func TestMetadataRefreshDropsGoneIDs(t *testing.T) {
	e := newTestApp(t, dbtest.DSNs(t)["sqlite"])
	for i, impl := range []string{"topmeta", "gonemeta"} {
		def := &model.ProviderDefinition{Kind: "metadata", Implementation: impl, Name: impl, Enabled: true, Priority: i + 1}
		if err := e.App.Modules.Create(e.Ctx, def); err != nil {
			t.Fatal(err)
		}
	}
	mod := e.addFakeModule(t, "gone-metadata")
	add := func(title string, ids map[string]string) int64 {
		ser, err := e.App.Series.Add(e.Ctx, series.AddRequest{Title: title, RootFolderID: e.RFID, Monitor: model.MonitorNone, NoRefresh: true,
			Sources: []series.SourceLink{{ModuleID: mod, SourceID: "A", URL: "/A/" + title, SourceName: "Source A", Lang: "en"}}})
		if err != nil {
			t.Fatal(err)
		}
		ser.Metadata.ExternalIDs = ids
		if _, err := e.App.DB.NewUpdate().Model(ser).Column("metadata").WherePK().Exec(e.Ctx); err != nil {
			t.Fatal(err)
		}
		return ser.ID
	}
	both := add("Berserk", map[string]string{"topmeta": "topmeta:Berserk", "gonemeta": "41", "mal": "41"})
	only := add("Lost One", map[string]string{"gonemeta": "42", "mal": "42"})

	if _, err := e.App.Series.RefreshMetadata(e.Ctx, both); err != nil {
		t.Fatal(err)
	}
	got, _ := e.App.Series.Get(e.Ctx, both)
	if _, ok := got.Metadata.ExternalIDs["gonemeta"]; ok || got.Metadata.ExternalIDs["topmeta"] == "" || got.Metadata.ExternalIDs["mal"] != "41" {
		t.Fatalf("with another provider answering: ids %v", got.Metadata.ExternalIDs)
	}

	if _, err := e.App.Series.RefreshMetadata(e.Ctx, only); !errors.Is(err, metadataagg.ErrNoMetadata) {
		t.Fatalf("no provider answered, want ErrNoMetadata, got %v", err)
	}
	got, _ = e.App.Series.Get(e.Ctx, only)
	if _, ok := got.Metadata.ExternalIDs["gonemeta"]; ok || got.Metadata.ExternalIDs["mal"] != "42" {
		t.Fatalf("with no provider answering: ids %v", got.Metadata.ExternalIDs)
	}
}
