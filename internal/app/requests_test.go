package app_test

import (
	"context"
	"errors"
	"html"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/Asion001/mangarr/internal/access"
	"github.com/Asion001/mangarr/internal/auth"
	"github.com/Asion001/mangarr/internal/dbtest"
	"github.com/Asion001/mangarr/internal/events"
	"github.com/Asion001/mangarr/internal/imports"
	"github.com/Asion001/mangarr/internal/metadataagg"
	"github.com/Asion001/mangarr/internal/model"
	"github.com/Asion001/mangarr/internal/modules"
	"github.com/Asion001/mangarr/internal/modules/metadata"
	"github.com/Asion001/mangarr/internal/modules/notify"
	"github.com/Asion001/mangarr/internal/modules/source"
	"github.com/Asion001/mangarr/internal/requests"
	"github.com/Asion001/mangarr/internal/series"
	"github.com/Asion001/mangarr/internal/settings"
	"github.com/Asion001/mangarr/internal/testutil/fakesource"
)

// fakeMeta is a metadata provider with fixed series.
type fakeMeta struct{}

var fakeMetaSeries = map[string]metadata.SeriesMetadata{
	"42": {Provider: "fakemeta", ID: "42", Title: "Blue Lock", Year: 2018, ExternalIDs: map[string]string{"mangaupdates": "bl"}},
	"7":  {Provider: "fakemeta", ID: "7", Title: "Kaiju No. 8", Year: 2020},
	"9":  {Provider: "fakemeta", ID: "9", Title: "Dandadan", Year: 2021},
}

func (fakeMeta) Test(context.Context) error { return nil }
func (fakeMeta) Search(_ context.Context, q string, _ int) ([]metadata.SeriesMetadata, error) {
	var out []metadata.SeriesMetadata
	for _, md := range fakeMetaSeries {
		if strings.Contains(strings.ToLower(md.Title), strings.ToLower(q)) {
			out = append(out, md)
		}
	}
	return out, nil
}
func (fakeMeta) Get(_ context.Context, id string) (*metadata.SeriesMetadata, error) {
	md, ok := fakeMetaSeries[id]
	if !ok {
		return nil, errors.New("not found")
	}
	return &md, nil
}

// captured collects messages sent to capture targets, by target name.
var captured = struct {
	sync.Mutex
	m map[string][]notify.Message
}{m: map[string][]notify.Message{}}

type captureNotify struct{ name string }

func (c captureNotify) Test(context.Context) error { return nil }
func (c captureNotify) Send(_ context.Context, msg notify.Message) error {
	captured.Lock()
	defer captured.Unlock()
	captured.m[c.name] = append(captured.m[c.name], msg)
	return nil
}

func capturedFor(name string) []notify.Message {
	captured.Lock()
	defer captured.Unlock()
	return append([]notify.Message(nil), captured.m[name]...)
}

func init() {
	modules.Register(&modules.Implementation{Kind: modules.KindMetadata, Name: "fakemeta", DisplayName: "Fake metadata",
		Settings: func() any { return &struct{}{} },
		New:      func(modules.Deps, any) (modules.Instance, error) { return fakeMeta{}, nil }})
	modules.Register(&modules.Implementation{Kind: modules.KindNotify, Name: "capture", DisplayName: "Capture",
		Settings: func() any { return &struct{}{} },
		New:      func(d modules.Deps, _ any) (modules.Instance, error) { return captureNotify{d.Name}, nil }})
}

func hasTitle(msgs []notify.Message, prefix string) bool {
	for _, m := range msgs {
		if strings.HasPrefix(m.Title, prefix) {
			return true
		}
	}
	return false
}

// TestRequests: friends ask for series; asking twice joins; adding the
// series approves it and the first chapter makes it available, with each
// step on the requesters' own notification targets and the new request on
// the install's.
func TestRequests(t *testing.T) {
	for name, dsn := range dbtest.DSNs(t) {
		t.Run(name, func(t *testing.T) { testRequests(t, dsn) })
	}
}

