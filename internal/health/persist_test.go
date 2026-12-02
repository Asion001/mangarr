package health

import (
	"testing"
	"time"

	"github.com/Asion001/mangarr/internal/dbtest"
	"github.com/Asion001/mangarr/internal/events"
	"github.com/Asion001/mangarr/internal/settings"
)

// TestRestartDoesNotReannounce: an issue announced before a restart is not
// announced again by the new run, and is still restored when it clears.
func TestRestartDoesNotReannounce(t *testing.T) {
	d := dbtest.SQLite(t)
	st := settings.NewStore(d)
	issue := []Check{{Source: "Sources", Type: Warning, Message: "Example: login expired"}}

	run := func() (*Checker, *[]events.Event) {
		bus := events.NewBus()
		var got []events.Event
		bus.Subscribe(func(e events.Event) { got = append(got, e) }, events.HealthIssue, events.HealthRestored)
		c := New(d, bus, nil, st, nil)
		c.now = func() time.Time { return time.Date(2026, 1, 1, 12, 0, 0, 0, time.UTC) }
		return c, &got
	}

	first, got := run()
	first.record(issue)
	if len(*got) != 1 || (*got)[0].Type != events.HealthIssue {
		t.Fatalf("first run: %v", *got)
	}

	second, got := run() // the restart
	second.record(issue)
	if len(*got) != 0 {
		t.Fatalf("announced again after a restart: %v", *got)
	}
	second.record(nil)
	if len(*got) != 1 || (*got)[0].Type != events.HealthRestored {
		t.Fatalf("restore after a restart: %v", *got)
	}

	third, got := run()
	third.record(issue)
	if len(*got) != 1 || (*got)[0].Type != events.HealthIssue {
		t.Fatalf("a new failure after it was restored should be announced: %v", *got)
	}
}
