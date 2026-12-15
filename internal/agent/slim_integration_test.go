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

// TestSlimContextRealPi slims a session's context through the bundled bridge
// in a real pi against a local fake provider (ADR-040). The next chat request
// carries placeholders instead of the old tool output and image and no longer
// carries the reasoning of the old turn's final reply, keeps the reasoning of
// its tool call (chat completions hosts require it there), keeps the newest
// turn whole, and keeps every tool call paired. pi then holds a context_edit with the slimmed
// content for each slimmed entry. The slim holds across a restart both
// before pi holds the edits (the bridge's record) and after (pi's own
// projection), and a compaction summary reads the slimmed messages.
func TestSlimContextRealPi(t *testing.T) {
	if os.Getenv("BRANDY_AGENT_INTEGRATION") != "1" {
		t.Skip("set BRANDY_AGENT_INTEGRATION=1 to run against the installed pi")
	}
	agentDir := t.TempDir()
	t.Setenv("PI_CODING_AGENT_DIR", agentDir)
	t.Setenv("PI_CODING_AGENT_SESSION_DIR", t.TempDir())
	t.Setenv("PI_OFFLINE", "1")
	ctx, cancel := context.WithTimeout(t.Context(), 150*time.Second)
	defer cancel()
	st := piinfo.Discover(ctx, os.Getenv("BRANDY_AGENT_PI"))
	if !st.Found || !st.Compatible {
		t.Fatalf("pi is not usable: %+v", st)
	}

	const (
		bigOutput = "BIG-OUTPUT-START"
		// How the provider request carries an image.
		imageData = "image_url"
		// The text the bridge sends instead of a removed tool output or image.
		outputPlaceholder = "Tool output removed from the context to save space"
		imagePlaceholder  = "Image removed from the context to save space"
	)
	var mu sync.Mutex
	var chats, summaries []string
	calls := 0
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		raw, _ := io.ReadAll(r.Body)
		body := string(raw)
		var req struct {
			Messages []struct {
				Role    string          `json:"role"`
				Content json.RawMessage `json:"content"`
			} `json:"messages"`
		}
		_ = json.Unmarshal(raw, &req)
		summary := strings.Contains(body, "context summarization assistant")
		mu.Lock()
		if summary {
			summaries = append(summaries, body)
		} else {
			chats = append(chats, body)
		}
		mu.Unlock()
		w.Header().Set("Content-Type", "text/event-stream")
		chunk := func(delta map[string]any, finish any) {
			data, _ := json.Marshal(map[string]any{
				"id": "chatcmpl-1", "object": "chat.completion.chunk", "created": 1, "model": "fake-model",
				"choices": []any{map[string]any{"index": 0, "delta": delta, "finish_reason": finish}},
				"usage":   map[string]any{"prompt_tokens": 10, "completion_tokens": 2, "total_tokens": 12},
			})
			fmt.Fprintf(w, "data: %s\n\n", data)
		}
		last := req.Messages[len(req.Messages)-1]
		// Each reply reasons about the user message it answers, so a request
		// shows whose reasoning it still carries.
		var user string
		for _, msg := range req.Messages {
			if msg.Role == "user" {
				user = string(msg.Content)
			}
		}
		word := "none"
		for _, w := range []string{"alpha", "beta", "gamma", "delta", "omega", "sigma"} {
			if strings.Contains(user, w) {
				word = w
			}
		}
		// A reply that calls a tool reasons with its own marker: slimming
		// keeps that reasoning.
		call := !summary && last.Role == "user" && strings.Contains(string(last.Content), toolMarker)
		if call {
			chunk(map[string]any{"role": "assistant", "reasoning_content": "CALL-REASON-" + word}, nil)
		} else if !summary {
			chunk(map[string]any{"role": "assistant", "reasoning_content": "THINK-" + word}, nil)
		}
		if call {
			mu.Lock()
			calls++
			id := fmt.Sprintf("call_%d", calls)
			mu.Unlock()
			chunk(map[string]any{"tool_calls": []any{map[string]any{
				"index": 0, "id": id, "type": "function",
				"function": map[string]any{"name": "read", "arguments": `{"path":"note.txt"}`},
			}}}, nil)
			chunk(map[string]any{}, "tool_calls")
		} else {
			chunk(map[string]any{"content": "Reply"}, nil)
			chunk(map[string]any{}, "stop")
		}
		fmt.Fprint(w, "data: [DONE]\n\n")
	}))
	t.Cleanup(srv.Close)
	models := fmt.Sprintf(`{"providers":{"fake":{"baseUrl":%q,"api":"openai-completions","apiKey":"test","models":[{"id":"fake-model","contextWindow":100000,"reasoning":true,"input":["text","image"]}]}}}`, srv.URL+"/v1")
	config := `{"defaultProvider":"fake","defaultModel":"fake-model","compaction":{"enabled":false,"keepRecentTokens":1},"images":{"autoResize":false}}`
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
	bridgeEvents := watchBridgeEvents(m)

	start := func(t *testing.T, req StartRequest) SessionInfo {
		t.Helper()
		info, err := m.Start(ctx, req)
		if err != nil {
			t.Fatalf("Start: %v", err)
		}
		t.Cleanup(func() { m.Close(info.ID) })
		return info
	}
	startNew := func(t *testing.T) SessionInfo {
		t.Helper()
		cwd := t.TempDir()
		note := bigOutput + strings.Repeat(" filler", 300) + "\n"
		if err := os.WriteFile(filepath.Join(cwd, "note.txt"), []byte(note), 0o600); err != nil {
			t.Fatal(err)
		}
		return start(t, StartRequest{Cwd: cwd})
	}
	// run sends text and returns the first chat request of its run.
	run := func(t *testing.T, id, text string, images ...Image) string {
		t.Helper()
		mu.Lock()
		before := len(chats)
		mu.Unlock()
		if _, err := m.Prompt(ctx, PromptRequest{SessionID: id, Message: text, Images: images}); err != nil {
			t.Fatalf("Prompt %q: %v", text, err)
		}
		select {
		case <-settled:
		case <-ctx.Done():
			t.Fatalf("the run of %q did not settle", text)
		}
		mu.Lock()
		defer mu.Unlock()
		for i := before; i < len(chats); i++ {
			if strings.Contains(chats[i], text) {
				return chats[i]
			}
		}
		t.Fatalf("no chat request for %q", text)
		return ""
	}
	type piEntry struct {
		ID          string          `json:"id"`
		Type        string          `json:"type"`
		CustomType  string          `json:"customType"`
		TargetID    string          `json:"targetId"`
		Replacement json.RawMessage `json:"replacement"`
		Data        struct {
			IDs  []string `json:"ids"`
			Keep int      `json:"keep"`
		} `json:"data"`
	}
	entries := func(t *testing.T, id string) []piEntry {
		t.Helper()
		raw, err := m.GetEntries(ctx, id)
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
	slimmedIDs := func(t *testing.T, id string) []string {
		t.Helper()
		var ids []string
		for _, e := range entries(t, id) {
			if e.Type == "custom" && e.CustomType == "brandy-agent-slim" {
				ids = append(ids, e.Data.IDs...)
			}
		}
		return ids
	}
	// replaced returns the targets of pi's context edits with content.
	replaced := func(t *testing.T, id string) map[string]string {
		t.Helper()
		out := map[string]string{}
		for _, e := range entries(t, id) {
			if e.Type == "context_edit" && string(e.Replacement) != "null" {
				out[e.TargetID] = string(e.Replacement)
			}
		}
		return out
	}
	// paired fails unless every tool result in the request answers a call
	// before it and every call has a result.
	paired := func(t *testing.T, body string) {
		t.Helper()
		var req struct {
			Messages []struct {
				Role       string `json:"role"`
				ToolCallID string `json:"tool_call_id"`
				ToolCalls  []struct {
					ID string `json:"id"`
				} `json:"tool_calls"`
			} `json:"messages"`
		}
		if err := json.Unmarshal([]byte(body), &req); err != nil {
			t.Fatal(err)
		}
		open := map[string]bool{}
		for _, msg := range req.Messages {
			for _, call := range msg.ToolCalls {
				open[call.ID] = true
			}
			if msg.Role == "tool" {
				if !open[msg.ToolCallID] {
					t.Fatalf("tool result %s has no call before it:\n%s", msg.ToolCallID, body)
				}
				delete(open, msg.ToolCallID)
			}
		}
		if len(open) > 0 {
			t.Fatalf("tool calls without a result %v:\n%s", open, body)
		}
	}
	// slimmedRequest fails unless body carries the first turn only as
	// placeholders and the reasoning of its tool call, the reasoning `kept` of
	// a kept turn, and `outputs` whole tool outputs of kept turns.
	slimmedRequest := func(t *testing.T, body, kept string, outputs int) {
		t.Helper()
		for _, gone := range []string{imageData, "THINK-alpha"} {
			if strings.Contains(body, gone) {
				t.Fatalf("the request still holds %s:\n%s", gone, body)
			}
		}
		if n := strings.Count(body, bigOutput); n != outputs {
			t.Fatalf("the request holds %d whole tool outputs; want %d:\n%s", n, outputs, body)
		}
		for _, want := range []string{outputPlaceholder, imagePlaceholder, "CALL-REASON-alpha", kept} {
			if !strings.Contains(body, want) {
				t.Fatalf("the request lacks %q:\n%s", want, body)
			}
		}
		paired(t, body)
	}
	// A 1x1 PNG.
	image := Image{Type: "image", MimeType: "image/png",
		Data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgAAACAAFUok9dAAAAAElFTkSuQmCC"}

	t.Run("slims old turns and keeps them slimmed across restarts", func(t *testing.T) {
		info := startNew(t)
		first := run(t, info.ID, "alpha "+toolMarker, image)
		if !strings.Contains(first, imageData) {
			t.Fatalf("the fake provider did not receive the image:\n%s", first)
		}
		second := run(t, info.ID, "beta")
		// Before slimming, the old turn's output and reasoning are sent.
		for _, want := range []string{bigOutput, imageData, "THINK-alpha"} {
			if !strings.Contains(second, want) {
				t.Fatalf("before slimming the request lacks %s:\n%s", want, second)
			}
		}
		if err := m.SlimContext(ctx, info.ID, 1); err != nil {
			t.Fatalf("SlimContext: %v", err)
		}
		ids := slimmedIDs(t, info.ID)
		// The user message's image, the output, and the final reply's
		// reasoning; the reply with the tool call keeps its reasoning.
		if len(ids) != 3 {
			t.Fatalf("slimmed entries = %v; want three from the first turn", ids)
		}
		// A restart before the next run: the bridge reads its record again.
		file := m.info(info.ID).File
		m.Close(info.ID)
		info = start(t, StartRequest{Path: file})
		body := run(t, info.ID, "gamma "+toolMarker)
		for _, name := range []string{"context", "turn_end", "agent_before_settle"} {
			bridgeEvents.eventFired(ctx, t, name)
		}
		slimmedRequest(t, body, "THINK-beta", 0)
		mu.Lock()
		last := chats[len(chats)-1]
		mu.Unlock()
		// The run's request after its own call carries that call's output.
		slimmedRequest(t, last, "CALL-REASON-gamma", 1)
		// pi now holds the slimmed content as its own edits.
		edits := replaced(t, info.ID)
		for _, id := range ids {
			if edits[id] == "" {
				t.Fatalf("pi has no context_edit with content for %s; edits %v", id, edits)
			}
			if strings.Contains(edits[id], bigOutput) || strings.Contains(edits[id], imageData) {
				t.Fatalf("pi's edit of %s keeps the old content: %s", id, edits[id])
			}
		}
		// A restart after: pi's projection keeps the slim without the record.
		file = m.info(info.ID).File
		m.Close(info.ID)
		info = start(t, StartRequest{Path: file})
		slimmedRequest(t, run(t, info.ID, "delta"), "THINK-gamma", 1)
		if len(replaced(t, info.ID)) != len(edits) {
			t.Fatalf("pi's edits changed after the restart: %v", replaced(t, info.ID))
		}
	})

	t.Run("slims the messages a compaction summarizes", func(t *testing.T) {
		info := startNew(t)
		run(t, info.ID, "alpha "+toolMarker, image)
		run(t, info.ID, "omega")
		run(t, info.ID, "sigma")
		if err := m.SlimContext(ctx, info.ID, 2); err != nil {
			t.Fatalf("SlimContext: %v", err)
		}
		mu.Lock()
		before := len(summaries)
		mu.Unlock()
		if _, err := m.Compact(ctx, info.ID, ""); err != nil {
			t.Fatalf("Compact: %v", err)
		}
		bridgeEvents.eventFired(ctx, t, "session_before_compact")
		bridgeEvents.eventFired(ctx, t, "session_compact")
		mu.Lock()
		got := strings.Join(summaries[before:], "\n")
		mu.Unlock()
		if got == "" || !strings.Contains(got, "alpha") || !strings.Contains(got, outputPlaceholder) {
			t.Fatalf("no summary request with the slimmed turn: %q", got)
		}
		if strings.Contains(got, bigOutput) || strings.Contains(got, imageData) {
			t.Fatalf("the summary request holds the slimmed output:\n%s", got)
		}
	})
}
