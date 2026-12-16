package agent

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"brandy-agent/internal/approvals"
	"brandy-agent/internal/piinfo"
	"brandy-agent/internal/sessions"
	"brandy-agent/internal/settings"
	"brandy-agent/internal/trust"
)

// TestAlwaysAllowRealPi runs the saved-grant round trip in the installed pi:
// the bridge offers Always allow in a trusted project, Go saves the grant
// before pi hears the answer, the next call runs without asking, a removal
// applies to the running session, and an untrusted project gets no offer.
func TestAlwaysAllowRealPi(t *testing.T) {
	if os.Getenv("BRANDY_AGENT_INTEGRATION") != "1" {
		t.Skip("set BRANDY_AGENT_INTEGRATION=1 to run against the installed pi")
	}
	agentDir := t.TempDir()
	t.Setenv("PI_CODING_AGENT_DIR", agentDir)
	t.Setenv("PI_CODING_AGENT_SESSION_DIR", t.TempDir())
	t.Setenv("PI_OFFLINE", "1")
	ctx, cancel := context.WithTimeout(t.Context(), 120*time.Second)
	defer cancel()
	st := piinfo.Discover(ctx, os.Getenv("BRANDY_AGENT_PI"))
	if !st.Found || !st.Compatible {
		t.Fatalf("pi is not usable: %+v", st)
	}
	// Every prompt makes the model run `npm install left-pad`, a project-local
	// package change: Default asks, and a grant may cover it. A tool result
	// ends the turn. npm is a stand-in on PATH that records each run, so the
	// test needs no network.
	bin := t.TempDir()
	runs := filepath.Join(t.TempDir(), "npm-runs")
	fakeNpm := fmt.Sprintf("#!/bin/sh\necho \"$*\" >> %q\n", runs)
	if err := os.WriteFile(filepath.Join(bin, "npm"), []byte(fakeNpm), 0o755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", bin+string(os.PathListSeparator)+os.Getenv("PATH"))
	// Tool results the model saw: a run that did not ask must still have run
	// the command.
	const command = "npm install left-pad"
	var results atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		data, _ := io.ReadAll(r.Body)
		w.Header().Set("Content-Type", "text/event-stream")
		chunk := func(delta map[string]any, finish any) {
			out, _ := json.Marshal(map[string]any{
				"id": "chatcmpl-1", "object": "chat.completion.chunk", "created": 1, "model": "fake-model",
				"choices": []any{map[string]any{"index": 0, "delta": delta, "finish_reason": finish}},
			})
			fmt.Fprintf(w, "data: %s\n\n", out)
		}
		// The history keeps earlier tool results, so only the last message
		// tells whether this request follows the tool call.
		var request struct {
			Messages []struct {
				Role string `json:"role"`
			} `json:"messages"`
		}
		_ = json.Unmarshal(data, &request)
		if n := len(request.Messages); n > 0 && request.Messages[n-1].Role == "tool" {
			results.Add(1)
			chunk(map[string]any{"role": "assistant", "content": "Done."}, nil)
			chunk(map[string]any{}, "stop")
		} else {
			args, _ := json.Marshal(map[string]string{"command": command})
			chunk(map[string]any{"role": "assistant", "tool_calls": []any{map[string]any{
				"index": 0, "id": "call_1", "type": "function",
				"function": map[string]any{"name": "bash", "arguments": string(args)},
			}}}, nil)
			chunk(map[string]any{}, "tool_calls")
		}
		fmt.Fprint(w, "data: [DONE]\n\n")
	}))
	t.Cleanup(srv.Close)
	models := fmt.Sprintf(`{"providers":{"fake":{"baseUrl":%q,"api":"openai-completions","apiKey":"test","models":[{"id":"fake-model"}]}}}`, srv.URL+"/v1")
	if err := os.WriteFile(filepath.Join(agentDir, "models.json"), []byte(models), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(agentDir, "settings.json"), []byte(`{"defaultProvider":"fake","defaultModel":"fake-model"}`), 0o600); err != nil {
		t.Fatal(err)
	}
	store, err := settings.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	if err := store.Update(func(c *settings.Settings) error {
		c.AutoTitle = false
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	project := t.TempDir()
	if _, err := trust.Decide(store, project, sessions.AgentDir(), settings.TrustTrusted); err != nil {
		t.Fatal(err)
	}

	type uiRequest struct {
		ID      string   `json:"id"`
		Method  string   `json:"method"`
		Title   string   `json:"title"`
		Options []string `json:"options"`
	}
	dialogs := make(chan uiRequest, 16)
	settled := make(chan string, 16)
	m := newTestManager(t, store, discovered(st), func(ev Event) {
		switch ev.Kind {
		case "extension-ui":
			var req uiRequest
			if json.Unmarshal(ev.Raw, &req) == nil && req.Method == "select" {
				dialogs <- req
			}
		case "event":
			var raw struct {
				Type string `json:"type"`
			}
			if json.Unmarshal(ev.Raw, &raw) == nil && raw.Type == "agent_settled" {
				settled <- ev.SessionID
			}
		}
	})
	t.Cleanup(m.shutdown)
	dataDir := t.TempDir()
	m.setDataDir(dataDir)
	m.setGuardGate("on")
	grants := approvals.New(dataDir)
	SetApprovalGrants(m, grants)

	// waitSettled waits for the end of id's run; other sessions' ends are
	// dropped.
	waitSettled := func(t *testing.T, id string) {
		t.Helper()
		for {
			select {
			case got := <-settled:
				if got == id {
					return
				}
			case <-ctx.Done():
				t.Fatal("the run did not settle")
			}
		}
	}
	run := func(t *testing.T, id string) (asked *uiRequest) {
		t.Helper()
		if _, err := m.Prompt(ctx, PromptRequest{SessionID: id, Message: "add left-pad"}); err != nil {
			t.Fatalf("prompt: %v", err)
		}
		for {
			select {
			case req := <-dialogs:
				return &req
			case got := <-settled:
				if got == id {
					return nil
				}
			case <-ctx.Done():
				t.Fatal("the run neither asked nor settled")
			}
		}
	}
	answer := func(t *testing.T, id string, req *uiRequest, value string) error {
		t.Helper()
		return m.RespondUI(ctx, id, UIResponse{ID: req.ID, Value: &value})
	}
	info, err := m.Start(ctx, StartRequest{Cwd: project})
	if err != nil {
		t.Fatalf("Start: %v", err)
	}
	req := run(t, info.ID)
	if req == nil || !strings.HasPrefix(req.Title, "brandy-agent:approval\n") || !slices.Contains(req.Options, "Always allow") {
		t.Fatalf("first call: %+v", req)
	}
	if err := answer(t, info.ID, req, "Always allow"); err != nil {
		t.Fatalf("Always allow: %v", err)
	}
	waitSettled(t, info.ID)
	saved, err := grants.Load()
	if err != nil || len(saved) != 1 || saved[0].Workspace != trust.Key(project) || saved[0].Command != command {
		t.Fatalf("saved grants = %+v, %v", saved, err)
	}

	// The same call runs without asking, in this session and a new one.
	before := results.Load()
	if req := run(t, info.ID); req != nil {
		t.Fatalf("a saved command asked again: %q", req.Title)
	}
	other, err := m.Start(ctx, StartRequest{Cwd: project})
	if err != nil {
		t.Fatalf("Start: %v", err)
	}
	if req := run(t, other.ID); req != nil {
		t.Fatalf("a saved command asked in a new session: %q", req.Title)
	}
	if got := results.Load() - before; got != 2 {
		t.Fatalf("the saved command ran %d times, want 2", got)
	}
	if got := npmRuns(t, runs); got != 3 {
		t.Fatalf("npm ran %d times, want 3 (allowed once, then twice by the grant)", got)
	}
	m.Close(other.ID)

	// Removed in Settings: the running session asks at its next call.
	if err := grants.Revoke(trust.Key(project), "bash", command); err != nil {
		t.Fatal(err)
	}
	req = run(t, info.ID)
	if req == nil {
		t.Fatal("a removed grant still applied in the running session")
	}
	if err := answer(t, info.ID, req, "Deny"); err != nil {
		t.Fatal(err)
	}
	waitSettled(t, info.ID)
	m.Close(info.ID)

	// An untrusted project: no offer. The same answer anyway reaches pi,
	// where the bridge denies an Always allow it did not offer.
	untrusted, err := m.Start(ctx, StartRequest{Cwd: t.TempDir()})
	if err != nil {
		t.Fatalf("Start: %v", err)
	}
	req = run(t, untrusted.ID)
	if req == nil || slices.Contains(req.Options, "Always allow") {
		t.Fatalf("untrusted project request: %+v", req)
	}
	beforeDenied := results.Load()
	ranBefore := npmRuns(t, runs)
	if err := answer(t, untrusted.ID, req, "Always allow"); err != nil {
		t.Fatalf("Always allow in an untrusted project: %v", err)
	}
	waitSettled(t, untrusted.ID)
	if got := npmRuns(t, runs); got != ranBefore {
		t.Fatalf("npm ran %d times after an Always allow that was not offered, want %d", got, ranBefore)
	}
	if results.Load() != beforeDenied+1 {
		t.Fatalf("tool results = %d, want %d (the denial)", results.Load(), beforeDenied+1)
	}
	if saved, _ := grants.Load(); len(saved) != 0 {
		t.Fatalf("grants after the untrusted project = %+v", saved)
	}
	m.Close(untrusted.ID)
}

// npmRuns counts the runs the stand-in npm recorded.
func npmRuns(t *testing.T, file string) int {
	t.Helper()
	data, err := os.ReadFile(file)
	if errors.Is(err, os.ErrNotExist) {
		return 0
	}
	if err != nil {
		t.Fatal(err)
	}
	return strings.Count(string(data), "\n")
}
