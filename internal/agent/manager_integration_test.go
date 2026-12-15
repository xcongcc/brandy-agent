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
	"strings"
	"testing"
	"time"

	"brandy-agent/internal/companions"
	"brandy-agent/internal/piinfo"
	"brandy-agent/internal/settings"
)

// This test starts the installed pi and sends every command that needs no
// model run, so it spends no model tokens. Each must succeed or fail with a
// pi error other than "Unknown command". Run with BRANDY_AGENT_INTEGRATION=1.
func TestStartAndInspectRealPi(t *testing.T) {
	if os.Getenv("BRANDY_AGENT_INTEGRATION") != "1" {
		t.Skip("set BRANDY_AGENT_INTEGRATION=1 to run against the installed pi")
	}
	st := piinfo.Discover(context.Background(), os.Getenv("BRANDY_AGENT_PI"))
	if !st.Found || !st.Compatible {
		t.Fatalf("pi is not usable: %+v", st)
	}
	t.Setenv("PI_CODING_AGENT_DIR", t.TempDir())
	t.Setenv("PI_CODING_AGENT_SESSION_DIR", t.TempDir())
	ctx, cancel := context.WithTimeout(context.Background(), 40*time.Second)
	defer cancel()
	c := newContract(t)

	events := make(chan Event, 256)
	m := newTestManager(t, nil, discovered(st), func(ev Event) {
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
	c.check(t, "get_state", err)
	if state.SessionID == "" {
		t.Fatalf("empty session id: %+v", state)
	}
	commands, err := m.GetCommands(ctx, info.ID)
	c.check(t, "get_commands", err)
	if len(commands) == 0 {
		t.Fatal("empty commands payload")
	}
	_, err = m.GetStats(ctx, info.ID)
	c.check(t, "get_session_stats", err)
	_, err = m.GetTree(ctx, info.ID)
	c.check(t, "get_tree", err)
	_, err = m.GetEntries(ctx, info.ID)
	c.check(t, "get_entries", err)
	_, err = m.GetModels(ctx, info.ID)
	c.check(t, "get_available_models", err)
	levels, err := m.GetThinkingLevels(ctx, info.ID)
	c.check(t, "get_available_thinking_levels", err)
	if len(levels) == 0 {
		t.Fatal("pi offers no thinking level")
	}
	c.check(t, "set_thinking_level", m.SetThinking(ctx, info.ID, levels[len(levels)-1]))
	c.check(t, "set_auto_compaction", m.SetAutoCompaction(ctx, info.ID, false))
	c.check(t, "set_session_name", m.SetName(ctx, info.ID, "Contract"))
	_, err = m.ClearQueue(ctx, info.ID)
	c.check(t, "clear_queue", err)
	c.check(t, "abort", m.Abort(ctx, info.ID))
	c.check(t, "abort_retry", m.AbortRetry(ctx, info.ID))
	m.Close(info.ID)
}

func TestStartAndInspectRealCompanion(t *testing.T) {
	if os.Getenv("BRANDY_AGENT_INTEGRATION") != "1" {
		t.Skip("set BRANDY_AGENT_INTEGRATION=1 to run against the installed pi")
	}
	t.Setenv("PI_CODING_AGENT_DIR", t.TempDir())
	t.Setenv("PI_CODING_AGENT_SESSION_DIR", t.TempDir())
	t.Setenv("BRANDY_AGENT_COMPANION_ID", "inherited-companion")
	t.Setenv("BRANDY_AGENT_COMPANIONS_INDEX", "inherited-index-path")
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
	comps := companions.New(store, os.Getenv("PI_CODING_AGENT_DIR"))
	companion, err := comps.Save(companions.SaveRequest{Name: "Name for the sidebar", Prompt: "A private persona prompt"})
	if err != nil {
		t.Fatal(err)
	}
	m := newTestManager(t, store, discovered(st), func(Event) {})
	t.Cleanup(m.shutdown)
	m.setDataDir(dataDir)
	SetCompanions(m, comps)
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

// The mode is set through the bridge command, which pi runs without a model
// call, on a session that already holds a message so pi writes to its file.
func TestPermissionModeSurvivesRestartWithRealPi(t *testing.T) {
	if os.Getenv("BRANDY_AGENT_INTEGRATION") != "1" {
		t.Skip("set BRANDY_AGENT_INTEGRATION=1 to run against the installed pi")
	}
	t.Setenv("PI_CODING_AGENT_DIR", t.TempDir())
	sessionDir := t.TempDir()
	t.Setenv("PI_CODING_AGENT_SESSION_DIR", sessionDir)
	ctx, cancel := context.WithTimeout(t.Context(), 60*time.Second)
	defer cancel()
	c := newContract(t)
	st := piinfo.Discover(ctx, os.Getenv("BRANDY_AGENT_PI"))
	if !st.Found || !st.Compatible {
		t.Fatalf("pi is not usable: %+v", st)
	}
	dataDir := t.TempDir()
	store, err := settings.Open(dataDir)
	if err != nil {
		t.Fatal(err)
	}
	cwd := t.TempDir()
	path := filepath.Join(sessionDir, "chat.jsonl")
	now := time.Now().UTC().Format(time.RFC3339Nano)
	header, _ := json.Marshal(map[string]any{"type": "session", "version": 3, "id": "0198a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b", "timestamp": now, "cwd": cwd})
	message, _ := json.Marshal(map[string]any{"type": "message", "id": "a1b2c3d4", "parentId": nil, "timestamp": now,
		"message": map[string]any{"role": "user", "content": "hello", "timestamp": time.Now().UnixMilli()}})
	if err := os.WriteFile(path, append(append(header, '\n'), append(message, '\n')...), 0o600); err != nil {
		t.Fatal(err)
	}

	statuses := make(chan string, 64)
	m := newTestManager(t, store, discovered(st), func(ev Event) {
		if ev.Kind != "extension-ui" {
			return
		}
		var req struct {
			Method     string  `json:"method"`
			StatusKey  string  `json:"statusKey"`
			StatusText *string `json:"statusText"`
		}
		if json.Unmarshal(ev.Raw, &req) == nil && req.Method == "setStatus" && req.StatusKey == "brandy-agent:guard" {
			text := ""
			if req.StatusText != nil {
				text = *req.StatusText
			}
			statuses <- text
		}
	})
	t.Cleanup(m.shutdown)
	m.setDataDir(dataDir)
	m.setGuardGate("on")
	bridgeEvents := watchBridgeEvents(m)
	waitStatus := func(want string) {
		t.Helper()
		for {
			select {
			case got := <-statuses:
				if got == want {
					return
				}
			case <-ctx.Done():
				t.Fatalf("no guard status %q", want)
			}
		}
	}

	info, err := m.Start(ctx, StartRequest{Path: path})
	if err != nil {
		t.Fatalf("Start: %v", err)
	}
	waitStatus("smart")
	if _, err := m.Prompt(ctx, PromptRequest{SessionID: info.ID, Message: "/brandy-agent-permissions allow"}); err != nil {
		t.Fatalf("switch: %v", err)
	}
	waitStatus("allow")
	m.Close(info.ID)
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(data), `"customType":"brandy-agent-permissions","data":{"mode":"allow"}`) {
		t.Fatalf("the session file has no mode entry:\n%s", data)
	}

	// The default is still Default; the reopened session keeps Full access.
	again, err := m.Start(ctx, StartRequest{Path: path})
	if err != nil {
		t.Fatalf("restart: %v", err)
	}
	waitStatus("allow")

	// Clone and fork replace the session inside the same pi process; both
	// continue in Full access although the default is Default.
	cloned, err := m.Clone(ctx, again.ID)
	c.check(t, "clone", err)
	if err != nil || cloned.Rejected != "" || cloned.Cancelled {
		t.Fatalf("Clone = %+v, %v", cloned, err)
	}
	waitStatus("allow")
	if cloned.File == path {
		t.Fatalf("clone kept the source file: %+v", cloned)
	}
	forked, err := m.Fork(ctx, again.ID, "a1b2c3d4")
	c.check(t, "fork", err)
	if err != nil || forked.Rejected != "" || forked.Cancelled {
		t.Fatalf("Fork = %+v, %v", forked, err)
	}
	waitStatus("allow")
	m.Close(again.ID)
	data, err = os.ReadFile(cloned.File)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Count(string(data), `"customType":"brandy-agent-permissions"`) < 2 {
		t.Fatalf("the clone did not record its carried mode:\n%s", data)
	}

	// Last, since moving the leaf off the first message ends the forks
	// above: tree navigation fires session_tree, a rename
	// session_info_changed, and closing pi session_shutdown.
	last, err := m.Start(ctx, StartRequest{Path: path})
	if err != nil {
		t.Fatalf("third start: %v", err)
	}
	waitStatus("allow")
	if err := m.NavigateTree(ctx, last.ID, "a1b2c3d4", false); err != nil {
		t.Fatalf("navigate: %v", err)
	}
	bridgeEvents.eventFired(ctx, t, "session_tree")
	if err := m.SetName(ctx, last.ID, "Renamed"); err != nil {
		t.Fatal(err)
	}
	bridgeEvents.eventFired(ctx, t, "session_info_changed")
	m.Close(last.ID)
	data, err = os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	// session_shutdown runs while pi exits, after Go has stopped reading
	// its statuses, so the bridge also saves its counts in the session file.
	bridgeEvents.shutdownSaved(t, data)
	bridgeEvents.eventFired(ctx, t, "session_shutdown")
}

// fakeCompletions serves pi's openai-completions API. It answers the bridge's
// title request with titleReply and every other request with "Hello", and
// sends each request body to bodies.
func fakeCompletions(t *testing.T, titleReply string, bodies chan<- string) *httptest.Server {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		bodies <- string(body)
		reply := "Hello"
		if strings.Contains(string(body), "You name chat sessions") {
			reply = titleReply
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
		chunk(map[string]any{"role": "assistant", "content": reply}, nil, nil)
		chunk(map[string]any{}, "stop", map[string]any{"prompt_tokens": 10, "completion_tokens": 2, "total_tokens": 12})
		fmt.Fprint(w, "data: [DONE]\n\n")
	}))
	t.Cleanup(srv.Close)
	return srv
}

