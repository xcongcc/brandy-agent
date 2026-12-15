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
	"brandy-agent/internal/sessions"
	"brandy-agent/internal/settings"
)

// toolMarker in a prompt makes the fake provider answer with one read tool
// call before its text reply.
const toolMarker = "USE-A-TOOL"

// reuseMarker makes that call's id call_0, as local OpenAI-compatible
// servers number calls per reply.
const reuseMarker = "REUSE-CALL-ID"

// TestDeleteMessagesRealPi deletes messages through the bundled bridge in a
// real pi against a local fake provider (ADR-037). The next chat request
// leaves out the deleted turn, keeps every tool call paired with its result,
// and pi then holds a native context_edit for each deleted entry. An undo
// before that brings the messages back; a compaction summary leaves pending
// deletions out; and the deletion belongs to its branch.
func TestDeleteMessagesRealPi(t *testing.T) {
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

	type chatMessage struct {
		Role       string          `json:"role"`
		Content    json.RawMessage `json:"content"`
		ToolCallID string          `json:"tool_call_id"`
		ToolCalls  []struct {
			ID string `json:"id"`
		} `json:"tool_calls"`
	}
	var mu sync.Mutex
	var chats, summaries []string
	calls := 0
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		raw, _ := io.ReadAll(r.Body)
		body := string(raw)
		var req struct {
			Messages []chatMessage `json:"messages"`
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
		if !summary && last.Role == "user" && strings.Contains(string(last.Content), toolMarker) {
			mu.Lock()
			calls++
			id := fmt.Sprintf("call_%d", calls)
			if strings.Contains(string(last.Content), reuseMarker) {
				id = "call_0"
			}
			mu.Unlock()
			chunk(map[string]any{"role": "assistant", "tool_calls": []any{map[string]any{
				"index": 0, "id": id, "type": "function",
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
	models := fmt.Sprintf(`{"providers":{"fake":{"baseUrl":%q,"api":"openai-completions","apiKey":"test","models":[{"id":"fake-model","contextWindow":100000}]}}}`, srv.URL+"/v1")
	config := `{"defaultProvider":"fake","defaultModel":"fake-model","compaction":{"enabled":false,"keepRecentTokens":1}}`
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

	start := func(t *testing.T) SessionInfo {
		t.Helper()
		cwd := t.TempDir()
		if err := os.WriteFile(filepath.Join(cwd, "note.txt"), []byte("NOTE-CONTENT\n"), 0o600); err != nil {
			t.Fatal(err)
		}
		info, err := m.Start(ctx, StartRequest{Cwd: cwd})
		if err != nil {
			t.Fatalf("Start: %v", err)
		}
		t.Cleanup(func() { m.Close(info.ID) })
		return info
	}
	// run sends text and returns the first chat request of its run.
	run := func(t *testing.T, id, text string) string {
		t.Helper()
		mu.Lock()
		before := len(chats)
		mu.Unlock()
		if _, err := m.Prompt(ctx, PromptRequest{SessionID: id, Message: text}); err != nil {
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
			IDs []string `json:"ids"`
		} `json:"data"`
		Message struct {
			Role       string          `json:"role"`
			Content    json.RawMessage `json:"content"`
			StopReason string          `json:"stopReason"`
		} `json:"message"`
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
	userEntry := func(t *testing.T, id, text string) string {
		t.Helper()
		for _, e := range entries(t, id) {
			if e.Type == "message" && e.Message.Role == "user" && strings.Contains(string(e.Message.Content), text) {
				return e.ID
			}
		}
		t.Fatalf("no user entry with %q", text)
		return ""
	}
	// paired fails unless every tool result in the request answers a call
	// before it and every call has a result.
	paired := func(t *testing.T, body string) {
		t.Helper()
		var req struct {
			Messages []chatMessage `json:"messages"`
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
	// settledEdits returns the targets of pi's native null context edits.
	settledEdits := func(t *testing.T, id string) map[string]bool {
		t.Helper()
		out := map[string]bool{}
		for _, e := range entries(t, id) {
			if e.Type == "context_edit" && string(e.Replacement) == "null" {
				out[e.TargetID] = true
			}
		}
		return out
	}

	t.Run("deletes a turn with its tool call", func(t *testing.T) {
		info := start(t)
		run(t, info.ID, "first SECRET-ONE "+toolMarker)
		run(t, info.ID, "second turn")
		if err := m.DeleteMessages(ctx, info.ID, userEntry(t, info.ID, "SECRET-ONE")); err != nil {
			t.Fatalf("DeleteMessages: %v", err)
		}
		var deleted []string
		for _, e := range entries(t, info.ID) {
			if e.Type == "custom" && e.CustomType == "brandy-agent-delete" {
				deleted = e.Data.IDs
			}
		}
		// The user message, the call, its result, and the final reply.
		if len(deleted) != 4 {
			t.Fatalf("deleted entries = %v; want the whole first turn", deleted)
		}
		body := run(t, info.ID, "third turn "+toolMarker)
		// The bridge filtered this request and wrote pi's edits at the
		// boundaries.
		for _, name := range []string{"context", "turn_end", "agent_before_settle"} {
			bridgeEvents.eventFired(ctx, t, name)
		}
		for _, gone := range []string{"SECRET-ONE", "NOTE-CONTENT", "call_1"} {
			if strings.Contains(body, gone) {
				t.Fatalf("the next request still holds %s:\n%s", gone, body)
			}
		}
		if !strings.Contains(body, "second turn") {
			t.Fatalf("the next request lost the kept turn:\n%s", body)
		}
		paired(t, body)
		// The run's later request, after its tool call, is paired too.
		mu.Lock()
		last := chats[len(chats)-1]
		mu.Unlock()
		paired(t, last)
		if strings.Contains(last, "SECRET-ONE") || strings.Contains(last, "call_1") {
			t.Fatalf("a later request holds the deleted turn:\n%s", last)
		}
		edits := settledEdits(t, info.ID)
		for _, id := range deleted {
			if !edits[id] {
				t.Fatalf("pi has no context_edit of %s; edits %v", id, edits)
			}
		}
		// Once pi applies it, the deletion cannot be undone.
		if err := m.RestoreMessages(ctx, info.ID, deleted[:1]); err != nil {
			t.Fatalf("RestoreMessages: %v", err)
		}
		if body := run(t, info.ID, "fourth turn"); strings.Contains(body, "SECRET-ONE") {
			t.Fatalf("an undo after the next run brought the turn back:\n%s", body)
		}
		// The reader passes the marker and pi's edits to the page.
		tr, err := sessions.Read(ctx, m.info(info.ID).File)
		if err != nil {
			t.Fatal(err)
		}
		marked, edited := false, 0
		for _, e := range tr.Entries {
			if e.Type == "custom" && e.CustomType == "brandy-agent-delete" {
				marked = true
			}
			if e.Type == "context_edit" && string(e.Replacement) == "null" {
				edited++
			}
		}
		if !marked || edited != len(deleted) {
			t.Fatalf("sessions.Read: marker %v, %d edits; entries %+v", marked, edited, tr.Entries)
		}
	})

	t.Run("keeps a later result whose call id repeats a deleted one", func(t *testing.T) {
		info := start(t)
		run(t, info.ID, "alpha "+toolMarker+" "+reuseMarker)
		run(t, info.ID, "beta "+toolMarker+" "+reuseMarker)
		var calls, results []string
		for _, e := range entries(t, info.ID) {
			switch {
			case e.Type == "message" && e.Message.Role == "assistant" && strings.Contains(string(e.Message.Content), "toolCall"):
				calls = append(calls, e.ID)
			case e.Type == "message" && e.Message.Role == "toolResult":
				results = append(results, e.ID)
			}
		}
		if len(calls) != 2 || len(results) != 2 {
			t.Fatalf("calls %v, results %v; want two of each", calls, results)
		}
		if err := m.DeleteMessages(ctx, info.ID, calls[0]); err != nil {
			t.Fatalf("DeleteMessages: %v", err)
		}
		for _, e := range entries(t, info.ID) {
			if e.Type == "custom" && e.CustomType == "brandy-agent-delete" {
				if want := []string{calls[0], results[0]}; strings.Join(e.Data.IDs, ",") != strings.Join(want, ",") {
					t.Fatalf("deleted %v; want %v", e.Data.IDs, want)
				}
			}
		}
		body := run(t, info.ID, "gamma")
		paired(t, body)
		if strings.Count(body, `"tool_call_id":"call_0"`) != 1 || !strings.Contains(body, "NOTE-CONTENT") {
			t.Fatalf("the request lost the kept turn's result:\n%s", body)
		}
		edits := settledEdits(t, info.ID)
		if !edits[calls[0]] || !edits[results[0]] || edits[results[1]] {
			t.Fatalf("pi's edits %v; want %s and %s, not %s", edits, calls[0], results[0], results[1])
		}
		// After pi applies the deletion the kept result is still the real one.
		body = run(t, info.ID, "delta")
		paired(t, body)
		if !strings.Contains(body, "NOTE-CONTENT") {
			t.Fatalf("the kept turn's result was replaced:\n%s", body)
		}
	})

	t.Run("deletes a reply and undoes a deletion before the next run", func(t *testing.T) {
		info := start(t)
		run(t, info.ID, "alpha SECRET-TWO "+toolMarker)
		var reply string
		for _, e := range entries(t, info.ID) {
			if e.Type == "message" && e.Message.Role == "assistant" && strings.Contains(string(e.Message.Content), "toolCall") {
				reply = e.ID
			}
		}
		if err := m.DeleteMessages(ctx, info.ID, reply); err != nil {
			t.Fatalf("DeleteMessages: %v", err)
		}
		if err := m.RestoreMessages(ctx, info.ID, []string{reply}); err != nil {
			t.Fatalf("RestoreMessages: %v", err)
		}
		body := run(t, info.ID, "beta")
		if !strings.Contains(body, "NOTE-CONTENT") {
			t.Fatalf("the undone deletion is still applied:\n%s", body)
		}
		paired(t, body)
		if err := m.DeleteMessages(ctx, info.ID, reply); err != nil {
			t.Fatalf("DeleteMessages: %v", err)
		}
		body = run(t, info.ID, "gamma")
		if strings.Contains(body, "NOTE-CONTENT") || !strings.Contains(body, "SECRET-TWO") {
			t.Fatalf("deleting the reply should keep the user message and drop the call:\n%s", body)
		}
		paired(t, body)
	})

	t.Run("leaves a pending deletion out of a compaction summary", func(t *testing.T) {
		info := start(t)
		run(t, info.ID, "delta SECRET-THREE")
		run(t, info.ID, "epsilon")
		run(t, info.ID, "zeta")
		if err := m.DeleteMessages(ctx, info.ID, userEntry(t, info.ID, "SECRET-THREE")); err != nil {
			t.Fatalf("DeleteMessages: %v", err)
		}
		mu.Lock()
		before := len(summaries)
		mu.Unlock()
		if _, err := m.Compact(ctx, info.ID, ""); err != nil {
			t.Fatalf("Compact: %v", err)
		}
		bridgeEvents.eventFired(ctx, t, "session_before_compact")
		mu.Lock()
		got := strings.Join(summaries[before:], "\n")
		mu.Unlock()
		if got == "" || !strings.Contains(got, "epsilon") {
			t.Fatalf("no summary request with the kept turns: %q", got)
		}
		if strings.Contains(got, "SECRET-THREE") {
			t.Fatalf("the summary request holds the deleted turn:\n%s", got)
		}
	})

	t.Run("applies to the branch it was made on", func(t *testing.T) {
		info := start(t)
		run(t, info.ID, "eta SECRET-FOUR")
		run(t, info.ID, "theta")
		var branchPoint string
		for _, e := range entries(t, info.ID) {
			if e.Type == "message" && e.Message.Role == "assistant" {
				branchPoint = e.ID
			}
		}
		if err := m.DeleteMessages(ctx, info.ID, userEntry(t, info.ID, "SECRET-FOUR")); err != nil {
			t.Fatalf("DeleteMessages: %v", err)
		}
		if body := run(t, info.ID, "iota"); strings.Contains(body, "SECRET-FOUR") {
			t.Fatalf("the deleted turn is in the request:\n%s", body)
		}
		// Back to the reply before the deletion: that branch never had it.
		if err := m.NavigateTree(ctx, info.ID, branchPoint, false); err != nil {
			t.Fatalf("NavigateTree: %v", err)
		}
		if body := run(t, info.ID, "kappa"); !strings.Contains(body, "SECRET-FOUR") {
			t.Fatalf("the other branch lost a turn it never deleted:\n%s", body)
		}
	})

	t.Run("leaves a pending deletion out of a branch summary", func(t *testing.T) {
		info := start(t)
		run(t, info.ID, "lambda")
		var branchPoint string
		for _, e := range entries(t, info.ID) {
			if e.Type == "message" && e.Message.Role == "assistant" {
				branchPoint = e.ID
			}
		}
		run(t, info.ID, "mu SECRET-FIVE")
		run(t, info.ID, "nu KEPT-NU")
		if err := m.DeleteMessages(ctx, info.ID, userEntry(t, info.ID, "SECRET-FIVE")); err != nil {
			t.Fatalf("DeleteMessages: %v", err)
		}
		mu.Lock()
		before := len(summaries)
		mu.Unlock()
		if err := m.NavigateTree(ctx, info.ID, branchPoint, true); err != nil {
			t.Fatalf("NavigateTree: %v", err)
		}
		bridgeEvents.eventFired(ctx, t, "session_before_tree")
		mu.Lock()
		got := strings.Join(summaries[before:], "\n")
		mu.Unlock()
		if got == "" || !strings.Contains(got, "KEPT-NU") {
			t.Fatalf("no branch summary request with the kept turn: %q", got)
		}
		if strings.Contains(got, "SECRET-FIVE") {
			t.Fatalf("the branch summary request holds the deleted turn:\n%s", got)
		}
	})
}
