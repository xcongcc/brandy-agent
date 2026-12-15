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
	"sync/atomic"
	"testing"
	"time"

	"brandy-agent/internal/piinfo"
	"brandy-agent/internal/sessions"
	"brandy-agent/internal/settings"
)

// overflowMarker in a prompt makes the fake provider reject every request
// that still carries it with an error pi recognises as a context overflow.
const overflowMarker = "OVERFLOW-ME"

// TestContextOverflowRealPi checks the overflow recovery events the page
// reads (frontend/src/store/session-reducer.ts) against a real pi and a local
// fake provider, so it spends no model tokens: pi removes the failed reply
// from the context with a context_edit, compacts with reason "overflow", and
// retries once. A retry that overflows again ends with compaction_end's
// errorMessage (frontend/src/lib/compaction-notices.ts). The session file
// holds the edit that sessions.Read passes to the page.
func TestContextOverflowRealPi(t *testing.T) {
	if os.Getenv("BRANDY_AGENT_INTEGRATION") != "1" {
		t.Skip("set BRANDY_AGENT_INTEGRATION=1 to run against the installed pi")
	}
	agentDir := t.TempDir()
	t.Setenv("PI_CODING_AGENT_DIR", agentDir)
	t.Setenv("PI_CODING_AGENT_SESSION_DIR", t.TempDir())
	t.Setenv("PI_OFFLINE", "1")
	ctx, cancel := context.WithTimeout(t.Context(), 90*time.Second)
	defer cancel()
	c := newContract(t)
	st := piinfo.Discover(ctx, os.Getenv("BRANDY_AGENT_PI"))
	if !st.Found || !st.Compatible {
		t.Fatalf("pi is not usable: %+v", st)
	}
	// While stuck is set, every chat request overflows, so the retry after
	// the compaction fails too.
	var stuck atomic.Bool
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		// The summary request carries the conversation too; it never
		// overflows.
		summary := strings.Contains(string(body), "context summarization assistant")
		if !summary && (stuck.Load() || strings.Contains(string(body), overflowMarker)) {
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusBadRequest)
			fmt.Fprint(w, `{"error":{"message":"This model's maximum context length is 1000 tokens. However, you requested 5000 tokens.","type":"invalid_request_error","code":"context_length_exceeded"}}`)
			return
		}
		w.Header().Set("Content-Type", "text/event-stream")
		chunk := func(delta map[string]any, finish any, usage any) {
			data, _ := json.Marshal(map[string]any{
				"id": "chatcmpl-1", "object": "chat.completion.chunk", "created": 1, "model": "fake-model",
				"choices": []any{map[string]any{"index": 0, "delta": delta, "finish_reason": finish}},
				"usage":   usage,
			})
			fmt.Fprintf(w, "data: %s\n\n", data)
		}
		chunk(map[string]any{"role": "assistant", "content": "Hello"}, nil, nil)
		chunk(map[string]any{}, "stop", map[string]any{"prompt_tokens": 10, "completion_tokens": 2, "total_tokens": 12})
		fmt.Fprint(w, "data: [DONE]\n\n")
	}))
	t.Cleanup(srv.Close)
	models := fmt.Sprintf(`{"providers":{"fake":{"baseUrl":%q,"api":"openai-completions","apiKey":"test","models":[{"id":"fake-model","contextWindow":100000}]}}}`, srv.URL+"/v1")
	if err := os.WriteFile(filepath.Join(agentDir, "models.json"), []byte(models), 0o600); err != nil {
		t.Fatal(err)
	}
	// A small keepRecentTokens leaves the earlier turns to summarize.
	config := `{"defaultProvider":"fake","defaultModel":"fake-model","compaction":{"enabled":true,"keepRecentTokens":1}}`
	if err := os.WriteFile(filepath.Join(agentDir, "settings.json"), []byte(config), 0o600); err != nil {
		t.Fatal(err)
	}
	store, err := settings.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	type piEvent struct {
		Type         string          `json:"type"`
		Reason       string          `json:"reason"`
		ErrorMessage string          `json:"errorMessage"`
		WillRetry    bool            `json:"willRetry"`
		Result       json.RawMessage `json:"result"`
		Entry        *struct {
			ID          string          `json:"id"`
			Type        string          `json:"type"`
			TargetID    string          `json:"targetId"`
			Replacement json.RawMessage `json:"replacement"`
		} `json:"entry"`
		Message *struct {
			Role       string `json:"role"`
			StopReason string `json:"stopReason"`
		} `json:"message"`
	}
	events := make(chan piEvent, 256)
	m := newTestManager(t, store, discovered(st), func(ev Event) {
		var raw piEvent
		if ev.Kind == "event" && json.Unmarshal(ev.Raw, &raw) == nil {
			events <- raw
		}
	})
	t.Cleanup(m.shutdown)
	// run sends text and returns pi's events until the run settles.
	run := func(id, text string) []piEvent {
		t.Helper()
		_, err := m.Prompt(ctx, PromptRequest{SessionID: id, Message: text})
		c.check(t, "prompt", err)
		var out []piEvent
		for {
			select {
			case ev := <-events:
				out = append(out, ev)
				if ev.Type == "agent_settled" {
					return out
				}
			case <-ctx.Done():
				t.Fatalf("the run of %q did not settle; events: %+v", text, out)
			}
		}
	}

	// steps summarizes the recovery events; edited is the target of the
	// context_edit.
	steps := func(got []piEvent) (out []string, edited string) {
		t.Helper()
		for _, ev := range got {
			switch ev.Type {
			case "message_end":
				if ev.Message != nil && ev.Message.Role == "assistant" {
					out = append(out, "reply:"+ev.Message.StopReason)
				}
			case "entry_appended":
				if ev.Entry != nil && ev.Entry.Type == "context_edit" {
					if string(ev.Entry.Replacement) != "null" || ev.Entry.TargetID == "" {
						t.Fatalf("context_edit = %+v", ev.Entry)
					}
					edited = ev.Entry.TargetID
					out = append(out, "context_edit")
				}
			case "compaction_start":
				out = append(out, "start:"+ev.Reason)
			case "compaction_end":
				if len(ev.Result) > 0 && string(ev.Result) != "null" {
					out = append(out, fmt.Sprintf("compacted:%s:retry=%v", ev.Reason, ev.WillRetry))
				} else {
					out = append(out, "failed:"+ev.Reason+":"+ev.ErrorMessage)
				}
			}
		}
		return out, edited
	}
	// session starts a chat with two turns for the compaction to summarize.
	session := func(t *testing.T) SessionInfo {
		t.Helper()
		info, err := m.Start(ctx, StartRequest{Cwd: t.TempDir()})
		if err != nil {
			t.Fatalf("Start: %v", err)
		}
		t.Cleanup(func() { m.Close(info.ID) })
		run(info.ID, "first turn")
		run(info.ID, "second turn")
		return info
	}
	checkFile := func(t *testing.T, info SessionInfo, edited string) {
		t.Helper()
		tr, err := sessions.Read(ctx, m.info(info.ID).File)
		if err != nil {
			t.Fatal(err)
		}
		for _, e := range tr.Entries {
			if e.Type == "context_edit" && e.TargetID == edited && string(e.Replacement) == "null" {
				return
			}
		}
		t.Fatalf("sessions.Read has no context_edit of %s: %+v", edited, tr.Entries)
	}
	same := func(t *testing.T, got, want []string) {
		t.Helper()
		if strings.Join(got, " | ") != strings.Join(want, " | ") {
			t.Fatalf("overflow recovery steps = %q, want %q", got, want)
		}
	}

	t.Run("recovers by compacting and retrying", func(t *testing.T) {
		info := session(t)
		// keepRecentTokens 1 summarizes the overflowing prompt too, so the
		// retry fits.
		got, edited := steps(run(info.ID, "read everything "+overflowMarker))
		same(t, got, []string{
			"reply:error", "context_edit", "start:overflow", "compacted:overflow:retry=true", "reply:stop",
		})
		checkFile(t, info, edited)
	})

	t.Run("reports a retry that overflows again", func(t *testing.T) {
		info := session(t)
		stuck.Store(true)
		defer stuck.Store(false)
		got, edited := steps(run(info.ID, "read everything"))
		same(t, got, []string{
			"reply:error", "context_edit", "start:overflow", "compacted:overflow:retry=true", "reply:error",
			"failed:overflow:Context overflow recovery failed after one compact-and-retry attempt. Try reducing context or switching to a larger-context model.",
		})
		checkFile(t, info, edited)
	})
}
