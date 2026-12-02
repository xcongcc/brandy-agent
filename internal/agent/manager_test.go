package agent

import (
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"testing"

	"brandy-agent/internal/settings"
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

// Records the bridge environment in the project directory, then answers
// get_state.
const envRecordingPi = `#!/bin/sh
printf 'gate=%s\nmode=%s\n' "$BRANDY_AGENT_GUARD" "$BRANDY_AGENT_PERMISSION_MODE" > "$BRANDY_AGENT_WORKSPACE/env"
printf '%s' "$BRANDY_AGENT_AUTO_TITLE" > "$BRANDY_AGENT_WORKSPACE/auto-title"
IFS= read -r request || exit 1
printf '%s\n' '{"type":"response","id":"brandy-agent-1","command":"get_state","success":true,"data":{"sessionId":"s"}}'
while IFS= read -r input; do :; done
`

func TestStartPassesGuardGateAndPermissionMode(t *testing.T) {
	exe := writeFakePi(t, envRecordingPi)
	store, err := settings.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	readEnv := func(t *testing.T, cwd string) string {
		t.Helper()
		data, err := os.ReadFile(filepath.Join(cwd, "env"))
		if err != nil {
			t.Fatal(err)
		}
		return string(data)
	}
	for _, tc := range []struct {
		name, gate, defaultMode, requested, want string
	}{
		{"default mode from settings", "on", "smart", "", "gate=on\nmode=smart\n"},
		{"full access default", "on", "allow", "", "gate=on\nmode=allow\n"},
		{"auto default", "on", "auto", "", "gate=on\nmode=auto\n"},
		{"requested auto wins over the default", "on", "allow", "auto", "gate=on\nmode=auto\n"},
		{"requested mode wins over the default", "on", "smart", "allow", "gate=on\nmode=allow\n"},
		{"gate off still carries the mode", "off", "allow", "", "gate=off\nmode=allow\n"},
		{"unknown gate is off", "smart", "smart", "", "gate=off\nmode=smart\n"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if err := store.Update(func(c *settings.Settings) error {
				c.Permissions.Policy = settings.PermissionPolicy(tc.defaultMode)
				return nil
			}); err != nil {
				t.Fatal(err)
			}
			m := NewManager(store, fixedExecutable(exe), func(Event) {})
			t.Cleanup(m.shutdown)
			m.setGuardGate(tc.gate)
			cwd := t.TempDir()
			if _, err := m.Start(t.Context(), StartRequest{Cwd: cwd, PermissionMode: tc.requested}); err != nil {
				t.Fatalf("Start: %v", err)
			}
			if got := readEnv(t, cwd); got != tc.want {
				t.Fatalf("env = %q, want %q", got, tc.want)
			}
		})
	}

	t.Run("resume uses the default at that moment", func(t *testing.T) {
		m := NewManager(store, fixedExecutable(exe), func(Event) {})
		t.Cleanup(m.shutdown)
		m.setGuardGate("on")
		if err := store.Update(func(c *settings.Settings) error {
			c.Permissions.Policy = settings.PolicyAllow
			return nil
		}); err != nil {
			t.Fatal(err)
		}
		cwd := t.TempDir()
		path := writeSessionFile(t, cwd)
		if _, err := m.Start(t.Context(), StartRequest{Path: path}); err != nil {
			t.Fatalf("Start: %v", err)
		}
		if got := readEnv(t, cwd); got != "gate=on\nmode=allow\n" {
			t.Fatalf("env = %q", got)
		}
	})
}

