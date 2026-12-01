//go:build unix

package piconf

import (
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
)

// FIFOs at project config paths would block open until a writer appears.
// Inspect must report them instead; a regression hangs until the test
// timeout.
func TestInspectRejectsProjectFIFOs(t *testing.T) {
	setupAgent(t)
	ws := t.TempDir()
	if err := os.MkdirAll(filepath.Join(ws, ".pi"), 0o755); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"settings.json", "mcp.json"} {
		if err := syscall.Mkfifo(filepath.Join(ws, ".pi", name), 0o600); err != nil {
			t.Skipf("mkfifo not available: %v", err)
		}
	}
	snap, err := New(trustedStore(t, ws), nil).Inspect(ws)
	if err != nil {
		t.Fatal(err)
	}
	warnings := strings.Join(snap.Warnings, "\n")
	if !strings.Contains(warnings, ".pi/settings.json") || strings.Count(warnings, "not a regular file") != 2 {
		t.Fatalf("warnings = %q", snap.Warnings)
	}
}