// TestAutoTitleRealPi runs the bundled bridge in a real pi against a local
// fake provider, so it spends no model tokens.
func TestAutoTitleRealPi(t *testing.T) {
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
	bodies := make(chan string, 64)
	srv := fakeCompletions(t, "Greeting test.", bodies)
	models := fmt.Sprintf(`{"providers":{"fake":{"baseUrl":%q,"api":"openai-completions","apiKey":"test","models":[{"id":"fake-model"}]}}}`, srv.URL+"/v1")
	if err := os.WriteFile(filepath.Join(agentDir, "models.json"), []byte(models), 0o600); err != nil {
		t.Fatal(err)
	}
	// keepRecentTokens 1 lets a session of two short turns compact the first.
	if err := os.WriteFile(filepath.Join(agentDir, "settings.json"), []byte(`{"defaultProvider":"fake","defaultModel":"fake-model","compaction":{"keepRecentTokens":1}}`), 0o600); err != nil {
		t.Fatal(err)
	}
	dataDir := t.TempDir()
	store, err := settings.Open(dataDir)
	if err != nil {
		t.Fatal(err)
	}
	type piEvent struct {
		Type string          `json:"type"`
		Name string          `json:"name"`
		Raw  json.RawMessage `json:"-"`
	}
	events := make(chan piEvent, 256)
	m := newTestManager(t, store, discovered(st), func(ev Event) {
		// The coalescer turns each decoded text_delta into a "text" event.
		if ev.Kind == "text" && ev.Delta != "" {
			events <- piEvent{Type: "text"}
		}
		var raw piEvent
		if ev.Kind == "event" && json.Unmarshal(ev.Raw, &raw) == nil {
			raw.Raw = json.RawMessage(ev.Raw)
			events <- raw
		}
	})
	t.Cleanup(m.shutdown)
	m.setDataDir(dataDir)
	bridgeEvents := watchBridgeEvents(m)
	// waitEvent returns the next event of kind, or the next event at all
	// when kind is empty.
	waitEvent := func(kind string) piEvent {
		t.Helper()
		for {
			select {
			case ev := <-events:
				if kind == "" || ev.Type == kind {
					return ev
				}
			case <-ctx.Done():
				t.Fatalf("no %s event", kind)
			}
		}
	}
	drain := func() []string {
		var out []string
		for {
			select {
			case body := <-bodies:
				out = append(out, body)
			default:
				return out
			}
		}
	}
	// prompt sends text, waits for the run to settle, and checks the event
	// fields the page reads (frontend/src/lib/pi-types.ts).
	prompt := func(t *testing.T, id, text string) {
		t.Helper()
		res, err := m.Prompt(ctx, PromptRequest{SessionID: id, Message: text})
		c.check(t, "prompt", err)
		if res.Disposition != "started" {
			t.Fatalf("prompt disposition = %q, want started", res.Disposition)
		}
		deltas, ends := 0, 0
		for {
			ev := waitEvent("")
			var fields struct {
				AssistantMessageEvent *struct {
					Type string `json:"type"`
				} `json:"assistantMessageEvent"`
				Message json.RawMessage `json:"message"`
				Usage   json.RawMessage `json:"usage"`
				Aborted any             `json:"aborted"`
			}
			if ev.Raw != nil {
				if err := json.Unmarshal(ev.Raw, &fields); err != nil {
					t.Fatal(err)
				}
			}
			switch ev.Type {
			case "text":
				deltas++
			case "message_update":
				// The coalescer passes a text_delta through only when it
				// cannot decode it.
				if e := fields.AssistantMessageEvent; e != nil && e.Type == "text_delta" {
					t.Fatalf("text_delta the page cannot read: %s", ev.Raw)
				}
				// The coalescer keeps the last top-level usage on a merged
				// tool-call delta, which relies on pi sending it as an
				// object on every update.
				if len(fields.Usage) == 0 || fields.Usage[0] != '{' {
					t.Fatalf("message_update without a usage object: %s", ev.Raw)
				}
			case "message_end":
				if len(fields.Message) == 0 || string(fields.Message) == "null" {
					t.Fatalf("message_end without a message: %s", ev.Raw)
				}
				ends++
			case "agent_settled":
				if _, ok := fields.Aborted.(bool); !ok {
					t.Fatalf("agent_settled without a boolean aborted: %s", ev.Raw)
				}
				if deltas == 0 || ends == 0 {
					t.Fatalf("run settled after %d text deltas and %d message ends", deltas, ends)
				}
				return
			}
		}
	}

	t.Run("titles a new session and keeps the name after a restart", func(t *testing.T) {
		info, err := m.Start(ctx, StartRequest{Cwd: t.TempDir()})
		if err != nil {
			t.Fatalf("Start: %v", err)
		}
		prompt(t, info.ID, "hi")
		for _, name := range []string{"session_start", "before_agent_start", "context_with_system", "agent_end", "agent_settled"} {
			bridgeEvents.eventFired(ctx, t, name)
		}
		if got := waitEvent("session_info_changed").Name; got != "Greeting test" {
			t.Fatalf("generated name = %q", got)
		}
		sent := drain()
		if len(sent) != 2 || !strings.Contains(sent[1], "You name chat sessions") ||
			!strings.Contains(sent[1], "<user_message>\\nhi\\n</user_message>") {
			t.Fatalf("requests = %q", sent)
		}
		state, err := m.fetchState(ctx, info.ID, 15*time.Second)
		if err != nil {
			t.Fatal(err)
		}
		m.Close(info.ID)
		again, err := m.Start(ctx, StartRequest{Path: state.SessionFile})
		if err != nil {
			t.Fatalf("restart: %v", err)
		}
		if again.Name != "Greeting test" {
			t.Fatalf("restarted name = %q", again.Name)
		}
		prompt(t, again.ID, "more")
		prompt(t, again.ID, "again")
		for _, body := range drain() {
			if strings.Contains(body, "You name chat sessions") {
				t.Fatal("a resumed session asked for a title")
			}
		}
		m.Close(again.ID)
	})

	t.Run("a session renamed before its first message is never titled", func(t *testing.T) {
		info, err := m.Start(ctx, StartRequest{Cwd: t.TempDir()})
		if err != nil {
			t.Fatalf("Start: %v", err)
		}
		if err := m.SetName(ctx, info.ID, "Mine"); err != nil {
			t.Fatal(err)
		}
		_, err = m.SetModel(ctx, info.ID, "fake", "fake-model")
		c.check(t, "set_model", err)
		prompt(t, info.ID, "hi")
		// A title request would start right after the first run settles,
		// before the second run's request.
		prompt(t, info.ID, "again")
		sent := drain()
		if len(sent) != 2 {
			t.Fatalf("requests = %q", sent)
		}
		for _, body := range sent {
			if strings.Contains(body, "You name chat sessions") {
				t.Fatal("a renamed session asked for a title")
			}
		}
		state, err := m.fetchState(ctx, info.ID, 15*time.Second)
		if err != nil || state.SessionName != "Mine" {
			t.Fatalf("state = %+v, %v", state, err)
		}
		// With a name and a model set, get_state has every field SessionState reads.
		resp, err := m.call(ctx, info.ID, map[string]any{"type": "get_state"}, 15*time.Second)
		if err != nil {
			t.Fatal(err)
		}
		checkStateKeys(t, resp.Data)
		exported, err := ExportHtml(ctx, m, m.info(info.ID).File)
		c.check(t, "export_html", err)
		if !filepath.IsAbs(exported) || filepath.Dir(exported) != info.Cwd {
			t.Fatalf("export_html returned %q; want an absolute path in %q", exported, info.Cwd)
		}
		if html, err := os.ReadFile(exported); err != nil || !strings.Contains(string(html), "<html") {
			t.Fatalf("export_html wrote %q: %v", exported, err)
		}
		_, err = m.Compact(ctx, info.ID, "")
		c.check(t, "compact", err)
		m.Close(info.ID)
	})

	t.Run("a focused compaction puts the focus in pi's summary prompt", func(t *testing.T) {
		info, err := m.Start(ctx, StartRequest{Cwd: t.TempDir()})
		if err != nil {
			t.Fatalf("Start: %v", err)
		}
		// A named session asks for no title, so every request is pi's.
		if err := m.SetName(ctx, info.ID, "Focus"); err != nil {
			t.Fatal(err)
		}
		prompt(t, info.ID, "first")
		prompt(t, info.ID, "second")
		drain()
		const focus = "Keep the 压缩 marker 7f3a"
		// This compaction must succeed, not be refused as too small: pi
		// sends the summary request only when there is a turn to cut.
		_, err = m.Compact(ctx, info.ID, "  "+focus+"\n")
		if err != nil {
			t.Fatalf("compact with a focus: %v", err)
		}
		c.check(t, "compact", err)
		sent := drain()
		found := false
		for _, body := range sent {
			var req struct {
				Messages []struct {
					Content json.RawMessage `json:"content"`
				} `json:"messages"`
			}
			if err := json.Unmarshal([]byte(body), &req); err != nil {
				t.Fatalf("request body: %v", err)
			}
			for _, msg := range req.Messages {
				var text string
				if json.Unmarshal(msg.Content, &text) != nil {
					text = string(msg.Content)
				}
				if strings.Contains(text, focus) {
					found = true
				}
			}
		}
		if !found {
			t.Fatalf("no request of the compaction carries the focus %q: %q", focus, sent)
		}
		m.Close(info.ID)
	})
}

