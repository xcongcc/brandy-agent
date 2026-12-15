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
	"sync"
	"testing"
	"time"

	"brandy-agent/internal/piinfo"
	"brandy-agent/internal/sessions"
	"brandy-agent/internal/settings"
)

// compactionStatusKey is the bridge's COMPACTION_STATUS.
const compactionStatusKey = "brandy-agent:compaction"

// usageMarker in a prompt sets the prompt tokens the fake provider reports
// for every reply of that run, so a test chooses the context usage pi sees.
var usageMarker = regexp.MustCompile(`USAGE=(\d+)`)

// TestThresholdCompactionRealPi checks brandy's compaction threshold
// (ADR-038) against a real pi and a local fake provider. The bridge compacts
// once, after the run settles, never between the turns of a run; it marks
// that compaction with its status before pi's compaction_start, which says
// "manual"; it adds nothing after a compaction pi started at its own limit;
// it skips a context in which pi would find nothing to compact; and while its
// compaction runs, pi refuses a prompt instead of starting a run beside it.
func TestThresholdCompactionRealPi(t *testing.T) {
	if os.Getenv("BRANDY_AGENT_INTEGRATION") != "1" {
		t.Skip("set BRANDY_AGENT_INTEGRATION=1 to run against the installed pi")
	}
	agentDir := t.TempDir()
	t.Setenv("PI_CODING_AGENT_DIR", agentDir)
	t.Setenv("PI_CODING_AGENT_SESSION_DIR", t.TempDir())
	t.Setenv("PI_OFFLINE", "1")
	ctx, cancel := context.WithTimeout(t.Context(), 150*time.Second)
	defer cancel()
	c := newContract(t)
	st := piinfo.Discover(ctx, os.Getenv("BRANDY_AGENT_PI"))
	if !st.Found || !st.Compatible {
		t.Fatalf("pi is not usable: %+v", st)
	}

	type chatMessage struct {
		Role    string          `json:"role"`
		Content json.RawMessage `json:"content"`
	}
	var mu sync.Mutex
	// While hold is set, summary requests wait for it to close.
	var hold chan struct{}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		raw, _ := io.ReadAll(r.Body)
		var req struct {
			Messages []chatMessage `json:"messages"`
		}
		_ = json.Unmarshal(raw, &req)
		summary := strings.Contains(string(raw), "context summarization assistant")
		if summary {
			mu.Lock()
			wait := hold
			mu.Unlock()
			if wait != nil {
				select {
				case <-wait:
				case <-r.Context().Done():
					return
				}
			}
		}
		// The usage of the newest user message that names one.
		prompt := 10
		for _, msg := range req.Messages {
			if msg.Role != "user" {
				continue
			}
			if m := usageMarker.FindStringSubmatch(string(msg.Content)); m != nil {
				prompt, _ = strconv.Atoi(m[1])
			}
		}
		last := req.Messages[len(req.Messages)-1]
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
	// pi's own limit is 10,000 - 100 tokens (99%); brandy's is 50%. pi keeps
	// the newest 50 estimated tokens: more than a reply, less than one padded
	// prompt (see padded), so the earlier turns are left to summarize.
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
	if err := store.Update(func(c *settings.Settings) error {
		c.CompactAt = 50
		return nil
	}); err != nil {
		t.Fatal(err)
	}

	// step is one event in the order the page receives it.
	type step struct {
		event  string // pi event type, or "status" for the bridge's compaction status
		reason string
		detail string
	}
	steps := make(chan step, 512)
	m := newTestManager(t, store, discovered(st), func(ev Event) {
		switch ev.Kind {
		case "extension-ui":
			var req struct {
				Method     string `json:"method"`
				StatusKey  string `json:"statusKey"`
				StatusText string `json:"statusText"`
			}
			if json.Unmarshal(ev.Raw, &req) == nil && req.Method == "setStatus" && req.StatusKey == compactionStatusKey {
				steps <- step{event: "status", detail: req.StatusText}
			}
		case "event":
			var raw struct {
				Type         string          `json:"type"`
				Reason       string          `json:"reason"`
				Aborted      bool            `json:"aborted"`
				ErrorMessage string          `json:"errorMessage"`
				Result       json.RawMessage `json:"result"`
				Message      *struct {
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
					detail = "failed:" + raw.ErrorMessage
				}
				steps <- step{event: "end", reason: raw.Reason, detail: detail}
			}
		}
	})
	t.Cleanup(m.shutdown)

	// collect returns the steps until one matches done.
	collect := func(t *testing.T, what string, done func(step) bool) []step {
		t.Helper()
		var out []step
		for {
			select {
			case s := <-steps:
				out = append(out, s)
				if done(s) {
					return out
				}
			case <-ctx.Done():
				t.Fatalf("%s: timed out; steps: %+v", what, out)
			}
		}
	}
	// quiet fails if another step arrives within a short wait.
	quiet := func(t *testing.T, what string) {
		t.Helper()
		select {
		case s := <-steps:
			t.Fatalf("%s: unexpected step %+v", what, s)
		case <-time.After(2 * time.Second):
		}
	}
	// padded adds about 100 estimated tokens to a prompt, more than pi keeps.
	padded := func(text string) string { return text + " " + strings.Repeat("pad ", 100) }
	settled := func(s step) bool { return s.event == "settled" }
	ended := func(s step) bool { return s.event == "end" }
	run := func(t *testing.T, id, text string) []step {
		t.Helper()
		_, err := m.Prompt(ctx, PromptRequest{SessionID: id, Message: padded(text)})
		c.check(t, "prompt", err)
		return collect(t, text, settled)
	}
	start := func(t *testing.T) SessionInfo {
		t.Helper()
		cwd := t.TempDir()
		if err := os.WriteFile(filepath.Join(cwd, "note.txt"), []byte("NOTE\n"), 0o600); err != nil {
			t.Fatal(err)
		}
		info, err := m.Start(ctx, StartRequest{Cwd: cwd})
		if err != nil {
			t.Fatalf("Start: %v", err)
		}
		t.Cleanup(func() { m.Close(info.ID) })
		return info
	}
	compactions := func(t *testing.T, info SessionInfo) int {
		t.Helper()
		tr, err := sessions.Read(ctx, m.info(info.ID).File)
		if err != nil {
			t.Fatal(err)
		}
		n := 0
		for _, e := range tr.Entries {
			if e.Type == "compaction" {
				n++
			}
		}
		return n
	}
	same := func(t *testing.T, what string, got []step, want []step) {
		t.Helper()
		if fmt.Sprint(got) != fmt.Sprint(want) {
			t.Fatalf("%s:\n got  %+v\n want %+v", what, got, want)
		}
	}

	t.Run("compacts once after the run that crosses the threshold", func(t *testing.T) {
		info := start(t)
		same(t, "below the threshold", run(t, info.ID, "first turn USAGE=1000"), []step{
			{event: "reply", detail: "stop"}, {event: "settled", detail: "false"},
		})
		quiet(t, "below the threshold")
		// The tool turn's reply already reports 60%; the run goes on to its
		// final reply, and only then does the bridge compact.
		got := run(t, info.ID, "USE-TOOL USAGE=6000")
		got = append(got, collect(t, "threshold compaction", ended)...)
		got = append(got, collect(t, "status cleared", func(s step) bool { return s.event == "status" })...)
		// The bridge decides on the next macrotask after pi's agent_settled
		// handlers return, around pi's own agent_settled event.
		var runSteps, compaction []step
		for _, s := range got {
			if s.event == "reply" || s.event == "settled" {
				runSteps = append(runSteps, s)
			} else {
				compaction = append(compaction, s)
			}
		}
		same(t, "the run", runSteps, []step{
			{event: "reply", detail: "toolUse"}, {event: "reply", detail: "stop"}, {event: "settled", detail: "false"},
		})
		same(t, "the compaction", compaction, []step{
			{event: "status", detail: "50"},
			{event: "start", reason: "manual"},
			{event: "end", reason: "manual", detail: "compacted"},
			{event: "status", detail: ""},
		})
		if got[1].event != "reply" || got[1].detail != "stop" {
			t.Fatalf("the compaction began before the run's last reply: %+v", got)
		}
		quiet(t, "after the threshold compaction")
		// After the compaction the size is unknown until the next reply,
		// which reports 20%.
		same(t, "after the compaction", run(t, info.ID, "third turn USAGE=2000"), []step{
			{event: "reply", detail: "stop"}, {event: "settled", detail: "false"},
		})
		quiet(t, "after the compaction")
		if n := compactions(t, info); n != 1 {
			t.Fatalf("the session holds %d compactions, want 1", n)
		}
	})

	t.Run("adds nothing after pi compacts at its own limit", func(t *testing.T) {
		info := start(t)
		run(t, info.ID, "first turn USAGE=1000")
		quiet(t, "below the threshold")
		same(t, "pi's own compaction", run(t, info.ID, "second turn USAGE=9950"), []step{
			{event: "reply", detail: "stop"},
			{event: "start", reason: "threshold"},
			{event: "end", reason: "threshold", detail: "compacted"},
			{event: "settled", detail: "false"},
		})
		quiet(t, "after pi's own compaction")
		if n := compactions(t, info); n != 1 {
			t.Fatalf("the session holds %d compactions, want 1", n)
		}
	})

	// The only prompt is larger than what pi keeps: pi's cut lands on it,
	// and a compaction would fail with "Nothing to compact".
	t.Run("skips a context pi finds nothing to compact in", func(t *testing.T) {
		info := start(t)
		same(t, "one large prompt", run(t, info.ID, "first turn USAGE=6000"), []step{
			{event: "reply", detail: "stop"}, {event: "settled", detail: "false"},
		})
		quiet(t, "nothing to compact")
		if n := compactions(t, info); n != 0 {
			t.Fatalf("the session holds %d compactions, want 0", n)
		}
	})

	t.Run("pi refuses a prompt while the threshold compaction runs", func(t *testing.T) {
		info := start(t)
		run(t, info.ID, "first turn USAGE=1000")
		quiet(t, "below the threshold")
		release := make(chan struct{})
		mu.Lock()
		hold = release
		mu.Unlock()
		defer func() {
			mu.Lock()
			hold = nil
			mu.Unlock()
		}()
		_, err := m.Prompt(ctx, PromptRequest{SessionID: info.ID, Message: padded("second turn USAGE=6000")})
		c.check(t, "prompt", err)
		// The compaction may start before or after pi reports agent_settled.
		var seenSettled, seenStart bool
		collect(t, "settle and threshold compaction start", func(s step) bool {
			seenSettled = seenSettled || s.event == "settled"
			seenStart = seenStart || s.event == "start"
			return seenSettled && seenStart
		})
		_, err = m.Prompt(ctx, PromptRequest{SessionID: info.ID, Message: "too early"})
		if err == nil || !strings.Contains(err.Error(), "compaction is in progress") {
			t.Fatalf("a prompt during the compaction = %v, want pi's refusal", err)
		}
		close(release)
		same(t, "the held compaction", collect(t, "threshold compaction end", ended), []step{
			{event: "end", reason: "manual", detail: "compacted"},
		})
		collect(t, "status cleared", func(s step) bool { return s.event == "status" })
		same(t, "the next prompt", run(t, info.ID, "after USAGE=1000"), []step{
			{event: "reply", detail: "stop"}, {event: "settled", detail: "false"},
		})
	})
}
