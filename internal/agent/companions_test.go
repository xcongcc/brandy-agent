package agent

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"testing"
	"time"

	"brandy-agent/internal/settings"
)

func TestStartValidatesCompanionBeforeSpawning(t *testing.T) {
	store, err := settings.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	companion, err := store.SaveCompanion("", "Reviewer", "Look for regressions", "")
	if err != nil {
		t.Fatal(err)
	}
	m := NewManager(store, nil, func(Event) {})
	t.Cleanup(m.shutdown)
	if _, err := m.Start(t.Context(), StartRequest{CompanionID: companion.ID, Path: "existing.jsonl"}); err == nil || !strings.Contains(err.Error(), "new session") {
		t.Fatalf("a companion must not be reassigned on resume, got %v", err)
	}
	if _, err := m.Start(t.Context(), StartRequest{CompanionID: "malformed"}); !errors.Is(err, settings.ErrCompanionNotFound) {
		t.Fatalf("a malformed companion must be rejected, got %v", err)
	}
	if _, err := m.Start(t.Context(), StartRequest{CompanionID: companion.ID}); err == nil || !strings.Contains(err.Error(), "bridge is not available") {
		t.Fatalf("a companion requires the bundled bridge, got %v", err)
	}
	if err := store.DeleteCompanion(companion.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := m.Start(t.Context(), StartRequest{CompanionID: companion.ID}); !errors.Is(err, settings.ErrCompanionNotFound) {
		t.Fatalf("a deleted companion must be rejected, got %v", err)
	}
}

func TestStartPublishesOnlyVerifiedCompanionStartupEvents(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("fake Pi uses a POSIX shell")
	}
	store, err := settings.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	companion, err := store.SaveCompanion("", "Reviewer", "Look for regressions", "")
	if err != nil {
		t.Fatal(err)
	}
	exe := filepath.Join(t.TempDir(), "pi")
	if err := os.WriteFile(exe, []byte(`#!/bin/sh
printf '%s\n' '{"type":"extension_ui_request","id":"startup-notice","method":"notify","message":"Booting"}'
printf '%s\n' '{"type":"model_select"}'
if [ -n "$BRANDY_AGENT_COMPANION_ID" ] && [ ! -f no-ack ]; then
  printf '{"type":"extension_ui_request","method":"setStatus","statusKey":"brandy-agent:companion","statusText":"%s"}\n' "$BRANDY_AGENT_COMPANION_ID"
fi
IFS= read -r request || exit 1
session_id="${BRANDY_AGENT_COMPANION_SESSION_ID:-$BRANDY_AGENT_SESSION_ID}"
if [ -f wrong-state ]; then session_id=another-session; fi
printf '{"type":"response","id":"brandy-agent-1","command":"get_state","success":true,"data":{"sessionId":"%s"}}\n' "$session_id"
while IFS= read -r input; do :; done
: > process-exited
`), 0o700); err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		name, companionID, failMode string
		wantPassive                 []string
	}{
		{"missing acknowledgement", companion.ID, "no-ack", nil},
		{"acknowledgement for wrong state", companion.ID, "wrong-state", nil},
		{"acknowledged", companion.ID, "", []string{"starting", "notice", "companion", "ready"}},
		{"ordinary", "", "", []string{"notice", "ready"}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			cwd := t.TempDir()
			if tc.failMode != "" {
				if err := os.WriteFile(filepath.Join(cwd, tc.failMode), nil, 0o600); err != nil {
					t.Fatal(err)
				}
			}
			events := make(chan Event, 32)
			m := NewManager(store, fixedExecutable(exe), func(ev Event) { events <- ev })
			t.Cleanup(m.shutdown)
			m.setBridgePath("bundled-bridge.ts")
			req := StartRequest{ID: "startup-test", Cwd: cwd, CompanionID: tc.companionID}
			info, err := m.Start(t.Context(), req)
			if tc.failMode != "" {
				if err == nil || !strings.Contains(err.Error(), "could not initialize") {
					t.Fatalf("expected acknowledgement failure, got %v", err)
				}
				if _, err := os.Stat(filepath.Join(cwd, "process-exited")); err != nil {
					t.Fatalf("failed startup returned without stopping the process: %v", err)
				}
				if m.info(req.ID).ID != "" {
					t.Fatal("failed startup left a registered session")
				}
				m.shutdown()
				if len(events) != 0 {
					t.Fatalf("failed startup emitted %d events", len(events))
				}
				return
			}
			if err != nil || info.ID != req.ID {
				t.Fatalf("expected a ready session: %+v (%v)", info, err)
			}
			var passive []string
			var sawRecord, sawReady bool
			deadline := time.After(5 * time.Second)
			for !sawRecord || !sawReady {
				var ev Event
				select {
				case ev = <-events:
				case <-deadline:
					t.Fatal("expected both a ready session and a coalesced startup record")
				}
				if ev.Kind == "event" && string(ev.Raw) == `{"type":"model_select"}` {
					sawRecord = true
				}
				if ev.Kind == "status" && ev.Status == "ready" {
					sawReady = true
				}
				if ev.Kind == "status" && (ev.Status != "starting" || tc.companionID != "") {
					passive = append(passive, ev.Status)
				} else if ev.Kind == "extension-ui" {
					label := "notice"
					if isCompanionStatus(ev.Raw, tc.companionID) {
						label = "companion"
					}
					passive = append(passive, label)
				}
			}
			if !slices.Equal(passive, tc.wantPassive) {
				t.Fatalf("startup passive events = %v, want %v", passive, tc.wantPassive)
			}
		})
	}
}

// fixedExecutable resolves every start to path.
func fixedExecutable(path string) func(context.Context) (string, error) {
	return func(context.Context) (string, error) { return path, nil }
}
