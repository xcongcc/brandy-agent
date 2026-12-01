//go:build unix

package mcp

import (
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
)

// A FIFO at .pi/mcp.json would block open until a writer appears. Listing
// must reject it instead; a regression hangs until the test timeout.
func TestListRejectsProjectFIFO(t *testing.T) {
	agentDir := t.TempDir()
	t.Setenv("PI_CODING_AGENT_DIR", agentDir)
	write(t, filepath.Join(agentDir, "mcp.json"), personalMCP)
	workspace := t.TempDir()
	if err := os.MkdirAll(filepath.Join(workspace, ".pi"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := syscall.Mkfifo(filepath.Join(workspace, ".pi", "mcp.json"), 0o600); err != nil {
		t.Skipf("mkfifo not available: %v", err)
	}
	for _, trusted := range []bool{false, true} {
		_, err := List(workspace, trusted)
		if err == nil || !strings.Contains(err.Error(), "not a regular file") {
			t.Fatalf("trusted=%t: err = %v", trusted, err)
		}
	}
	if err := SetEnabled(workspace, "docs", false, true, true); err == nil || !strings.Contains(err.Error(), "not a regular file") {
		t.Fatalf("write: err = %v", err)
	}
}
