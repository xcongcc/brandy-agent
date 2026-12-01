package agent

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"testing"
	"time"

	"brandy-agent/internal/bridge"
	"brandy-agent/internal/piinfo"
	"brandy-agent/internal/settings"
)

// This test starts the installed pi. It never sends a prompt, so it does not
// spend model tokens. Run with BRANDY_AGENT_INTEGRATION=1.
func TestStartAndInspectRealPi(t *testing.T) {
	if os.Getenv("BRANDY_AGENT_INTEGRATION") != "1" {
		t.Skip("set BRANDY_AGENT_INTEGRATION=1 to run against the installed pi")
	}
	st := piinfo.Discover(context.Background(), os.Getenv("BRANDY_AGENT_PI"))
	if !st.Found || !st.Compatible {
		t.Fatalf("pi is not usable: %+v", st)
	}
	t.Setenv("PI_CODING_AGENT_SESSION_DIR", t.TempDir())
	ctx, cancel := context.WithTimeout(context.Background(), 40*time.Second)
	defer cancel()

	events := make(chan Event, 256)
	m := NewManager(nil, fixedExecutable(st.Path), func(ev Event) {
		select {
		case events <- ev:
		default:
		}
	})
	defer m.shutdown()

	info, err := m.Start(ctx, StartRequest{Cwd: t.TempDir()})
	if err != nil {
		t.Fatalf("Start: %v", err)
	}
	if info.ID == "" || info.Cwd == "" {
		t.Fatalf("bad info: %+v", info)
	}
	if info.Model == nil {
		t.Log("no model selected; that is valid for a fresh unauthenticated state")
	}
	state, err := m.fetchState(ctx, info.ID, 15*time.Second)
	if err != nil {
		t.Fatalf("get_state: %v", err)
	}
	if state.SessionID == "" {
		t.Fatalf("empty session id: %+v", state)
	}
	commands, err := m.GetCommands(ctx, info.ID)
	if err != nil {
		t.Fatalf("GetCommands: %v", err)
	}
	if len(commands) == 0 {
		t.Fatal("empty commands payload")
	}
	m.Close(info.ID)
}

func TestStartAndInspectRealCompanion(t *testing.T) {
	if os.Getenv("BRANDY_AGENT_INTEGRATION") != "1" {
		t.Skip("set BRANDY_AGENT_INTEGRATION=1 to run against the installed pi")
	}
	t.Setenv("PI_CODING_AGENT_DIR", t.TempDir())
	t.Setenv("PI_CODING_AGENT_SESSION_DIR", t.TempDir())
	t.Setenv("BRANDY_AGENT_COMPANION_ID", "inherited-companion")
	t.Setenv("BRANDY_AGENT_SETTINGS_PATH", "inherited-settings-path")
	t.Setenv("BRANDY_AGENT_COMPANION_SESSION_ID", "inherited-session-id")
	ctx, cancel := context.WithTimeout(t.Context(), 40*time.Second)
	defer cancel()
	st := piinfo.Discover(ctx, os.Getenv("BRANDY_AGENT_PI"))
	if !st.Found || !st.Compatible {
		t.Fatalf("pi is not usable: %+v", st)
	}
	dataDir := t.TempDir()
	store, err := settings.Open(dataDir)
	if err != nil {
		t.Fatal(err)
	}
	companion, err := store.SaveCompanion("", "Name for the sidebar", "A private persona prompt", "")
	if err != nil {
		t.Fatal(err)
	}
	path, err := bridge.Ensure(dataDir)
	if err != nil {
		t.Fatal(err)
	}
	m := NewManager(store, fixedExecutable(st.Path), func(Event) {})
	t.Cleanup(m.shutdown)
	m.setBridgePath(path)
	req := StartRequest{ID: "ui-session-id", Cwd: t.TempDir(), CompanionID: companion.ID}
	info, err := m.Start(ctx, req)
	if err != nil {
		t.Fatalf("companion Start: %v", err)
	}
	if info.ID != req.ID || info.PiSessionID == "" || info.PiSessionID == req.ID || info.Name != "" {
		t.Fatalf("unexpected companion state: %+v", info)
	}
	if _, err := m.Start(ctx, req); err == nil {
		t.Fatal("allowed an already-live app id to replace its process")
	}
	raw, err := m.GetEntries(ctx, info.ID)
	if err != nil {
		t.Fatalf("get_entries after duplicate start: %v", err)
	}
	var entries struct {
		Entries []struct {
			Type       string                     `json:"type"`
			CustomType string                     `json:"customType"`
			Data       map[string]json.RawMessage `json:"data"`
		} `json:"entries"`
	}
	if err := json.Unmarshal(raw, &entries); err != nil {
		t.Fatal(err)
	}
	markers := 0
	for _, entry := range entries.Entries {
		if entry.Type == "custom" && entry.CustomType == "brandy-agent:companion" {
			markers++
			if len(entry.Data) != 1 || string(entry.Data["id"]) != `"`+companion.ID+`"` {
				t.Fatalf("companion marker should contain only its ID: %v", entry.Data)
			}
		}
	}
	if markers != 1 {
		t.Fatalf("got %d companion markers, want one", markers)
	}
	if _, err := os.Stat(info.File); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("an empty companion chat should not yet have a session file: %v", err)
	}
}
