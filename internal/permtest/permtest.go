// Package permtest takes access to a file or directory away from the current
// user for the rest of a test, on Unix with mode bits and on Windows with a
// deny entry in the object's access control list. It is imported only by
// tests.
package permtest

import (
	"os"
	"sync"
	"testing"
)

// DenyRead makes the file at path unreadable for the current user until the
// returned function or the test's cleanup restores it. The test fails when
// the file can still be read. The test cannot run in parallel.
func DenyRead(t testing.TB, path string) (restore func()) {
	t.Helper()
	serial(t)
	restore = guard(t, deny(t, path, readAccess))
	if data, err := os.ReadFile(path); err == nil {
		t.Fatalf("permtest: %s is still readable (%d bytes)", path, len(data))
	}
	return restore
}

// DenyWrite stops the current user from creating entries in the directory
// dir until the returned function or the test's cleanup restores it. The test
// fails when a file can still be created there. The test cannot run in
// parallel.
func DenyWrite(t testing.TB, dir string) (restore func()) {
	t.Helper()
	serial(t)
	restore = guard(t, deny(t, dir, writeAccess))
	if f, err := os.CreateTemp(dir, ".permtest-*"); err == nil {
		name := f.Name()
		_ = f.Close()
		_ = os.Remove(name)
		t.Fatalf("permtest: %s is still writable", dir)
	}
	return restore
}

// serial makes a parallel test panic: on Windows the denial changes the
// process token, which a parallel test's restore could undo.
func serial(t testing.TB) {
	t.Setenv("BRANDY_AGENT_PERMTEST", "1")
}

// guard runs restore once, from the caller or from the test's cleanup.
func guard(t testing.TB, restore func() error) func() {
	var once sync.Once
	run := func() {
		once.Do(func() {
			if err := restore(); err != nil {
				t.Errorf("permtest: restore access: %v", err)
			}
		})
	}
	t.Cleanup(run)
	return run
}