// TestAutoApprovalRealPi runs one judged allow and one floor ask through the
// bundled bridge in a real pi against a local fake provider, so it spends no
// model tokens. The fake model asks for a tool call, the bridge's AI check
// gets the judge reply, and the floor call is answered with Deny.
func TestAutoApprovalRealPi(t *testing.T) {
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
	judged := make(chan string, 16)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		data, _ := io.ReadAll(r.Body)
		body := string(data)
		w.Header().Set("Content-Type", "text/event-stream")
		chunk := func(delta map[string]any, finish any) {
			out, _ := json.Marshal(map[string]any{
				"id": "chatcmpl-1", "object": "chat.completion.chunk", "created": 1, "model": "fake-model",
				"choices": []any{map[string]any{"index": 0, "delta": delta, "finish_reason": finish}},
			})
			fmt.Fprintf(w, "data: %s\n\n", out)
		}
		switch {
		case strings.Contains(body, "You classify one pending tool call"):
			judged <- body
			chunk(map[string]any{"role": "assistant", "content": `{"decision":"allow","risk":"low","reason":"Lists a system folder without changing it."}`}, nil)
			chunk(map[string]any{}, "stop")
		case strings.Contains(body, "tool_call_id"):
			chunk(map[string]any{"role": "assistant", "content": "Done."}, nil)
			chunk(map[string]any{}, "stop")
		default:
			command := "ls /etc"
			if strings.Contains(body, "elevate") {
				command = "sudo ls"
			}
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
	type uiRequest struct {
		ID     string `json:"id"`
		Method string `json:"method"`
		Title  string `json:"title"`
	}
	type piEvent struct {
		Type string `json:"type"`
	}
	dialogs := make(chan uiRequest, 16)
	events := make(chan piEvent, 256)
	m := newTestManager(t, store, discovered(st), func(ev Event) {
		switch ev.Kind {
		case "extension-ui":
			var req uiRequest
			if json.Unmarshal(ev.Raw, &req) == nil && req.Method == "select" {
				dialogs <- req
			}
		case "event":
			var raw piEvent
			if json.Unmarshal(ev.Raw, &raw) == nil {
				events <- raw
			}
		}
	})
	t.Cleanup(m.shutdown)
	m.setDataDir(dataDir)
	m.setGuardGate("on")
	bridgeEvents := watchBridgeEvents(m)
	waitSettled := func() {
		t.Helper()
		for {
			select {
			case ev := <-events:
				if ev.Type == "agent_settled" {
					return
				}
			case <-ctx.Done():
				t.Fatal("the run did not settle")
			}
		}
	}
	entries := func(id string) string {
		t.Helper()
		raw, err := m.GetEntries(ctx, id)
		if err != nil {
			t.Fatal(err)
		}
		return string(raw)
	}

	t.Run("the AI check allows a flagged read-only command", func(t *testing.T) {
		info, err := m.Start(ctx, StartRequest{Cwd: t.TempDir(), PermissionMode: "auto"})
		if err != nil {
			t.Fatalf("Start: %v", err)
		}
		if _, err := m.Prompt(ctx, PromptRequest{SessionID: info.ID, Message: "list /etc"}); err != nil {
			t.Fatalf("prompt: %v", err)
		}
		waitSettled()
		select {
		case req := <-dialogs:
			t.Fatalf("an allowed call asked: %q", req.Title)
		default:
		}
		if len(judged) != 1 {
			t.Fatalf("judge requests = %d, want 1", len(judged))
		}
		body := <-judged
		if !strings.Contains(body, `\"command\":\"ls /etc\"`) || !strings.Contains(body, "outside_command") {
			t.Fatalf("judge request = %s", body)
		}
		got := entries(info.ID)
		if !strings.Contains(got, `"customType":"brandy-agent-approval"`) ||
			!strings.Contains(got, `"toolCallId":"call_1"`) ||
			!strings.Contains(got, "Lists a system folder without changing it.") {
			t.Fatalf("no approval entry in %s", got)
		}
		bridgeEvents.eventFired(ctx, t, "tool_call")
		m.Close(info.ID)
	})

	t.Run("a floor call asks without the AI check", func(t *testing.T) {
		info, err := m.Start(ctx, StartRequest{Cwd: t.TempDir(), PermissionMode: "auto"})
		if err != nil {
			t.Fatalf("Start: %v", err)
		}
		if _, err := m.Prompt(ctx, PromptRequest{SessionID: info.ID, Message: "elevate and list"}); err != nil {
			t.Fatalf("prompt: %v", err)
		}
		var req uiRequest
		select {
		case req = <-dialogs:
		case <-ctx.Done():
			t.Fatal("the floor call did not ask")
		}
		if !strings.HasPrefix(req.Title, "brandy-agent:approval\n") ||
			!strings.Contains(req.Title, `"floor":["privilege"]`) || strings.Contains(req.Title, `"judge"`) {
			t.Fatalf("approval title = %q", req.Title)
		}
		deny := "Deny"
		c.check(t, "extension_ui_response", m.RespondUI(ctx, info.ID, UIResponse{ID: req.ID, Value: &deny}))
		waitSettled()
		if len(judged) != 0 {
			t.Fatalf("a floor call reached the AI check: %d requests", len(judged))
		}
		if strings.Contains(entries(info.ID), "brandy-agent-approval") {
			t.Fatal("a denied floor call recorded an AI approval")
		}
		m.Close(info.ID)
	})
}

func TestRefreshModelsRealPi(t *testing.T) {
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

	streamStarted := make(chan struct{}, 1)
	releaseStream := make(chan struct{})
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.ReadAll(r.Body)
		select {
		case streamStarted <- struct{}{}:
		default:
		}
		select {
		case <-releaseStream:
		case <-r.Context().Done():
			return
		}
		w.Header().Set("Content-Type", "text/event-stream")
		fmt.Fprintf(w, "data: %s\n\n", `{"id":"chatcmpl-1","object":"chat.completion.chunk","created":1,"model":"fake-model","choices":[{"index":0,"delta":{"role":"assistant","content":"Done"},"finish_reason":null}]}`)
		fmt.Fprintf(w, "data: %s\n\n", `{"id":"chatcmpl-1","object":"chat.completion.chunk","created":1,"model":"fake-model","choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}`)
		fmt.Fprint(w, "data: [DONE]\n\n")
	}))
	defer func() {
		select {
		case <-releaseStream:
		default:
			close(releaseStream)
		}
		srv.Close()
	}()

	writeModels := func(providers map[string]any) {
		t.Helper()
		raw, err := json.Marshal(map[string]any{"providers": providers})
		if err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(agentDir, "models.json"), raw, 0o600); err != nil {
			t.Fatal(err)
		}
	}
	findModel := func(models []Model, provider, id string) (Model, bool) {
		for _, m := range models {
			if m.Provider == provider && m.ID == id {
				return m, true
			}
		}
		return Model{}, false
	}

	fakeProvider := map[string]any{
		"baseUrl": srv.URL + "/v1",
		"api":     "openai-completions",
		"apiKey":  "test",
		"models":  []map[string]any{{"id": "fake-model", "name": "Fake"}},
	}
	writeModels(map[string]any{"fake": fakeProvider})
	if err := os.WriteFile(filepath.Join(agentDir, "settings.json"), []byte(`{"defaultProvider":"fake","defaultModel":"fake-model"}`), 0o600); err != nil {
		t.Fatal(err)
	}

	dataDir := t.TempDir()
	store, err := settings.Open(dataDir)
	if err != nil {
		t.Fatal(err)
	}
	type piEvent struct {
		Type string `json:"type"`
	}
	events := make(chan piEvent, 128)
	m := newTestManager(t, store, discovered(st), func(ev Event) {
		var raw piEvent
		if ev.Kind == "event" && json.Unmarshal(ev.Raw, &raw) == nil {
			events <- raw
		}
	})
	t.Cleanup(m.shutdown)
	m.setDataDir(dataDir)

	info, err := m.Start(ctx, StartRequest{Cwd: t.TempDir()})
	if err != nil {
		t.Fatalf("Start: %v", err)
	}
	defer m.Close(info.ID)

	// 1. Add a new provider/model after session startup; RefreshModels makes it visible and selectable.
	writeModels(map[string]any{
		"fake": fakeProvider,
		"added": map[string]any{
			"baseUrl": srv.URL + "/v1",
			"api":     "openai-completions",
			"apiKey":  "test",
			"models":  []map[string]any{{"id": "added-model", "name": "Added"}},
		},
	})
	models, err := m.RefreshModels(ctx, info.ID)
	if err != nil {
		t.Fatalf("RefreshModels (add): %v", err)
	}
	if _, ok := findModel(models, "added", "added-model"); !ok {
		t.Fatalf("added/added-model missing after refresh: %+v", models)
	}
	selected, err := m.SetModel(ctx, info.ID, "added", "added-model")
	c.check(t, "set_model", err)
	if selected.Provider != "added" || selected.ID != "added-model" {
		t.Fatalf("SetModel = %+v", selected)
	}

	// 2. Modify an existing model's fields; RefreshModels returns the updated metadata.
	writeModels(map[string]any{
		"fake": fakeProvider,
		"added": map[string]any{
			"baseUrl": srv.URL + "/v1",
			"api":     "openai-completions",
			"apiKey":  "test",
			"models": []map[string]any{{
				"id":        "added-model",
				"name":      "Added Updated",
				"reasoning": true,
				"input":     []string{"text", "image"},
			}},
		},
	})
	models, err = m.RefreshModels(ctx, info.ID)
	if err != nil {
		t.Fatalf("RefreshModels (edit): %v", err)
	}
	updated, ok := findModel(models, "added", "added-model")
	if !ok || updated.Name != "Added Updated" || !updated.Reasoning || len(updated.Input) != 2 {
		t.Fatalf("updated model = %+v, ok=%v", updated, ok)
	}

	// 3. Remove the added provider; RefreshModels drops it.
	if _, err := m.SetModel(ctx, info.ID, "fake", "fake-model"); err != nil {
		t.Fatalf("SetModel back to fake: %v", err)
	}
	writeModels(map[string]any{"fake": fakeProvider})
	models, err = m.RefreshModels(ctx, info.ID)
	if err != nil {
		t.Fatalf("RefreshModels (remove): %v", err)
	}
	if _, ok := findModel(models, "added", "added-model"); ok {
		t.Fatalf("added/added-model still present after removal: %+v", models)
	}

	// 4. Refresh while a turn is actively streaming; it must return before the turn settles.
	res, err := m.Prompt(ctx, PromptRequest{SessionID: info.ID, Message: "hold stream"})
	if err != nil || res.Disposition != "started" {
		t.Fatalf("Prompt = %+v, %v", res, err)
	}
	select {
	case <-streamStarted:
	case <-ctx.Done():
		t.Fatal("streaming turn never reached server")
	}
	writeModels(map[string]any{
		"fake": fakeProvider,
		"streamed": map[string]any{
			"baseUrl": srv.URL + "/v1",
			"api":     "openai-completions",
			"apiKey":  "test",
			"models":  []map[string]any{{"id": "streamed-model", "name": "Streamed"}},
		},
	})
	models, err = m.RefreshModels(ctx, info.ID)
	if err != nil {
		t.Fatalf("RefreshModels (streaming): %v", err)
	}
	if _, ok := findModel(models, "streamed", "streamed-model"); !ok {
		t.Fatalf("streamed/streamed-model missing during stream: %+v", models)
	}
	close(releaseStream)
	for {
		select {
		case ev := <-events:
			if ev.Type == "agent_settled" {
				return
			}
		case <-ctx.Done():
			t.Fatal("streaming run did not settle")
		}
	}
}
