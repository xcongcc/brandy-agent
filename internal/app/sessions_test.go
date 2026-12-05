package app

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"testing"

	"brandy-agent/internal/agent"
	"brandy-agent/internal/ostest"
	"brandy-agent/internal/pitest"
)

func TestSessionsDeleteHandoff(t *testing.T) {
	f := newPiFixture(t)
	pi := f.install("delete", "1.6.3")
	program := f.programs[pi]
	program.OnEOF = []pitest.Step{pitest.Marker("writer-eof")}
	f.programs[pi] = program
	pitest.Use(t, pitest.Script{Executables: f.programs})
	f.setPath(pi)
	cwd := t.TempDir()
	root := os.Getenv("PI_CODING_AGENT_SESSION_DIR")
	path := filepath.Join(root, "chat.jsonl")
	content := []byte(`{"type":"session","cwd":` + ostest.JSONPath(cwd) + "}\n")
	if err := os.WriteFile(path, content, 0o600); err != nil {
		t.Fatal(err)
	}
	outside := filepath.Join(cwd, "outside.jsonl")
	if err := os.WriteFile(outside, content, 0o600); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { agent.Shutdown(f.mgr) })
	ctx, cancel := context.WithTimeout(t.Context(), waitLimit)
	defer cancel()
	info, err := f.mgr.Start(ctx, agent.StartRequest{Path: path})
	if err != nil {
		t.Fatal(err)
	}
	s := NewSessions(f.mgr)
	calls := 0
	s.trash = func(got string) error {
		calls++
		if got != path {
			t.Errorf("trash path = %q, want %q", got, path)
		}
		if _, err := os.Stat(filepath.Join(cwd, "writer-eof")); err != nil {
			t.Errorf("trash before writer EOF: %v", err)
		}
		if _, err := f.mgr.GetCommands(ctx, info.ID); err == nil {
			t.Error("writer still registered during trash")
		}
		return os.Remove(path)
	}
	if err := s.Delete(ctx, outside); err == nil || calls != 0 {
		t.Fatalf("invalid path: err=%v calls=%d", err, calls)
	}
	cancelled, stop := context.WithCancel(ctx)
	stop()
	if err := s.Delete(cancelled, path); !errors.Is(err, context.Canceled) || calls != 0 {
		t.Fatalf("cancelled deletion: err=%v calls=%d", err, calls)
	}
	if _, err := f.mgr.GetCommands(ctx, info.ID); err != nil {
		t.Fatalf("cancelled deletion stopped writer: %v", err)
	}
	alias := root + string(filepath.Separator) + "." + string(filepath.Separator) + "chat.jsonl"
	if err := s.Delete(ctx, alias); err != nil || calls != 1 {
		t.Fatalf("Delete: err=%v calls=%d", err, calls)
	}
	if _, err := os.Stat(path); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("deleted path still exists: %v", err)
	}
}
