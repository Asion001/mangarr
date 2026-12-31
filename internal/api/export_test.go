package api

import (
	"testing"
	"time"
)

// SetLeaseWait shortens how long an empty lease waits, for the test.
func SetLeaseWait(t *testing.T, d time.Duration) {
	old := leaseWait
	leaseWait = d
	t.Cleanup(func() { leaseWait = old })
}

// SetEventsPing changes how often event streams check their account, and
// returns how to change it back.
func SetEventsPing(d time.Duration) func() {
	old := eventsPing
	eventsPing = d
	return func() { eventsPing = old }
}
