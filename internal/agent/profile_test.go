package agent

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestStartRejectsOldProfileSession(t *testing.T) {
	t.Setenv("PI_CODING_AGENT_SESSION_DIR", t.TempDir())
	external := filepath.Join(t.TempDir(), "old-session.jsonl")
	if err := os.WriteFile(external, []byte(`{"type":"session"}`), 0600); err != nil {
		t.Fatal(err)
	}
	m := newTestManager(t, nil, nil, func(Event) {})
	t.Cleanup(m.shutdown)
	_, err := m.Start(t.Context(), StartRequest{Path: external})
	if err == nil || !strings.Contains(err.Error(), "not a session file in the current pi profile") {
		t.Fatalf("reopened a session outside the profile: %v", err)
	}
}

func TestStartBlocksSessionIDDiscoveryOfLinkedTerminalHistory(t *testing.T) {
	private := t.TempDir()
	t.Setenv("PI_CODING_AGENT_SESSION_DIR", private)
	old := filepath.Join(t.TempDir(), "old.jsonl")
	const original = `{"type":"session","id":"linked"}`
	if err := os.WriteFile(old, []byte(original), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(old, filepath.Join(private, "linked.jsonl")); err != nil {
		t.Skipf("cannot create fixture symbolic link: %v", err)
	}
	m := newTestManager(t, nil, nil, func(Event) {})
	t.Cleanup(m.shutdown)
	if _, err := m.Start(t.Context(), StartRequest{Cwd: t.TempDir(), ID: "linked"}); err == nil || !strings.Contains(err.Error(), "symbolic link") {
		t.Fatalf("new session did not block lookup scan: %v", err)
	}
	if got, err := os.ReadFile(old); err != nil || string(got) != original {
		t.Fatalf("linked terminal session changed: %q, %v", got, err)
	}
}
