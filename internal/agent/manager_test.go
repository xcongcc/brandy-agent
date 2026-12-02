package agent

import (
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"testing"
)

func writeFakePi(t *testing.T, script string) string {
	t.Helper()
	if runtime.GOOS == "windows" {
		t.Skip("fake Pi uses a POSIX shell")
	}
	exe := filepath.Join(t.TempDir(), "pi")
	if err := os.WriteFile(exe, []byte(script), 0o700); err != nil {
		t.Fatal(err)
	}
	return exe
}

func writeSessionFile(t *testing.T, cwd string) string {
	t.Helper()
	dir := t.TempDir()
	t.Setenv("PI_CODING_AGENT_SESSION_DIR", dir)
	path := filepath.Join(dir, "chat.jsonl")
	if err := os.WriteFile(path, []byte(`{"type":"session","cwd":"`+cwd+`"}`+"\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	return path
}

// The first fake pi claims the "first" directory and never answers
// get_state, so its Start stays pending until a second Start stops it. The
// second records "overlap" if it starts before the first has exited.
const singleWriterPi = `#!/bin/sh
if mkdir first 2>/dev/null; then
  while IFS= read -r input; do :; done
  : > first-exited
  exit 0
fi
[ -f first-exited ] || : > overlap
IFS= read -r request || exit 1
printf '%s\n' '{"type":"response","id":"brandy-agent-1","command":"get_state","success":true,"data":{"sessionId":"second"}}'
while IFS= read -r input; do :; done
`

func TestStartStopsEarlierProcessOnSameFile(t *testing.T) {
	exe := writeFakePi(t, singleWriterPi)
	cwd := t.TempDir()
	path := writeSessionFile(t, cwd)
	starting := make(chan string, 4)
	m := NewManager(nil, fixedExecutable(exe), func(ev Event) {
		if ev.Kind == "status" && ev.Status == "starting" {
			starting <- ev.SessionID
		}
	})
	t.Cleanup(m.shutdown)

	type result struct {
		info SessionInfo
		err  error
	}
	first := make(chan result, 1)
	go func() {
		info, err := m.Start(t.Context(), StartRequest{Path: path, Cwd: cwd})
		first <- result{info, err}
	}()
	firstID := <-starting

	second, err := m.Start(t.Context(), StartRequest{Path: path, Cwd: cwd})
	if err != nil {
		t.Fatalf("second Start: %v", err)
	}
	stale := <-first
	if stale.err == nil {
		t.Fatalf("the earlier Start on the same file succeeded: %+v", stale.info)
	}
	if _, err := os.Stat(filepath.Join(cwd, "overlap")); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("two pi processes overlapped on one session file: %v", err)
	}
	if _, err := os.Stat(filepath.Join(cwd, "first-exited")); err != nil {
		t.Fatalf("the earlier process was not stopped: %v", err)
	}
	if m.info(firstID).ID != "" {
		t.Fatal("the earlier session is still registered")
	}
	if got := m.info(second.ID); got.ID != second.ID || got.File != path {
		t.Fatalf("second session = %+v", got)
	}
}

// Answers get_state, then refuses fork and clone the way pi does for an
// unknown entry id.
const rejectingPi = `#!/bin/sh
n=0
while IFS= read -r input; do
  n=$((n+1))
  case "$input" in
    *'"type":"fork"'*|*'"type":"clone"'*)
      printf '{"type":"response","id":"brandy-agent-%d","command":"fork","success":false,"error":"Invalid entry ID for forking"}\n' "$n" ;;
    *)
      printf '{"type":"response","id":"brandy-agent-%d","command":"get_state","success":true,"data":{"sessionId":"kept"}}\n' "$n" ;;
  esac
done
`

func TestForkAndCloneReportRejectionWithoutDroppingSession(t *testing.T) {
	exe := writeFakePi(t, rejectingPi)
	cwd := t.TempDir()
	path := writeSessionFile(t, cwd)
	m := NewManager(nil, fixedExecutable(exe), func(Event) {})
	t.Cleanup(m.shutdown)
	info, err := m.Start(t.Context(), StartRequest{Path: path, Cwd: cwd})
	if err != nil {
		t.Fatalf("Start: %v", err)
	}

	forked, err := m.Fork(t.Context(), info.ID, "live-1-0")
	if err != nil || forked.Rejected != "Invalid entry ID for forking" {
		t.Fatalf("Fork = %+v, %v; want a rejection result", forked, err)
	}
	cloned, err := m.Clone(t.Context(), info.ID)
	if err != nil || cloned.Rejected == "" {
		t.Fatalf("Clone = %+v, %v; want a rejection result", cloned, err)
	}
	if _, err := m.fetchState(t.Context(), info.ID, commandTimeout); err != nil {
		t.Fatalf("the session should stay usable after a rejection: %v", err)
	}
	if got := m.info(info.ID); got.File != path {
		t.Fatalf("session after rejection = %+v", got)
	}
}

// Reports a name on the first get_state and none after a fork, as pi does
// when the forked path has no rename.
const renamedThenForkedPi = `#!/bin/sh
n=0
while IFS= read -r input; do
  n=$((n+1))
  case "$input" in
    *'"type":"fork"'*)
      printf '{"type":"response","id":"brandy-agent-%d","command":"fork","success":true,"data":{}}\n' "$n" ;;
    *)
      if [ "$n" -eq 1 ]; then
        printf '{"type":"response","id":"brandy-agent-%d","command":"get_state","success":true,"data":{"sessionId":"named","sessionName":"Old name"}}\n' "$n"
      else
        printf '{"type":"response","id":"brandy-agent-%d","command":"get_state","success":true,"data":{"sessionId":"forked"}}\n' "$n"
      fi ;;
  esac
done
`

func TestForkTakesPiNameEvenWhenUnnamed(t *testing.T) {
	exe := writeFakePi(t, renamedThenForkedPi)
	cwd := t.TempDir()
	path := writeSessionFile(t, cwd)
	m := NewManager(nil, fixedExecutable(exe), func(Event) {})
	t.Cleanup(m.shutdown)
	info, err := m.Start(t.Context(), StartRequest{Path: path, Cwd: cwd})
	if err != nil {
		t.Fatalf("Start: %v", err)
	}
	if info.Name != "Old name" {
		t.Fatalf("Start name = %q", info.Name)
	}
	forked, err := m.Fork(t.Context(), info.ID, "entry-1")
	if err != nil {
		t.Fatalf("Fork: %v", err)
	}
	if forked.PiSessionID != "forked" || forked.Name != "" {
		t.Fatalf("Fork = %+v; want pi's unnamed fork", forked)
	}
}
