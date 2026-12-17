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
