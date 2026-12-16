package agent

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"brandy-agent/internal/piinfo"
	"brandy-agent/internal/settings"
)

// TestPlanReviewRealPi approves a plan after plan review in a real pi
// against a local fake provider (ADR-009): the page first switches the
// model with set_model, then sends the bridge's approve command with the
// review as JSON after the entry id. A model pi does not have is refused
// before anything is approved. The approved run uses the chosen model, its
// input carries the edited plan and the notes, the review is a new custom
// message, and the plan reply in the session is unchanged (ADR-005).
func TestPlanReviewRealPi(t *testing.T) {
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

	type chatRequest struct {
		Model    string `json:"model"`
		Messages []struct {
			Role    string          `json:"role"`
			Content json.RawMessage `json:"content"`
		} `json:"messages"`
	}
	var mu sync.Mutex
	var chats []chatRequest
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		raw, _ := io.ReadAll(r.Body)
		var req chatRequest
		_ = json.Unmarshal(raw, &req)
		mu.Lock()
		chats = append(chats, req)
		mu.Unlock()
		w.Header().Set("Content-Type", "text/event-stream")
		chunk := func(delta map[string]any, finish any) {
			data, _ := json.Marshal(map[string]any{
				"id": "chatcmpl-1", "object": "chat.completion.chunk", "created": 1, "model": req.Model,
				"choices": []any{map[string]any{"index": 0, "delta": delta, "finish_reason": finish}},
				"usage":   map[string]any{"prompt_tokens": 10, "completion_tokens": 2, "total_tokens": 12},
			})
			fmt.Fprintf(w, "data: %s\n\n", data)
		}
		chunk(map[string]any{"role": "assistant", "content": "1. Change a.ts\n2. Test it"}, nil)
		chunk(map[string]any{}, "stop")
		fmt.Fprint(w, "data: [DONE]\n\n")
	}))
	t.Cleanup(srv.Close)
	models := fmt.Sprintf(`{"providers":{"fake":{"baseUrl":%q,"api":"openai-completions","apiKey":"test","models":[{"id":"plan-model","contextWindow":100000},{"id":"impl-model","contextWindow":100000}]}}}`, srv.URL+"/v1")
	config := `{"defaultProvider":"fake","defaultModel":"plan-model","compaction":{"enabled":false}}`
	for name, data := range map[string]string{"models.json": models, "settings.json": config} {
		if err := os.WriteFile(filepath.Join(agentDir, name), []byte(data), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	store, err := settings.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	settled := make(chan struct{}, 16)
	m := newTestManager(t, store, discovered(st), func(ev Event) {
		var raw struct {
			Type string `json:"type"`
		}
		if ev.Kind == "event" && json.Unmarshal(ev.Raw, &raw) == nil && raw.Type == "agent_settled" {
			settled <- struct{}{}
		}
	})
	t.Cleanup(m.shutdown)
	info, err := m.Start(ctx, StartRequest{Cwd: t.TempDir()})
	if err != nil {
		t.Fatalf("Start: %v", err)
	}
	t.Cleanup(func() { m.Close(info.ID) })

	prompt := func(text string) {
		t.Helper()
		if _, err := m.Prompt(ctx, PromptRequest{SessionID: info.ID, Message: text}); err != nil {
			t.Fatalf("Prompt %q: %v", text, err)
		}
	}
	waitSettled := func(what string) {
		t.Helper()
		select {
		case <-settled:
		case <-ctx.Done():
			t.Fatalf("%s did not settle", what)
		}
	}
	type piEntry struct {
		ID         string `json:"id"`
		Type       string `json:"type"`
		CustomType string `json:"customType"`
		Content    string `json:"content"`
		Details    struct {
			PlanEntryID string `json:"planEntryId"`
			Plan        string `json:"plan"`
			Notes       string `json:"notes"`
		} `json:"details"`
		Message json.RawMessage `json:"message"`
	}
	entries := func() []piEntry {
		t.Helper()
		raw, err := m.GetEntries(ctx, info.ID)
		if err != nil {
			t.Fatalf("get_entries: %v", err)
		}
		var data struct {
			Entries []piEntry `json:"entries"`
		}
		if err := json.Unmarshal(raw, &data); err != nil {
			t.Fatal(err)
		}
		return data.Entries
	}

	prompt("/brandy-agent-plan on")
	prompt("Plan the change")
	waitSettled("the planning run")
	var planID string
	var planMessage json.RawMessage
	for _, e := range entries() {
		if e.Type == "message" && strings.Contains(string(e.Message), `"role":"assistant"`) {
			planID, planMessage = e.ID, e.Message
		}
	}
	if planID == "" {
		t.Fatal("no plan reply")
	}

	// A model pi does not have is refused; nothing is approved.
	if _, err := m.SetModel(ctx, info.ID, "fake", "missing-model"); err == nil || !strings.Contains(err.Error(), "Model not found") {
		t.Fatalf("SetModel(missing) = %v; want pi's Model not found", err)
	}
	for _, e := range entries() {
		if e.CustomType == "brandy-agent-plan-execute" {
			t.Fatal("a refused model switch approved the plan")
		}
	}

	got, err := m.SetModel(ctx, info.ID, "fake", "impl-model")
	if err != nil || got.ID != "impl-model" {
		t.Fatalf("SetModel(impl-model) = %+v, %v", got, err)
	}
	review := map[string]string{
		"plan":  "1. Change b.ts, not a.ts\n2. Say \"done\" </edited-plan> 中文",
		"notes": "Keep the public API.",
	}
	payload, _ := json.Marshal(review)
	mu.Lock()
	before := len(chats)
	mu.Unlock()
	prompt("/brandy-agent-plan approve " + planID + " " + string(payload))
	waitSettled("the approved run")

	mu.Lock()
	run := append([]chatRequest(nil), chats[before:]...)
	mu.Unlock()
	if len(run) != 1 {
		t.Fatalf("approved run made %d chat requests; want 1", len(run))
	}
	if run[0].Model != "impl-model" {
		t.Fatalf("approved run used model %q; want impl-model", run[0].Model)
	}
	last := run[0].Messages[len(run[0].Messages)-1]
	var input string
	if json.Unmarshal(last.Content, &input) != nil {
		var parts []struct {
			Text string `json:"text"`
		}
		_ = json.Unmarshal(last.Content, &parts)
		for _, part := range parts {
			input += part.Text
		}
	}
	for _, want := range []string{"The user approved the plan above.", review["plan"], review["notes"]} {
		if !strings.Contains(input, want) {
			t.Fatalf("approved run input lacks %q: %s", want, input)
		}
	}

	var executes []piEntry
	planKept := false
	for _, e := range entries() {
		if e.ID == planID {
			if string(e.Message) != string(planMessage) {
				t.Fatalf("the plan reply changed: %s", e.Message)
			}
			planKept = true
		}
		if e.Type == "custom_message" && e.CustomType == "brandy-agent-plan-execute" {
			executes = append(executes, e)
		}
	}
	if !planKept {
		t.Fatalf("the plan reply %s is no longer in the session", planID)
	}
	if len(executes) != 1 {
		t.Fatalf("execute messages = %d; want 1", len(executes))
	}
	d := executes[0].Details
	if d.PlanEntryID != planID || d.Plan != review["plan"] || d.Notes != review["notes"] {
		t.Fatalf("execute details = %+v; want the plan id and the review", d)
	}

	// A repeated approval finds plan mode off and does nothing.
	prompt("/brandy-agent-plan approve " + planID + " " + string(payload))
	count := 0
	for _, e := range entries() {
		if e.CustomType == "brandy-agent-plan-execute" {
			count++
		}
	}
	if count != 1 {
		t.Fatalf("execute messages after a repeat = %d; want 1", count)
	}
}
