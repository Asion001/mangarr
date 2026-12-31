// Package crash turns a panic into an error. A panic in a goroutine of its
// own stops the whole server, so work on what other sites and people send
// (a site's pages, images) keeps its panics to itself.
package crash

import (
	"fmt"
	"log/slog"
	"runtime/debug"
)

// Into is deferred by a function with a named error result: when it panics,
// the panic is logged with its stack and returned as the error.
//
//	defer crash.Into(&err)
func Into(err *error) {
	if r := recover(); r != nil {
		slog.Error("recovered from a panic", "panic", r, "stack", string(debug.Stack()))
		*err = fmt.Errorf("mangarr ran into a bug: %v", r)
	}
}

// Logged is deferred by background work nobody waits for: its panic is
// logged, and only that piece of work is lost.
func Logged() {
	if r := recover(); r != nil {
		slog.Error("recovered from a panic", "panic", r, "stack", string(debug.Stack()))
	}
}