func TestStartPassesAutoTitleSetting(t *testing.T) {
	exe := writeFakePi(t, envRecordingPi)
	store, err := settings.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	start := func(t *testing.T, store *settings.Store) string {
		t.Helper()
		m := NewManager(store, fixedExecutable(exe), func(Event) {})
		t.Cleanup(m.shutdown)
		cwd := t.TempDir()
		if _, err := m.Start(t.Context(), StartRequest{Cwd: cwd}); err != nil {
			t.Fatalf("Start: %v", err)
		}
		data, err := os.ReadFile(filepath.Join(cwd, "auto-title"))
		if err != nil {
			t.Fatal(err)
		}
		return string(data)
	}
	if got := start(t, store); got != "on" {
		t.Fatalf("default auto title = %q, want on", got)
	}
	if err := store.Update(func(c *settings.Settings) error {
		c.AutoTitle = false
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	if got := start(t, store); got != "off" {
		t.Fatalf("auto title after turning it off = %q, want off", got)
	}
}

func TestStartRejectsPermissionModeBeforeSpawning(t *testing.T) {
	m := NewManager(nil, nil, func(Event) {})
	t.Cleanup(m.shutdown)
	if _, err := m.Start(t.Context(), StartRequest{Path: "existing.jsonl", PermissionMode: "allow"}); err == nil || !strings.Contains(err.Error(), "new session") {
		t.Fatalf("a resumed session must keep its own mode, got %v", err)
	}
	for _, mode := range []string{"ask", "Auto", "off", "Allow"} {
		if _, err := m.Start(t.Context(), StartRequest{Cwd: t.TempDir(), PermissionMode: mode}); err == nil || !strings.Contains(err.Error(), "unknown permission mode") {
			t.Fatalf("mode %q: got %v", mode, err)
		}
	}
}

// Answers get_state, returns two queued texts for clear_queue, and records
// every command it receives in the project directory.
const queuePi = `#!/bin/sh
n=0
while IFS= read -r input; do
  n=$((n+1))
  printf '%s\n' "$input" >> commands
  case "$input" in
    *'"type":"clear_queue"'*)
      printf '{"type":"response","id":"brandy-agent-%d","command":"clear_queue","success":true,"data":{"steering":["Change direction"],"followUp":["Summarize when finished"]}}\n' "$n" ;;
    *'"type":"abort_retry"'*)
      printf '{"type":"response","id":"brandy-agent-%d","command":"abort_retry","success":true}\n' "$n" ;;
    *)
      printf '{"type":"response","id":"brandy-agent-%d","command":"get_state","success":true,"data":{"sessionId":"q"}}\n' "$n" ;;
  esac
done
`

func TestClearQueueReturnsQueuedTextAndAbortRetrySendsItsCommand(t *testing.T) {
	exe := writeFakePi(t, queuePi)
	cwd := t.TempDir()
	path := writeSessionFile(t, cwd)
	m := NewManager(nil, fixedExecutable(exe), func(Event) {})
	t.Cleanup(m.shutdown)
	info, err := m.Start(t.Context(), StartRequest{Path: path, Cwd: cwd})
	if err != nil {
		t.Fatalf("Start: %v", err)
	}

	queued, err := m.ClearQueue(t.Context(), info.ID)
	if err != nil {
		t.Fatalf("ClearQueue: %v", err)
	}
	if !slices.Equal(queued.Steering, []string{"Change direction"}) ||
		!slices.Equal(queued.FollowUp, []string{"Summarize when finished"}) {
		t.Fatalf("ClearQueue = %+v", queued)
	}
	if err := m.AbortRetry(t.Context(), info.ID); err != nil {
		t.Fatalf("AbortRetry: %v", err)
	}
	data, err := os.ReadFile(filepath.Join(cwd, "commands"))
	if err != nil {
		t.Fatal(err)
	}
	lines := strings.Split(strings.TrimSpace(string(data)), "\n")
	if len(lines) != 3 || !strings.Contains(lines[1], `"type":"clear_queue"`) ||
		!strings.Contains(lines[2], `"type":"abort_retry"`) {
		t.Fatalf("pi received %q", lines)
	}
	if _, err := m.ClearQueue(t.Context(), "missing"); !errors.Is(err, ErrNoSession) {
		t.Fatalf("ClearQueue on an unknown session = %v, want ErrNoSession", err)
	}
}

// Answers clear_queue without data, as when nothing is queued in a pi that
// omits empty fields.
const emptyQueuePi = `#!/bin/sh
n=0
while IFS= read -r input; do
  n=$((n+1))
  case "$input" in
    *'"type":"clear_queue"'*)
      printf '{"type":"response","id":"brandy-agent-%d","command":"clear_queue","success":true}\n' "$n" ;;
    *)
      printf '{"type":"response","id":"brandy-agent-%d","command":"get_state","success":true,"data":{"sessionId":"q"}}\n' "$n" ;;
  esac
done
`

func TestClearQueueReturnsEmptyListsWithoutData(t *testing.T) {
	exe := writeFakePi(t, emptyQueuePi)
	cwd := t.TempDir()
	path := writeSessionFile(t, cwd)
	m := NewManager(nil, fixedExecutable(exe), func(Event) {})
	t.Cleanup(m.shutdown)
	info, err := m.Start(t.Context(), StartRequest{Path: path, Cwd: cwd})
	if err != nil {
		t.Fatalf("Start: %v", err)
	}
	queued, err := m.ClearQueue(t.Context(), info.ID)
	if err != nil {
		t.Fatalf("ClearQueue: %v", err)
	}
	if queued.Steering == nil || queued.FollowUp == nil || len(queued.Steering)+len(queued.FollowUp) != 0 {
		t.Fatalf("ClearQueue = %#v; want two empty lists", queued)
	}
}
