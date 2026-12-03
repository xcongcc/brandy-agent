// Package ostest keeps tests independent of how the host lays out its
// temporary and home directories. It is imported only by tests.
package ostest

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"testing"
)

// UseCanonicalTempDir points the temporary directory at its canonical path,
// so t.TempDir returns paths with symbolic links resolved: /private/var on
// macOS, and long names instead of 8.3 short names such as RUNNER~1 on
// Windows. brandy keys trust decisions and settings by canonical workspace
// paths, as a workspace opened in the app is resolved, so a fixture that
// stores or compares a temporary path must use the same form. Call it from
// TestMain before m.Run.
func UseCanonicalTempDir() {
	dir, err := filepath.EvalSymlinks(os.TempDir())
	if err != nil {
		panic(fmt.Sprintf("resolve the temporary directory: %v", err))
	}
	// os.TempDir reads TMPDIR on Unix and TMP, then TEMP, on Windows.
	for _, name := range []string{"TMPDIR", "TMP", "TEMP"} {
		if err := os.Setenv(name, dir); err != nil {
			panic(err)
		}
	}
}

// SetHome makes dir the home directory for the rest of the test:
// os.UserHomeDir reads HOME on Unix and USERPROFILE on Windows, and Git reads
// HOME on both.
func SetHome(t testing.TB, dir string) {
	t.Helper()
	t.Setenv("HOME", dir)
	if runtime.GOOS == "windows" {
		t.Setenv("USERPROFILE", dir)
	}
}

// JSONPath returns path as a JSON string literal, quotes included. A fixture
// that writes a path into JSON must escape it: Windows paths hold
// backslashes.
func JSONPath(path string) string {
	data, err := json.Marshal(path)
	if err != nil {
		panic(err)
	}
	return string(data)
}
