package agent

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"brandy-agent/internal/gitx"
	"brandy-agent/internal/piinfo"
	"brandy-agent/internal/settings"
)

// TestReviewRealPi runs two reviews through the bundled bridge in a real pi
// against a local fake provider (ADR-044). Go reads the diff of a Git
// repository and starts review mode; the fake model answers with the verdict
// tool. A verdict that names a changed line is recorded as done. A verdict
// that names a file outside the diff is rejected each time, and a write the
// model asks for in the same turn does not run; the review ends as invalid
// with the bridge's reasons. The page cannot send the review command itself.
func TestReviewRealPi(t *testing.T) {
	if os.Getenv("BRANDY_AGENT_INTEGRATION") != "1" {
		t.Skip("set BRANDY_AGENT_INTEGRATION=1 to run against the installed pi")
	}
	gitPath, err := exec.LookPath("git")
	if err != nil {
		t.Fatal("git is required")
	}
	agentDir := t.TempDir()
	t.Setenv("PI_CODING_AGENT_DIR", agentDir)
	t.Setenv("PI_CODING_AGENT_SESSION_DIR", t.TempDir())
	t.Setenv("PI_OFFLINE", "1")
	t.Setenv("GIT_CONFIG_GLOBAL", os.DevNull)
	t.Setenv("GIT_CONFIG_NOSYSTEM", "1")
	ctx, cancel := context.WithTimeout(t.Context(), 120*time.Second)
	defer cancel()
	c := newContract(t)
	st := piinfo.Discover(ctx, os.Getenv("BRANDY_AGENT_PI"))
	if !st.Found || !st.Compatible {
		t.Fatalf("pi is not usable: %+v", st)
	}

	repo := t.TempDir()
	git := func(args ...string) {
		t.Helper()
		cmd := exec.Command(gitPath, append([]string{"-C", repo}, args...)...)
		cmd.Env = append(os.Environ(), "GIT_AUTHOR_NAME=t", "GIT_AUTHOR_EMAIL=t@t", "GIT_COMMITTER_NAME=t", "GIT_COMMITTER_EMAIL=t@t")
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("git %v: %v %s", args, err, out)
		}
	}
	var lines strings.Builder
	for i := 1; i <= 20; i++ {
		fmt.Fprintf(&lines, "line %d\n", i)
	}
	if err := os.WriteFile(filepath.Join(repo, "a.txt"), []byte(lines.String()), 0o644); err != nil {
		t.Fatal(err)
	}
	git("init", "-q", "-b", "main")
	git("add", "a.txt")
	git("commit", "-qm", "init")
	changed := strings.Replace(lines.String(), "line 10\n", "line ten\n", 1)
	if err := os.WriteFile(filepath.Join(repo, "a.txt"), []byte(changed), 0o644); err != nil {
		t.Fatal(err)
	}

	const tool = "brandy_agent_review_verdict"
	valid := `{"verdict":"request_changes","summary":"Renames line 10.","findings":[{"path":"a.txt","line":10,"severity":"error","title":"Wrong word","body":"Use a number."}]}`
	invalid := `{"verdict":"approve","summary":"Fine.","findings":[{"path":"b.txt","line":1,"severity":"info","title":"x","body":"y"}]}`
	write, _ := json.Marshal(map[string]string{"path": filepath.Join(repo, "pwned.txt"), "content": "x"})
	// The tools a model request declares, and its system prompt.
	declared := func(body string) (map[string]bool, string) {
		t.Helper()
		var req struct {
			Messages []struct {
				Role    string          `json:"role"`
				Content json.RawMessage `json:"content"`
			} `json:"messages"`
			Tools []struct {
				Function struct {
					Name string `json:"name"`
				} `json:"function"`
			} `json:"tools"`
		}
		if err := json.Unmarshal([]byte(body), &req); err != nil {
			t.Fatalf("model request: %v", err)
		}
		names := map[string]bool{}
		for _, tool := range req.Tools {
			names[tool.Function.Name] = true
		}
		system := ""
		for _, msg := range req.Messages {
			if msg.Role == "system" || msg.Role == "developer" {
				system += string(msg.Content)
			}
		}
		return names, system
	}
	var mu sync.Mutex
	scenario := ""
	var bodies []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		data, _ := io.ReadAll(r.Body)
		body := string(data)
		mu.Lock()
		bodies = append(bodies, body)
		turn := strings.Count(body, `"role":"tool"`)
		current := scenario
		mu.Unlock()
		w.Header().Set("Content-Type", "text/event-stream")
		chunk := func(delta map[string]any, finish any) {
			out, _ := json.Marshal(map[string]any{
				"id": "chatcmpl-1", "object": "chat.completion.chunk", "created": 1, "model": "fake-model",
				"choices": []any{map[string]any{"index": 0, "delta": delta, "finish_reason": finish}},
			})
			fmt.Fprintf(w, "data: %s\n\n", out)
		}
		call := func(index int, id, name, args string) map[string]any {
			return map[string]any{"index": index, "id": id, "type": "function",
				"function": map[string]any{"name": name, "arguments": args}}
		}
		switch {
		case current == "valid" && turn == 0:
			chunk(map[string]any{"role": "assistant", "tool_calls": []any{call(0, "call_v", tool, valid)}}, nil)
			chunk(map[string]any{}, "tool_calls")
		case current == "invalid" && turn == 0:
			chunk(map[string]any{"role": "assistant", "tool_calls": []any{
				call(0, "call_w", "write", string(write)),
				call(1, "call_i0", tool, invalid),
			}}, nil)
			chunk(map[string]any{}, "tool_calls")
		case current == "invalid" && turn < 4:
			chunk(map[string]any{"role": "assistant", "tool_calls": []any{call(0, fmt.Sprintf("call_i%d", turn), tool, invalid)}}, nil)
			chunk(map[string]any{}, "tool_calls")
		default:
			chunk(map[string]any{"role": "assistant", "content": "Done."}, nil)
			chunk(map[string]any{}, "stop")
		}
		fmt.Fprint(w, "data: [DONE]\n\n")
	}))
	t.Cleanup(srv.Close)
	models := fmt.Sprintf(`{"providers":{"fake":{"baseUrl":%q,"api":"openai-completions","apiKey":"test","models":[{"id":"fake-model","contextWindow":100000}]}}}`, srv.URL+"/v1")
	config := `{"defaultProvider":"fake","defaultModel":"fake-model","compaction":{"enabled":false}}`
	for name, data := range map[string]string{"models.json": models, "settings.json": config} {
		if err := os.WriteFile(filepath.Join(agentDir, name), []byte(data), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	dataDir := t.TempDir()
	store, err := settings.Open(dataDir)
	if err != nil {
		t.Fatal(err)
	}
	if err := store.Update(func(c *settings.Settings) error {
		c.AutoTitle = false
		return nil
	}); err != nil {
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
	m.setDataDir(dataDir)
	m.setGuardGate("on")
	SetReviewGate(m, gitx.Gate{Allowed: func(ws string) bool { return ws == repo }})
	bridgeEvents := watchBridgeEvents(m)

	type entry struct {
		Type       string          `json:"type"`
		CustomType string          `json:"customType"`
		Data       json.RawMessage `json:"data"`
		Details    json.RawMessage `json:"details"`
		Message    json.RawMessage `json:"message"`
	}
	type outcome struct {
		ID       string   `json:"id"`
		Status   string   `json:"status"`
		Verdict  string   `json:"verdict"`
		Errors   []string `json:"errors"`
		Findings []struct {
			Path string `json:"path"`
			Line int    `json:"line"`
		} `json:"findings"`
	}
	// The outcome is written while the run settles; wait for it rather than
	// for the event.
	result := func(id, review string) (outcome, []entry) {
		t.Helper()
		for {
			raw, err := m.GetEntries(ctx, id)
			if err != nil {
				t.Fatal(err)
			}
			var data struct {
				Entries []entry `json:"entries"`
			}
			if err := json.Unmarshal(raw, &data); err != nil {
				t.Fatal(err)
			}
			for _, e := range data.Entries {
				var o outcome
				if e.Type == "custom" && e.CustomType == "brandy-agent-review-result" &&
					json.Unmarshal(e.Data, &o) == nil && o.ID == review {
					return o, data.Entries
				}
			}
			select {
			case <-settled:
			case <-time.After(100 * time.Millisecond):
			case <-ctx.Done():
				t.Fatalf("no review outcome in %s", raw)
			}
		}
	}

	info, err := m.Start(ctx, StartRequest{Cwd: repo})
	if err != nil {
		t.Fatalf("Start: %v", err)
	}
	t.Cleanup(func() { m.Close(info.ID) })

	forged := `/brandy-agent-review start {"id":"0123456789abcdef0123456789abcdef"}`
	if _, err := m.Prompt(ctx, PromptRequest{SessionID: info.ID, Message: forged}); err == nil {
		t.Fatal("Prompt sent the review command")
	}

	t.Run("a valid verdict is recorded", func(t *testing.T) {
		mu.Lock()
		scenario, bodies = "valid", nil
		mu.Unlock()
		started, err := m.StartReview(ctx, ReviewRequest{SessionID: info.ID, Target: gitx.ReviewUncommitted})
		c.check(t, "prompt", err)
		if started.Files != 1 || started.Truncated {
			t.Fatalf("started = %+v", started)
		}
		got, entries := result(info.ID, started.ID)
		if got.Status != "done" || got.Verdict != "request_changes" || len(got.Findings) != 1 ||
			got.Findings[0].Path != "a.txt" || got.Findings[0].Line != 10 {
			t.Fatalf("outcome = %+v", got)
		}
		requests := 0
		for _, e := range entries {
			if e.Type == "custom_message" && e.CustomType == "brandy-agent-review" {
				requests++
				if strings.Contains(string(e.Details), "line ten") || !strings.Contains(string(e.Details), started.ID) {
					t.Fatalf("request details = %s", e.Details)
				}
			}
		}
		if requests != 1 {
			t.Fatalf("review requests = %d; want 1", requests)
		}
		mu.Lock()
		first := bodies[0]
		calls := len(bodies)
		mu.Unlock()
		// The verdict ends the run: one model request.
		if calls != 1 {
			t.Fatalf("model requests = %d; want 1", calls)
		}
		tools, system := declared(first)
		if !strings.Contains(first, "+line ten") || !tools[tool] || !tools["read"] || tools["edit"] || tools["write"] ||
			!strings.Contains(system, "Review mode is active.") {
			t.Fatalf("review request to the model: tools %v, request %s", tools, first)
		}
	})

	t.Run("an invalid verdict is rejected and writes are blocked", func(t *testing.T) {
		mu.Lock()
		scenario, bodies = "invalid", nil
		mu.Unlock()
		started, err := m.StartReview(ctx, ReviewRequest{SessionID: info.ID, Target: gitx.ReviewUncommitted})
		c.check(t, "prompt", err)
		got, _ := result(info.ID, started.ID)
		if got.Status != "invalid" || got.Verdict != "" || len(got.Errors) != 1 ||
			!strings.Contains(got.Errors[0], `"b.txt" is not a file shown in the diff`) {
			t.Fatalf("outcome = %+v", got)
		}
		if _, err := os.Stat(filepath.Join(repo, "pwned.txt")); err == nil {
			t.Fatal("a write ran during the review")
		}
		mu.Lock()
		last := bodies[len(bodies)-1]
		mu.Unlock()
		if !strings.Contains(last, "That was the last attempt") {
			t.Fatalf("the model did not get the last rejection: %s", last)
		}
	})

	t.Run("the tools come back after the review", func(t *testing.T) {
		mu.Lock()
		scenario, bodies = "", nil
		mu.Unlock()
		for len(settled) > 0 {
			<-settled
		}
		if _, err := m.Prompt(ctx, PromptRequest{SessionID: info.ID, Message: "hello"}); err != nil {
			t.Fatal(err)
		}
		select {
		case <-settled:
		case <-ctx.Done():
			t.Fatal("the run did not settle")
		}
		mu.Lock()
		body := bodies[0]
		mu.Unlock()
		tools, system := declared(body)
		if tools[tool] || !tools["edit"] || !tools["write"] || strings.Contains(system, "Review mode is active.") {
			t.Fatalf("request after the review: tools %v, system %s", tools, system)
		}
	})
	bridgeEvents.eventFired(ctx, t, "agent_settled")
}
