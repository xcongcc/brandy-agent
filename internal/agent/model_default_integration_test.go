package agent

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
	"time"

	"brandy-agent/internal/piconf"
	"brandy-agent/internal/piinfo"
	"brandy-agent/internal/settings"
	"brandy-agent/internal/trust"
)

// No prompt is sent: these synthetic providers only exercise model selection
// and session restoration with pi's own settings and session readers.
func TestDefaultModelPersistenceRealPi(t *testing.T) {
	if os.Getenv("BRANDY_AGENT_INTEGRATION") != "1" {
		t.Skip("set BRANDY_AGENT_INTEGRATION=1 to run against the installed pi")
	}
	agentDir, sessionDir, cwd := t.TempDir(), t.TempDir(), t.TempDir()
	t.Setenv("PI_CODING_AGENT_DIR", agentDir)
	t.Setenv("PI_CODING_AGENT_SESSION_DIR", sessionDir)
	t.Setenv("PI_OFFLINE", "1")
	ctx, cancel := context.WithTimeout(t.Context(), 60*time.Second)
	defer cancel()
	st := piinfo.Discover(ctx, os.Getenv("BRANDY_AGENT_PI"))
	if !st.Found || !st.Compatible {
		t.Fatalf("pi is not usable: %+v", st)
	}
	write := func(path, data string) {
		t.Helper()
		if err := os.WriteFile(path, []byte(data), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	write(filepath.Join(agentDir, "models.json"), `{"providers":{"synthetic-a":{"baseUrl":"http://127.0.0.1:1/v1","api":"openai-completions","apiKey":"test","models":[{"id":"model-a"}]},"synthetic-b":{"baseUrl":"http://127.0.0.1:1/v1","api":"openai-completions","apiKey":"test","models":[{"id":"model-b"}]}}}`)
	settingsPath := filepath.Join(agentDir, "settings.json")
	write(settingsPath, `{"defaultProvider":"synthetic-a","defaultModel":"model-a"}`)
	store, err := settings.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	m := newTestManager(t, store, discovered(st), func(Event) {})
	t.Cleanup(m.shutdown)
	checkModel := func(got *Model, provider, model string) {
		t.Helper()
		if got == nil || got.Provider != provider || got.ID != model {
			t.Fatalf("model = %+v, want %s/%s", got, provider, model)
		}
	}
	start := func(req StartRequest, provider, model string) {
		t.Helper()
		info, err := m.Start(ctx, req)
		if err != nil {
			t.Fatal(err)
		}
		checkModel(info.Model, provider, model)
		m.Close(info.ID)
	}
	info, err := m.Start(ctx, StartRequest{Cwd: cwd})
	if err != nil {
		t.Fatal(err)
	}
	checkModel(info.Model, "synthetic-a", "model-a")
	selected, err := m.SetModel(ctx, info.ID, "synthetic-b", "model-b")
	if err != nil {
		t.Fatal(err)
	}
	checkModel(&selected, "synthetic-b", "model-b")
	if err := piconf.New(nil, nil).SetDefaultModel(selected.Provider, selected.ID); err != nil {
		t.Fatal(err)
	}
	m.Close(info.ID)
	start(StartRequest{Cwd: cwd}, "synthetic-b", "model-b")

	// Restore an older synthetic session which recorded a different model.
	path := filepath.Join(sessionDir, "history.jsonl")
	now := time.Now().UTC().Format(time.RFC3339Nano)
	encode := func(entry map[string]any) string {
		t.Helper()
		raw, err := json.Marshal(entry)
		if err != nil {
			t.Fatal(err)
		}
		return string(raw) + "\n"
	}
	write(path, encode(map[string]any{"type": "session", "version": 3, "id": "0198a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b", "timestamp": now, "cwd": cwd})+
		encode(map[string]any{"type": "model_change", "id": "a1b2c3d4", "parentId": nil, "timestamp": now, "provider": "synthetic-a", "modelId": "model-a"})+
		encode(map[string]any{"type": "message", "id": "b1c2d3e4", "parentId": "a1b2c3d4", "timestamp": now, "message": map[string]any{"role": "user", "content": "synthetic history", "timestamp": time.Now().UnixMilli()}}))
	start(StartRequest{Path: path}, "synthetic-a", "model-a")
	checkSaved := func() {
		t.Helper()
		raw, err := os.ReadFile(settingsPath)
		if err != nil {
			t.Fatal(err)
		}
		var saved map[string]any
		if err := json.Unmarshal(raw, &saved); err != nil {
			t.Fatal(err)
		}
		if saved["defaultProvider"] != "synthetic-b" || saved["defaultModel"] != "model-b" {
			t.Fatalf("saved model changed: %s", raw)
		}
	}
	checkSaved()
	start(StartRequest{Cwd: cwd}, "synthetic-b", "model-b")

	project := t.TempDir()
	if err := os.Mkdir(filepath.Join(project, ".pi"), 0o700); err != nil {
		t.Fatal(err)
	}
	write(filepath.Join(project, ".pi", "settings.json"), `{"defaultProvider":"synthetic-a","defaultModel":"model-a"}`)
	if _, err := trust.Decide(store, project, agentDir, settings.TrustTrusted); err != nil {
		t.Fatal(err)
	}
	start(StartRequest{Cwd: project}, "synthetic-a", "model-a")
	checkSaved()
	start(StartRequest{Cwd: cwd}, "synthetic-b", "model-b")

	// Remove the saved model from the registry; the personal settings stay intact.
	write(filepath.Join(agentDir, "models.json"), `{"providers":{"synthetic-a":{"baseUrl":"http://127.0.0.1:1/v1","api":"openai-completions","apiKey":"test","models":[{"id":"model-a"}]}}}`)
	start(StartRequest{Cwd: cwd}, "synthetic-a", "model-a")
	checkSaved()
}
