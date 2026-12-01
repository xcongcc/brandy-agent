package probetest

import "testing"

func RunChild() {}

func HeldOutput[T any](t *testing.T, _ string, _ func(string) func() T) T {
	t.Helper()
	t.Skip("POSIX shell fixture")
	var zero T
	return zero
}
