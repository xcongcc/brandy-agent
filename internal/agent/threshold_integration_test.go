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
	"regexp"
	"strconv"
	"strings"
	"testing"
	"time"

	"brandy-agent/internal/piconf"
	"brandy-agent/internal/piinfo"
	"brandy-agent/internal/settings"
)

// usageMarker in a prompt sets the prompt tokens the fake provider reports
// for the first reply of that run, so a test chooses the context usage pi
// sees after it.
var usageMarker = regexp.MustCompile(`USAGE=(\d+)`)

// TestThresholdCompactionRealPi checks brandy's compaction threshold
// (ADR-046) against a real pi and a local fake provider. piconf writes the
// threshold as pi's per-model reserveTokens; pi then compacts at that share
// itself, between the turns of a run, without aborting the run.
func TestThresholdCompactionRealPi(t *testing.T) {
	if os.Getenv("BRANDY_AGENT_INTEGRATION") != "1" {
		t.Skip("set BRANDY_AGENT_INTEGRATION=1 to run against the installed pi")
	}
	agentDir := t.TempDir()
	t.Setenv("PI_CODING_AGENT_DIR", agentDir)
	t.Setenv("PI_CODING_AGENT_SESSION_DIR", t.TempDir())
	t.Setenv("PI_OFFLINE", "1")
	ctx, cancel := context.WithTimeout(t.Context(), 120*time.Second)
	defer cancel()
	c := newContract(t)
	st := piinfo.Discover(ctx, os.Getenv("BRANDY_AGENT_PI"))
	if !st.Found || !st.Compatible {
		t.Fatalf("pi is not usable: %+v", st)
	}

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		raw, _ := io.ReadAll(r.Body)
		var req struct {
			Messages []struct {
				Role    string          `json:"role"`
				Content json.RawMessage `json:"content"`
			} `json:"messages"`
		}
		_ = json.Unmarshal(raw, &req)
		summary := strings.Contains(string(raw), "context summarization assistant")
		last := req.Messages[len(req.Messages)-1]
		// Only a run's first request reports the marked usage; the replies
		// after a tool result report a small context.
		prompt := 10
		if !summary && last.Role == "user" {
			if m := usageMarker.FindStringSubmatch(string(last.Content)); m != nil {
				prompt, _ = strconv.Atoi(m[1])
			}
		}
		w.Header().Set("Content-Type", "text/event-stream")
		chunk := func(delta map[string]any, finish any) {
			data, _ := json.Marshal(map[string]any{
				"id": "chatcmpl-1", "object": "chat.completion.chunk", "created": 1, "model": "fake-model",
				"choices": []any{map[string]any{"index": 0, "delta": delta, "finish_reason": finish}},
				"usage":   map[string]any{"prompt_tokens": prompt, "completion_tokens": 2, "total_tokens": prompt + 2},
			})
			fmt.Fprintf(w, "data: %s\n\n", data)
		}
		if !summary && last.Role == "user" && strings.Contains(string(last.Content), "USE-TOOL") {
			chunk(map[string]any{"role": "assistant", "tool_calls": []any{map[string]any{
				"index": 0, "id": "call_1", "type": "function",
				"function": map[string]any{"name": "read", "arguments": `{"path":"note.txt"}`},
			}}}, nil)
			chunk(map[string]any{}, "tool_calls")
		} else {
			chunk(map[string]any{"role": "assistant", "content": "Reply"}, nil)
			chunk(map[string]any{}, "stop")
		}
		fmt.Fprint(w, "data: [DONE]\n\n")
	}))
	t.Cleanup(srv.Close)
	// pi's own limit is 10,000 - 100 tokens (99%). pi keeps the newest 50
	// estimated tokens: more than a reply, less than one padded prompt, so
	// the earlier turns are left to summarize.
	models := fmt.Sprintf(`{"providers":{"fake":{"baseUrl":%q,"api":"openai-completions","apiKey":"test","models":[{"id":"fake-model","contextWindow":10000}]}}}`, srv.URL+"/v1")
	config := `{"defaultProvider":"fake","defaultModel":"fake-model","compaction":{"enabled":true,"reserveTokens":100,"keepRecentTokens":50}}`
	for name, data := range map[string]string{"models.json": models, "settings.json": config} {
		if err := os.WriteFile(filepath.Join(agentDir, name), []byte(data), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	store, err := settings.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	result, err := piconf.New(store, func(context.Context) (string, error) { return st.Path, nil }).SetCompactAt(50)
	if err != nil {
		t.Fatalf("SetCompactAt: %v", err)
	}
	if result.Applied != 1 {
		t.Fatalf("SetCompactAt = %+v, want the fake model", result)
	}
	data, err := os.ReadFile(filepath.Join(agentDir, "settings.json"))
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(data), `"fake/fake-model"`) || !strings.Contains(string(data), `"reserveTokens": 5000`) {
		t.Fatalf("settings.json = %s", data)
	}

	type step struct {
		event  string
		reason string
		detail string
	}
	steps := make(chan step, 512)
	m := newTestManager(t, store, discovered(st), func(ev Event) {
		if ev.Kind != "event" {
			return
		}
		var raw struct {
			Type    string          `json:"type"`
			Reason  string          `json:"reason"`
			Aborted bool            `json:"aborted"`
			Result  json.RawMessage `json:"result"`
			Message *struct {
				Role       string `json:"role"`
				StopReason string `json:"stopReason"`
			} `json:"message"`
		}
		if json.Unmarshal(ev.Raw, &raw) != nil {
			return
		}
		switch raw.Type {
		case "message_end":
			if raw.Message != nil && raw.Message.Role == "assistant" {
				steps <- step{event: "reply", detail: raw.Message.StopReason}
			}
		case "agent_settled":
			steps <- step{event: "settled", detail: strconv.FormatBool(raw.Aborted)}
		case "compaction_start":
			steps <- step{event: "start", reason: raw.Reason}
		case "compaction_end":
			detail := "compacted"
			if len(raw.Result) == 0 || string(raw.Result) == "null" {
				detail = "failed"
			}
			steps <- step{event: "end", reason: raw.Reason, detail: detail}
		}
	})
	t.Cleanup(m.shutdown)

	cwd := t.TempDir()
	if err := os.WriteFile(filepath.Join(cwd, "note.txt"), []byte("NOTE\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	info, err := m.Start(ctx, StartRequest{Cwd: cwd})
	if err != nil {
		t.Fatalf("Start: %v", err)
	}
	t.Cleanup(func() { m.Close(info.ID) })
	run := func(t *testing.T, text string) []step {
		t.Helper()
		_, err := m.Prompt(ctx, PromptRequest{SessionID: info.ID, Message: text + " " + strings.Repeat("pad ", 100)})
		c.check(t, "prompt", err)
		var out []step
		for {
			select {
			case s := <-steps:
				out = append(out, s)
				if s.event == "settled" {
					return out
				}
			case <-ctx.Done():
				t.Fatalf("%s: timed out; steps: %+v", text, out)
			}
		}
	}
	same := func(t *testing.T, what string, got, want []step) {
		t.Helper()
		if fmt.Sprint(got) != fmt.Sprint(want) {
			t.Fatalf("%s:\n got  %+v\n want %+v", what, got, want)
		}
	}

	// 40% stays below the threshold.
	same(t, "below the threshold", run(t, "first turn USAGE=4000"), []step{
		{event: "reply", detail: "stop"}, {event: "settled", detail: "false"},
	})
	// The tool turn's reply reports 60%; pi compacts before the next reply
	// of the same run, which then finishes normally.
	same(t, "within the run", run(t, "USE-TOOL USAGE=6000"), []step{
		{event: "reply", detail: "toolUse"},
		{event: "start", reason: "threshold"},
		{event: "end", reason: "threshold", detail: "compacted"},
		{event: "reply", detail: "stop"},
		{event: "settled", detail: "false"},
	})
}
