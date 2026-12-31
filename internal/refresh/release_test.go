package refresh

import (
	"testing"
	"time"

	"github.com/Asion001/mangarr/internal/model"
)

func TestSameRelease(t *testing.T) {
	id, sameID, otherID := int64(1), int64(1), int64(2)
	at := time.Date(2026, 5, 1, 12, 0, 0, 0, time.UTC)
	was := model.ChapterRelease{ChapterID: &id, Name: "Ch. 1", UploadDate: &at}
	is := was
	is.ChapterID = &sameID
	if !sameRelease(&was, &is) {
		t.Error("nothing changed, but the release would be written")
	}
	for name, change := range map[string]func(*model.ChapterRelease){
		"chapter": func(r *model.ChapterRelease) { r.ChapterID = &otherID },
		"mapped":  func(r *model.ChapterRelease) { r.ChapterID = nil },
		"name":    func(r *model.ChapterRelease) { r.Name = "Ch. 1 v2" },
		"removed": func(r *model.ChapterRelease) { r.Removed = true },
		"date":    func(r *model.ChapterRelease) { r.UploadDate = nil },
	} {
		r := was
		change(&r)
		if sameRelease(&was, &r) {
			t.Errorf("%s changed, but the release wouldn't be written", name)
		}
	}
	soon, later := at.Add(3*time.Minute), at.Add(48*time.Hour)
	if !sameUpload(&at, &soon) || sameUpload(&at, &later) || sameUpload(nil, &at) || !sameUpload(nil, nil) {
		t.Error("upload dates compared wrongly")
	}
}