func testRequests(t *testing.T, dsn string) {
	captured.Lock()
	captured.m = map[string][]notify.Message{}
	captured.Unlock()
	sc := fakesource.NewScenario("requests")
	sc.Sources = []source.SourceInfo{{ID: "A", Name: "Source A", Lang: "en"}, {ID: "R", Name: "Source R", Lang: "ru"}}
	sc.AddManga(&fakesource.Manga{SourceID: "R", URL: "/bl-ru", Title: "Blue Lock", Status: source.StatusOngoing})
	sc.AddManga(&fakesource.Manga{SourceID: "A", URL: "/bl", Title: "Blue Lock", Status: source.StatusOngoing, Chapters: []fakesource.Chapter{
		{URL: "/bl/1", Name: "Chapter 1", Number: 1, Uploaded: time.Now()}}})
	sc.AddManga(&fakesource.Manga{SourceID: "A", URL: "/k8", Title: "Kaiju No. 8", Status: source.StatusOngoing, Chapters: []fakesource.Chapter{
		{URL: "/k8/1", Name: "Chapter 1", Number: 1, Uploaded: time.Now()}}})
	sc.AddManga(&fakesource.Manga{SourceID: "A", URL: "/dd", Title: "Dandadan", Status: source.StatusOngoing, Chapters: []fakesource.Chapter{
		{URL: "/dd/1", Name: "Chapter 1", Number: 1, Uploaded: time.Now()}}})
	e := newTestApp(t, dsn)
	e.App.Notifications.DigestQuiet = 50 * time.Millisecond
	src := e.addFakeModule(t, "requests")
	meta := &model.ProviderDefinition{Kind: "metadata", Implementation: "fakemeta", Name: "Meta", Enabled: true}
	if err := e.App.Modules.Create(e.Ctx, meta); err != nil {
		t.Fatal(err)
	}
	ctx := e.Ctx
	admin, err := e.App.Auth.CreateUser(ctx, auth.NewUser{Username: "boss", Password: "boss-pass-1"})
	if err != nil {
		t.Fatal(err)
	}
	ann, _ := e.App.Auth.CreateUser(ctx, auth.NewUser{Username: "ann", Password: "ann-pass-1"})
	bob, _ := e.App.Auth.CreateUser(ctx, auth.NewUser{Username: "bob", Password: "bob-pass-1"})
	pBoss, _ := e.App.Auth.UserPrincipal(ctx, admin.ID)
	pAnn, _ := e.App.Auth.UserPrincipal(ctx, ann.ID)
	pBob, _ := e.App.Auth.UserPrincipal(ctx, bob.ID)
	if !pAnn.Can(access.RequestsCreate) || requests.Manages(pAnn) {
		t.Fatalf("Users group permissions %v", pAnn.Perms)
	}
	if err := e.App.Modules.Create(ctx, &model.ProviderDefinition{Kind: "notify", Implementation: "capture", Name: "install", Enabled: true,
		Events: []string{"request.created", "chapter.imported"}}); err != nil {
		t.Fatal(err)
	}
	// Ann and Bob linked Telegram; their chats are named after their phones
	tg := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_ = r.ParseForm()
		if strings.HasSuffix(r.URL.Path, "/sendMessage") {
			title, rest, _ := strings.Cut(strings.TrimPrefix(r.Form.Get("text"), "<b>"), "</b>")
			body, _, _ := strings.Cut(strings.TrimPrefix(rest, "\n"), "\n")
			captured.Lock()
			captured.m[r.Form.Get("chat_id")] = append(captured.m[r.Form.Get("chat_id")], notify.Message{Title: html.UnescapeString(title), Body: html.UnescapeString(body)})
			captured.Unlock()
		} else if strings.HasSuffix(r.URL.Path, "/getUpdates") {
			time.Sleep(20 * time.Millisecond)
		}
		_, _ = io.WriteString(w, `{"ok":true,"result":[]}`)
	}))
	t.Cleanup(tg.Close)
	bots := settings.DefaultMessenger()
	bots.Telegram.Enabled, bots.Telegram.BotToken, bots.Telegram.APIURL = true, "token", tg.URL
	if err := e.App.Settings.Set(ctx, settings.KeyMessenger, bots); err != nil {
		t.Fatal(err)
	}
	now := time.Now().UTC()
	links := []model.MessengerLink{
		{UserID: ann.ID, Kind: model.MessengerTelegram, ExternalID: "ann-phone", Mode: model.DeliveryInstant, Events: events.PersonalEvents, Status: model.LinkActive, CreatedAt: now, UpdatedAt: now},
		{UserID: bob.ID, Kind: model.MessengerTelegram, ExternalID: "bob-phone", Mode: model.DeliveryInstant, Events: []string{events.RequestUpdated}, Status: model.LinkActive, CreatedAt: now, UpdatedAt: now},
	}
	if _, err := e.App.DB.NewInsert().Model(&links).Exec(ctx); err != nil {
		t.Fatal(err)
	}

	// Ann asks; Bob asks for the same one and joins her request
	v, joined, err := e.App.Requests.Create(ctx, pAnn, requests.CreateInput{ModuleID: meta.ID, MetaID: "42", Note: "please!"})
	if err != nil || joined || v.Status != model.RequestPending || v.Title != "Blue Lock" || v.Metadata.ExternalIDs["fakemeta"] != "42" {
		t.Fatalf("create %+v %v %v", v, joined, err)
	}
	waitFor(t, 5*time.Second, "the install hears about the request", func() bool { return hasTitle(capturedFor("install"), "New request: Blue Lock") })
	v2, joined, err := e.App.Requests.Create(ctx, pBob, requests.CreateInput{ModuleID: meta.ID, MetaID: "42", Note: ""})
	if err != nil || !joined || v2.ID != v.ID || v2.Count != 2 {
		t.Fatalf("join %+v %v %v", v2, joined, err)
	}
	if len(v2.Requesters) != 1 || v2.Requesters[0].Name != "bob" {
		t.Fatalf("others' names are shown to a requester: %+v", v2.Requesters)
	}
	all, _ := e.App.Requests.List(ctx, pBoss, requests.Filter{All: true})
	if len(all) != 1 || len(all[0].Requesters) != 2 {
		t.Fatalf("manager's list %+v", all)
	}
	if mine, _ := e.App.Requests.List(ctx, pAnn, requests.Filter{All: true}); len(mine) != 1 || !mine[0].Mine {
		t.Fatalf("ann's list %+v", mine)
	}

	// the boss adds it: approved, and both follow the series
	ser, err := e.App.Series.Add(e.App.Requests.For(access.With(ctx, pBoss), v.ID), series.AddRequest{Metadata: &metadataagg.Ref{ModuleID: meta.ID, Provider: "fakemeta", ID: "42"},
		Sources:      []series.SourceLink{{ModuleID: src, SourceID: "A", URL: "/bl", SourceName: "Source A", Lang: "en"}},
		RootFolderID: e.RFID, Monitor: model.MonitorNone, NoRefresh: true})
	if err != nil {
		t.Fatal(err)
	}
	// Ann asked for it, the boss added it
	if ser.AddedBy == nil || *ser.AddedBy != admin.ID || ser.AddedVia != model.ViaManual {
		t.Fatalf("added by %v %q", ser.AddedBy, ser.AddedVia)
	}
	if err := e.App.Requests.Link(ctx, v.ID, ser.ID, pBoss); err != nil {
		t.Fatal(err)
	}
	waitFor(t, 5*time.Second, "approved", func() bool {
		r, _ := e.App.Requests.Get(ctx, pBoss, v.ID)
		return r.Status == model.RequestApproved && r.SeriesID != nil && *r.SeriesID == ser.ID && r.HandledBy == "boss"
	})
	waitFor(t, 5*time.Second, "ann hears it was approved", func() bool { return hasTitle(capturedFor("ann-phone"), "Approved: Blue Lock") })
	if n := strings.Count(titles(capturedFor("ann-phone")), "Approved"); n != 1 {
		t.Fatalf("approved told %d times: %s", n, titles(capturedFor("ann-phone")))
	}
	if n, _ := e.App.DB.NewSelect().Model((*model.Follow)(nil)).Where("series_id = ?", ser.ID).Count(ctx); n != 2 {
		t.Fatalf("followers %d", n)
	}
	if hasTitle(capturedFor("install"), "Approved") {
		t.Fatal("a personal message went to the install's target")
	}

	// the first chapter: available, and followers get the new chapter
	e.runCommand(t, "RefreshSeries", map[string]any{"seriesId": ser.ID})
	var chs []model.Chapter
	_ = e.App.DB.NewSelect().Model(&chs).Where("series_id = ?", ser.ID).Scan(ctx)
	e.runCommand(t, "SearchMissing", map[string]any{"seriesId": ser.ID, "chapterIds": []int64{chs[0].ID}, "explicit": true})
	waitFor(t, 20*time.Second, "available", func() bool {
		r, _ := e.App.Requests.Get(ctx, pAnn, v.ID)
		return r.Status == model.RequestAvailable
	})
	waitFor(t, 5*time.Second, "ann hears it's available; the install hears about the chapter", func() bool {
		return hasTitle(capturedFor("ann-phone"), "Available: Blue Lock") && hasTitle(capturedFor("install"), "Blue Lock: 1 new chapter")
	})
	// the chapter was out when the series was added: followers aren't told
	// about a series catching up, only about new releases
	if hasTitle(capturedFor("ann-phone"), "Blue Lock: 1 new chapter") {
		t.Fatalf("a follower was told about the backlog: %s", titles(capturedFor("ann-phone")))
	}
	waitFor(t, 5*time.Second, "bob hears it's available", func() bool { return hasTitle(capturedFor("bob-phone"), "Available: Blue Lock") })
	if hasTitle(capturedFor("bob-phone"), "Blue Lock: 1 new chapter") {
		t.Fatal("bob's target got chapters though it only wants request updates")
	}

	// asking for something in the library says so
	if _, _, err := e.App.Requests.Create(ctx, pAnn, requests.CreateInput{ModuleID: meta.ID, MetaID: "42", Note: ""}); !errors.As(err, new(requests.AvailableError)) {
		t.Fatalf("request for a series in the library: %v", err)
	}

	// another language of it: only one the server is set up for, and one
	// it has already is in the library
	if _, err := e.App.DB.NewInsert().Model(&model.RootFolder{Path: t.TempDir(), Languages: []string{"ru"}, CreatedAt: time.Now().UTC()}).Exec(ctx); err != nil {
		t.Fatal(err)
	}
	if _, _, err := e.App.Requests.Create(ctx, pAnn, requests.CreateInput{SeriesID: ser.ID, Language: "xx"}); !errors.As(err, new(requests.ValidationError)) {
		t.Fatalf("a language the server isn't set up for: %v", err)
	}
	if _, _, err := e.App.Requests.Create(ctx, pAnn, requests.CreateInput{SeriesID: ser.ID, Language: "en"}); !errors.As(err, new(requests.AvailableError)) {
		t.Fatalf("a language the title has: %v", err)
	}
	ru, joined, err := e.App.Requests.Create(ctx, pAnn, requests.CreateInput{SeriesID: ser.ID, Language: "ru"})
	if err != nil || joined || ru.Language != "ru" || ru.WorkID == nil || *ru.WorkID != ser.WorkID || ru.EditionOf != ser.ID || ru.Title != "Blue Lock" {
		t.Fatalf("language request %+v %v %v", ru, joined, err)
	}
	// the same language from the metadata search joins it
	if again, joined, err := e.App.Requests.Create(ctx, pBob, requests.CreateInput{ModuleID: meta.ID, MetaID: "42", Language: "ru"}); err != nil || !joined || again.ID != ru.ID {
		t.Fatalf("join the language request %+v %v %v", again, joined, err)
	}
	// adding the Russian edition fulfils it
	added, err := e.App.Series.AddEditions(ctx, series.AddEditionsRequest{WorkID: ser.WorkID, Monitor: model.MonitorNone, NoRefresh: true,
		Sources: []series.SourceLink{{ModuleID: src, SourceID: "R", URL: "/bl-ru", SourceName: "Source R", Lang: "ru"}}})
	if err != nil || len(added.Editions) != 1 {
		t.Fatalf("add the ru edition %+v %v", added, err)
	}
	waitFor(t, 5*time.Second, "the language request is approved", func() bool {
		r, _ := e.App.Requests.Get(ctx, pBoss, ru.ID)
		return r.Status == model.RequestApproved && r.SeriesID != nil && *r.SeriesID == added.Editions[0].ID
	})

	// chapters that are here but not monitored: ask for them to be downloaded
	if _, _, err := e.App.Requests.Create(ctx, pAnn, requests.CreateInput{SeriesID: ser.ID, Monitor: true}); !errors.As(err, new(requests.ValidationError)) {
		t.Fatalf("download request with nothing waiting: %v", err)
	}
	later := &model.Chapter{SeriesID: ser.ID, NumberKey: "2", NumberSort: 2, State: model.ChapterMissing, FirstSeenAt: now, UpdatedAt: now}
	if _, err := e.App.DB.NewInsert().Model(later).Exec(ctx); err != nil {
		t.Fatal(err)
	}
	dl, joined, err := e.App.Requests.Create(ctx, pAnn, requests.CreateInput{SeriesID: ser.ID, Monitor: true, Note: "please"})
	if err != nil || joined || dl.Kind != model.RequestKindMonitor || dl.SeriesID == nil || *dl.SeriesID != ser.ID || dl.Status != model.RequestPending {
		t.Fatalf("download request %+v %v %v", dl, joined, err)
	}
	if again, joined, err := e.App.Requests.Create(ctx, pBob, requests.CreateInput{SeriesID: ser.ID, Monitor: true}); err != nil || !joined || again.ID != dl.ID {
		t.Fatalf("join the download request %+v %v %v", again, joined, err)
	}
	if err := e.App.Requests.Monitor(ctx, dl.ID, pBoss); err != nil {
		t.Fatal(err)
	}
	var got model.Chapter
	if err := e.App.DB.NewSelect().Model(&got).Where("id = ?", later.ID).Scan(ctx); err != nil || !got.Monitored {
		t.Fatalf("chapter monitored %v %v", got.Monitored, err)
	}
	if r, _ := e.App.Requests.Get(ctx, pAnn, dl.ID); r.Status != model.RequestApproved {
		t.Fatalf("download request after monitoring %+v", r)
	}

	// declined, and withdrawn
	k, _, err := e.App.Requests.Create(ctx, pAnn, requests.CreateInput{ModuleID: meta.ID, MetaID: "7", Note: ""})
	if err != nil {
		t.Fatal(err)
	}
	if err := e.App.Requests.Decline(ctx, k.ID, "not licensed here", pBoss); err != nil {
		t.Fatal(err)
	}
	waitFor(t, 5*time.Second, "ann hears it was declined", func() bool {
		for _, m := range capturedFor("ann-phone") {
			if m.Title == "Declined: Kaiju No. 8" && strings.Contains(m.Body, "not licensed here") {
				return true
			}
		}
		return false
	})
	if err := e.App.Requests.Withdraw(ctx, k.ID, ann.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := e.App.Requests.Get(ctx, pBoss, k.ID); err != nil {
		t.Fatalf("a declined request stays for the record: %v", err)
	}
	p, _, _ := e.App.Requests.Create(ctx, pBob, requests.CreateInput{ModuleID: meta.ID, MetaID: "7", Note: ""})
	if err := e.App.Requests.Withdraw(ctx, p.ID, bob.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := e.App.Requests.Get(ctx, pBoss, p.ID); !errors.Is(err, requests.ErrNotFound) {
		t.Fatalf("a pending request nobody wants any more: %v", err)
	}

	// a group whose requests are added when a source is found automatically
	trusted := &model.Group{Name: "Trusted", Permissions: []string{access.RequestsCreate}, AutoApproveRequests: true, CreatedAt: time.Now()}
	if _, err := e.App.DB.NewInsert().Model(trusted).Exec(ctx); err != nil {
		t.Fatal(err)
	}
	carl, _ := e.App.Auth.CreateUser(ctx, auth.NewUser{Username: "carl", Password: "carl-pass-1", GroupID: trusted.ID})
	pCarl, _ := e.App.Auth.UserPrincipal(ctx, carl.ID)
	auto, _, err := e.App.Requests.Create(ctx, pCarl, requests.CreateInput{ModuleID: meta.ID, MetaID: "7", Note: ""})
	if err != nil {
		t.Fatal(err)
	}
	waitFor(t, 20*time.Second, "added automatically", func() bool {
		r, _ := e.App.Requests.Get(ctx, pCarl, auto.ID)
		return r.Status != model.RequestPending && r.SeriesID != nil && r.SeriesTitle == "Kaiju No. 8"
	})

	// a manager handles requests in bulk: the language of pending ones
	dd, _, err := e.App.Requests.Create(ctx, pAnn, requests.CreateInput{ModuleID: meta.ID, MetaID: "9"})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := e.App.Requests.SetLanguage(ctx, []int64{dd.ID}, "xx"); !errors.As(err, new(requests.ValidationError)) {
		t.Fatalf("bulk language the server isn't set up for: %v", err)
	}
	if n, err := e.App.Requests.SetLanguage(ctx, []int64{dd.ID, auto.ID}, "ru"); err != nil || n != 1 {
		t.Fatalf("bulk language changed %d (only the pending one): %v", n, err)
	}
	if n, err := e.App.Requests.SetLanguage(ctx, []int64{dd.ID}, ""); err != nil || n != 1 {
		t.Fatalf("back to the default languages: %d %v", n, err)
	}
	// adding them together: an import of requests, sources found first,
	// added with the import's options, each requester told once
	rs, err := e.App.Requests.ForBatch(ctx, []int64{dd.ID, auto.ID})
	if err != nil || len(rs) != 1 || rs[0].ID != dd.ID {
		t.Fatalf("requests for a batch = %+v %v", rs, err)
	}
	names, err := e.App.Requests.Names(ctx, []int64{dd.ID})
	if err != nil || len(names[dd.ID]) != 1 || names[dd.ID][0] != "ann" {
		t.Fatalf("names = %v %v", names, err)
	}
	imp, err := e.App.Imports.CreateFromRequests(ctx, rs, names)
	if err != nil || imp.Options.Monitor != model.MonitorAll || !imp.Options.TellRequesters || imp.Options.ReadState {
		t.Fatalf("import of requests = %+v %v", imp, err)
	}
	if err := e.App.Requests.InBatch(ctx, []int64{dd.ID}, imp.ID); err != nil {
		t.Fatal(err)
	}
	e.runCommand(t, "MapImport", map[string]any{"importId": imp.ID})
	entries, _, err := e.App.Imports.Entries(ctx, imp.ID, imports.EntryFilter{}, 0, 0)
	if err != nil || len(entries) != 1 || entries[0].State != model.EntryReady || entries[0].Data.RequestID != dd.ID || entries[0].Data.Categories[0] != "ann" {
		t.Fatalf("entries = %+v %v", entries, err)
	}
	before := len(capturedFor("ann-phone"))
	e.runCommand(t, "RunImport", map[string]any{"importId": imp.ID})
	waitFor(t, 10*time.Second, "linked in the batch", func() bool {
		r, _ := e.App.Requests.Get(ctx, pBoss, dd.ID)
		return r.Status != model.RequestPending && r.SeriesTitle == "Dandadan"
	})
	waitFor(t, 5*time.Second, "ann told once", func() bool { return hasTitle(capturedFor("ann-phone")[before:], "Added: 1 of your requests") })
	if hasTitle(capturedFor("ann-phone")[before:], "Approved: Dandadan") {
		t.Fatalf("a batch told per title: %s", titles(capturedFor("ann-phone")[before:]))
	}
}

func titles(msgs []notify.Message) string {
	var s []string
	for _, m := range msgs {
		s = append(s, m.Title)
	}
	return strings.Join(s, "; ")
}
