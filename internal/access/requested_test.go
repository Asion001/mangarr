package access

import (
	"context"
	"testing"

	"github.com/Asion001/mangarr/internal/model"
)

// TestActorFrom: who does the work stays who started it, even when the work
// is for someone else.
func TestActorFrom(t *testing.T) {
	is := func(name string, got model.RequestedBy, id int64, via string) {
		t.Helper()
		if got.Via != via || (got.UserID == nil) != (id == 0) || (got.UserID != nil && *got.UserID != id) {
			t.Errorf("%s: %+v", name, got)
		}
	}
	bg := context.Background()
	is("nobody", ActorFrom(bg), 0, model.ViaAuto)

	admin := With(bg, &Principal{Kind: KindUser, UserID: 1})
	forAnn := WithBy(admin, ByUser(2, model.ViaRequest))
	is("the admin adds", ActorFrom(forAnn), 1, model.ViaManual)
	is("ann asked", ByFrom(forAnn), 2, model.ViaRequest)

	command := WithBy(WithBy(bg, ByUser(1, model.ViaManual)), ByUser(2, model.ViaRequest))
	is("the admin started the import", ActorFrom(command), 1, model.ViaManual)
	is("ann asked for the entry", ByFrom(command), 2, model.ViaRequest)
}
