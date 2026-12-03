//go:build !windows

package permtest

import (
	"os"
	"testing"
)

const (
	readAccess  os.FileMode = 0     // no access to the file
	writeAccess os.FileMode = 0o500 // read and search the directory, no writes
)

// deny sets path's mode bits to mode. Root ignores mode bits, so the test is
// skipped under root.
func deny(t testing.TB, path string, mode os.FileMode) func() error {
	t.Helper()
	if os.Geteuid() == 0 {
		t.Skip("root ignores POSIX permissions")
	}
	st, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(path, mode); err != nil {
		t.Fatal(err)
	}
	return func() error { return os.Chmod(path, st.Mode().Perm()) }
}
