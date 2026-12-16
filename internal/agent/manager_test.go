package agent

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"testing"
	"unicode/utf8"

	"brandy-agent/internal/ostest"
	"brandy-agent/internal/pitest"
	"brandy-agent/internal/settings"
)

func writeSessionFile(t *testing.T, cwd string) string {
	t.Helper()
	dir := t.TempDir()
	t.Setenv("PI_CODING_AGENT_SESSION_DIR", dir)
	path := filepath.Join(dir, "chat.jsonl")
	if err := os.WriteFile(path, []byte(`{"type":"session","cwd":`+ostest.JSONPath(cwd)+`}`+"\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	return path
}

// The first fake pi never answers get_state, so its Start stays pending
// until a second Start stops it. The second records "overlap" if it starts
// before the first has exited.
var singleWriterPi = pitest.Script{Sequence: []pitest.Program{
	{Rules: []pitest.Rule{pitest.On("get_state", pitest.NoReply())}, OnEOF: []pitest.Step{pitest.Marker("first-exited")}},
	{
		Startup: []pitest.Step{pitest.MarkIfMissing("first-exited", "overlap")},
		Rules:   []pitest.Rule{pitest.On("get_state", pitest.Reply(`{"sessionId":"second"}`))},
	},
}}

func TestStartStopsEarlierProcessOnSameFile(t *testing.T) {
	exe := fakePi(t, singleWriterPi)
	cwd := t.TempDir()
	path := writeSessionFile(t, cwd)
	starting := make(chan string, 4)
	m := newTestManager(t, nil, exe, func(ev Event) {
		if ev.Kind == "status" && ev.Status == "starting" {
			starting <- ev.SessionID
		}
	})
	t.Cleanup(m.shutdown)

	type result struct {
		info SessionInfo
		err  error
	}
	first := make(chan result, 1)
	go func() {
		info, err := m.Start(t.Context(), StartRequest{Path: path, Cwd: cwd})
		first <- result{info, err}
	}()
	firstID := <-starting

	second, err := m.Start(t.Context(), StartRequest{Path: path, Cwd: cwd})
	if err != nil {
		t.Fatalf("second Start: %v", err)
	}
	stale := <-first
	if stale.err == nil {
		t.Fatalf("the earlier Start on the same file succeeded: %+v", stale.info)
	}
	if _, err := os.Stat(filepath.Join(cwd, "overlap")); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("two pi processes overlapped on one session file: %v", err)
	}
	if _, err := os.Stat(filepath.Join(cwd, "first-exited")); err != nil {
		t.Fatalf("the earlier process was not stopped: %v", err)
	}
	if m.info(firstID).ID != "" {
		t.Fatal("the earlier session is still registered")
	}
	if got := m.info(second.ID); got.ID != second.ID || got.File != path {
		t.Fatalf("second session = %+v", got)
	}
}

// Answers get_state, then refuses fork and clone the way pi does for an
// unknown entry id.
var rejectingPi = pitest.Program{Rules: []pitest.Rule{
	pitest.On("fork", pitest.Reject("Invalid entry ID for forking")),
	pitest.On("clone", pitest.Reject("Invalid entry ID for forking")),
	pitest.On("get_state", pitest.Reply(`{"sessionId":"kept"}`)),
}}

func TestForkAndCloneReportRejectionWithoutDroppingSession(t *testing.T) {
	exe := fakePiProgram(t, rejectingPi)
	cwd := t.TempDir()
	path := writeSessionFile(t, cwd)
	m := newTestManager(t, nil, exe, func(Event) {})
	t.Cleanup(m.shutdown)
	info, err := m.Start(t.Context(), StartRequest{Path: path, Cwd: cwd})
	if err != nil {
		t.Fatalf("Start: %v", err)
	}

	forked, err := m.Fork(t.Context(), info.ID, "live-1-0")
	if err != nil || forked.Rejected != "Invalid entry ID for forking" {
		t.Fatalf("Fork = %+v, %v; want a rejection result", forked, err)
	}
	cloned, err := m.Clone(t.Context(), info.ID)
	if err != nil || cloned.Rejected == "" {
		t.Fatalf("Clone = %+v, %v; want a rejection result", cloned, err)
	}
	if _, err := m.fetchState(t.Context(), info.ID, commandTimeout); err != nil {
		t.Fatalf("the session should stay usable after a rejection: %v", err)
	}
	if got := m.info(info.ID); got.File != path {
		t.Fatalf("session after rejection = %+v", got)
	}
}

// Reports a name on the first get_state and none after a fork, as pi does
// when the forked path has no rename.
var renamedThenForkedPi = pitest.Program{Rules: []pitest.Rule{
	pitest.On("fork", pitest.Reply(`{}`)),
	pitest.OnNth("get_state", 1, pitest.Reply(`{"sessionId":"named","sessionName":"Old name"}`)),
	pitest.On("get_state", pitest.Reply(`{"sessionId":"forked"}`)),
}}

func TestForkTakesPiNameEvenWhenUnnamed(t *testing.T) {
	exe := fakePiProgram(t, renamedThenForkedPi)
	cwd := t.TempDir()
	path := writeSessionFile(t, cwd)
	m := newTestManager(t, nil, exe, func(Event) {})
	t.Cleanup(m.shutdown)
	info, err := m.Start(t.Context(), StartRequest{Path: path, Cwd: cwd})
	if err != nil {
		t.Fatalf("Start: %v", err)
	}
	if info.Name != "Old name" {
		t.Fatalf("Start name = %q", info.Name)
	}
	forked, err := m.Fork(t.Context(), info.ID, "entry-1")
	if err != nil {
		t.Fatalf("Fork: %v", err)
	}
	if forked.PiSessionID != "forked" || forked.Name != "" {
		t.Fatalf("Fork = %+v; want pi's unnamed fork", forked)
	}
}

// Records the bridge environment in the project directory (pi's working
// directory), then answers get_state.
var envRecordingPi = pitest.Program{
	Startup: []pitest.Step{{Env: "env"}},
	Rules:   []pitest.Rule{pitest.On("get_state", pitest.Reply(`{"sessionId":"s"}`))},
}

// recordedEnv reads the variables envRecordingPi recorded in cwd.
func recordedEnv(t *testing.T, cwd string) map[string]string {
	t.Helper()
	data, err := os.ReadFile(filepath.Join(cwd, "env"))
	if err != nil {
		t.Fatal(err)
	}
	env := map[string]string{}
	for line := range strings.Lines(string(data)) {
		key, value, _ := strings.Cut(strings.TrimSuffix(line, "\n"), "=")
		env[key] = value
	}
	return env
}

func TestStartPassesGuardGateAndPermissionMode(t *testing.T) {
	exe := fakePiProgram(t, envRecordingPi)
	store, err := settings.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	readEnv := func(t *testing.T, cwd string) string {
		t.Helper()
		env := recordedEnv(t, cwd)
		return "gate=" + env["BRANDY_AGENT_GUARD"] + "\nmode=" + env["BRANDY_AGENT_PERMISSION_MODE"] + "\n"
	}
	for _, tc := range []struct {
		name, gate, defaultMode, requested, want string
	}{
		{"default mode from settings", "on", "smart", "", "gate=on\nmode=smart\n"},
		{"full access default", "on", "allow", "", "gate=on\nmode=allow\n"},
		{"auto default", "on", "auto", "", "gate=on\nmode=auto\n"},
		{"requested auto wins over the default", "on", "allow", "auto", "gate=on\nmode=auto\n"},
		{"requested mode wins over the default", "on", "smart", "allow", "gate=on\nmode=allow\n"},
		{"gate off still carries the mode", "off", "allow", "", "gate=off\nmode=allow\n"},
		{"unknown gate is off", "smart", "smart", "", "gate=off\nmode=smart\n"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if err := store.Update(func(c *settings.Settings) error {
				c.Permissions.Policy = settings.PermissionPolicy(tc.defaultMode)
				return nil
			}); err != nil {
				t.Fatal(err)
			}
			m := newTestManager(t, store, exe, func(Event) {})
			t.Cleanup(m.shutdown)
			m.setGuardGate(tc.gate)
			cwd := workDir(t, m)
			if _, err := m.Start(t.Context(), StartRequest{Cwd: cwd, PermissionMode: tc.requested}); err != nil {
				t.Fatalf("Start: %v", err)
			}
			if got := readEnv(t, cwd); got != tc.want {
				t.Fatalf("env = %q, want %q", got, tc.want)
			}
		})
	}

	t.Run("resume uses the default at that moment", func(t *testing.T) {
		m := newTestManager(t, store, exe, func(Event) {})
		t.Cleanup(m.shutdown)
		m.setGuardGate("on")
		if err := store.Update(func(c *settings.Settings) error {
			c.Permissions.Policy = settings.PolicyAllow
			return nil
		}); err != nil {
			t.Fatal(err)
		}
		cwd := workDir(t, m)
		path := writeSessionFile(t, cwd)
		if _, err := m.Start(t.Context(), StartRequest{Path: path}); err != nil {
			t.Fatalf("Start: %v", err)
		}
		if got := readEnv(t, cwd); got != "gate=on\nmode=allow\n" {
			t.Fatalf("env = %q", got)
		}
	})
}

func TestStartPassesAutoTitleSetting(t *testing.T) {
	exe := fakePiProgram(t, envRecordingPi)
	store, err := settings.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	start := func(t *testing.T, store *settings.Store) string {
		t.Helper()
		m := newTestManager(t, store, exe, func(Event) {})
		t.Cleanup(m.shutdown)
		cwd := workDir(t, m)
		if _, err := m.Start(t.Context(), StartRequest{Cwd: cwd}); err != nil {
			t.Fatalf("Start: %v", err)
		}
		return recordedEnv(t, cwd)["BRANDY_AGENT_AUTO_TITLE"]
	}
	if got := start(t, store); got != "on" {
		t.Fatalf("default auto title = %q, want on", got)
	}
	if err := store.Update(func(c *settings.Settings) error {
		c.AutoTitle = false
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	if got := start(t, store); got != "off" {
		t.Fatalf("auto title after turning it off = %q, want off", got)
	}
}

func TestStartPassesCompactAtSetting(t *testing.T) {
	exe := fakePiProgram(t, envRecordingPi)
	start := func(t *testing.T, store *settings.Store) string {
		t.Helper()
		m := newTestManager(t, store, exe, func(Event) {})
		t.Cleanup(m.shutdown)
		cwd := workDir(t, m)
		if _, err := m.Start(t.Context(), StartRequest{Cwd: cwd}); err != nil {
			t.Fatalf("Start: %v", err)
		}
		return recordedEnv(t, cwd)["BRANDY_AGENT_COMPACT_AT"]
	}
	if got := start(t, nil); got != "0" {
		t.Fatalf("compact at without a settings store = %q, want 0", got)
	}
	store, err := settings.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	if got := start(t, store); got != "0" {
		t.Fatalf("default compact at = %q, want 0", got)
	}
	if err := store.Update(func(c *settings.Settings) error {
		c.CompactAt = 70
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	if got := start(t, store); got != "70" {
		t.Fatalf("compact at after setting 70%% = %q, want 70", got)
	}
}

func TestStartRejectsPermissionModeBeforeSpawning(t *testing.T) {
	m := newTestManager(t, nil, nil, func(Event) {})
	t.Cleanup(m.shutdown)
	if _, err := m.Start(t.Context(), StartRequest{Path: "existing.jsonl", PermissionMode: "allow"}); err == nil || !strings.Contains(err.Error(), "new session") {
		t.Fatalf("a resumed session must keep its own mode, got %v", err)
	}
	for _, mode := range []string{"ask", "Auto", "off", "Allow"} {
		if _, err := m.Start(t.Context(), StartRequest{Cwd: t.TempDir(), PermissionMode: mode}); err == nil || !strings.Contains(err.Error(), "unknown permission mode") {
			t.Fatalf("mode %q: got %v", mode, err)
		}
	}
}

// Answers get_state, returns two queued texts for clear_queue, and records
// every command it receives in the project directory.
var queuePi = pitest.Program{
	Record: "commands",
	Rules: []pitest.Rule{
		pitest.On("clear_queue", pitest.Reply(`{"steering":["Change direction"],"followUp":["Summarize when finished"]}`)),
		pitest.On("abort_retry", pitest.Step{Respond: &pitest.Answer{}}),
		pitest.On("get_state", pitest.Reply(`{"sessionId":"q"}`)),
	},
}

func TestClearQueueReturnsQueuedTextAndAbortRetrySendsItsCommand(t *testing.T) {
	exe := fakePiProgram(t, queuePi)
	cwd := t.TempDir()
	path := writeSessionFile(t, cwd)
	m := newTestManager(t, nil, exe, func(Event) {})
	t.Cleanup(m.shutdown)
	info, err := m.Start(t.Context(), StartRequest{Path: path, Cwd: cwd})
	if err != nil {
		t.Fatalf("Start: %v", err)
	}

	queued, err := m.ClearQueue(t.Context(), info.ID)
	if err != nil {
		t.Fatalf("ClearQueue: %v", err)
	}
	if !slices.Equal(queued.Steering, []string{"Change direction"}) ||
		!slices.Equal(queued.FollowUp, []string{"Summarize when finished"}) {
		t.Fatalf("ClearQueue = %+v", queued)
	}
	if err := m.AbortRetry(t.Context(), info.ID); err != nil {
		t.Fatalf("AbortRetry: %v", err)
	}
	data, err := os.ReadFile(filepath.Join(cwd, "commands"))
	if err != nil {
		t.Fatal(err)
	}
	lines := strings.Split(strings.TrimSpace(string(data)), "\n")
	if len(lines) != 3 || !strings.Contains(lines[1], `"type":"clear_queue"`) ||
		!strings.Contains(lines[2], `"type":"abort_retry"`) {
		t.Fatalf("pi received %q", lines)
	}
	if _, err := m.ClearQueue(t.Context(), "missing"); !errors.Is(err, ErrNoSession) {
		t.Fatalf("ClearQueue on an unknown session = %v, want ErrNoSession", err)
	}
}

// Answers clear_queue without data, as when nothing is queued in a pi that
// omits empty fields.
var emptyQueuePi = pitest.Program{Rules: []pitest.Rule{
	pitest.On("clear_queue", pitest.Step{Respond: &pitest.Answer{}}),
	pitest.On("get_state", pitest.Reply(`{"sessionId":"q"}`)),
}}

func TestClearQueueReturnsEmptyListsWithoutData(t *testing.T) {
	exe := fakePiProgram(t, emptyQueuePi)
	cwd := t.TempDir()
	path := writeSessionFile(t, cwd)
	m := newTestManager(t, nil, exe, func(Event) {})
	t.Cleanup(m.shutdown)
	info, err := m.Start(t.Context(), StartRequest{Path: path, Cwd: cwd})
	if err != nil {
		t.Fatalf("Start: %v", err)
	}
	queued, err := m.ClearQueue(t.Context(), info.ID)
	if err != nil {
		t.Fatalf("ClearQueue: %v", err)
	}
	if queued.Steering == nil || queued.FollowUp == nil || len(queued.Steering)+len(queued.FollowUp) != 0 {
		t.Fatalf("ClearQueue = %#v; want two empty lists", queued)
	}
}

func TestExportPathResolvesAgainstSessionCwd(t *testing.T) {
	cwd := t.TempDir()
	absOut := filepath.Join(t.TempDir(), "out.html")
	cases := []struct{ name, cwd, path, want string }{
		{"relative name", cwd, "pi-session-abc.html", filepath.Join(cwd, "pi-session-abc.html")},
		{"absolute path", cwd, absOut, absOut},
	}
	if runtime.GOOS == "windows" {
		cases = append(cases,
			struct{ name, cwd, path, want string }{"drive path", `C:\proj`, `C:\out\s.html`, `C:\out\s.html`},
			struct{ name, cwd, path, want string }{"name on a drive", `C:\proj`, "pi-session-abc.html", `C:\proj\pi-session-abc.html`},
			struct{ name, cwd, path, want string }{"UNC path", `C:\proj`, `\\server\share\s.html`, `\\server\share\s.html`},
		)
	}
	for _, c := range cases {
		got, err := exportPath(c.cwd, c.path)
		if err != nil || got != c.want || !filepath.IsAbs(got) {
			t.Errorf("%s: exportPath(%q, %q) = %q, %v; want %q", c.name, c.cwd, c.path, got, err, c.want)
		}
	}
	if got, err := exportPath(cwd, ""); err == nil {
		t.Errorf("exportPath with an empty path = %q; want an error", got)
	}
}

// exportingPi answers export_html with path, as pi does after writing the file.
func exportingPi(t *testing.T, path string) pitest.Program {
	t.Helper()
	data, err := json.Marshal(map[string]string{"path": path})
	if err != nil {
		t.Fatal(err)
	}
	return pitest.Program{Rules: []pitest.Rule{
		pitest.On("export_html", pitest.Reply(string(data))),
		pitest.On("get_state", pitest.Reply(`{"sessionId":"x"}`)),
	}}
}

func TestExportHtmlReturnsAbsolutePath(t *testing.T) {
	absOut := filepath.Join(t.TempDir(), "out.html")
	for _, c := range []struct{ reply, want string }{
		{"pi-session-x.html", ""},
		{absOut, absOut},
	} {
		exe := fakePiProgram(t, exportingPi(t, c.reply))
		cwd := t.TempDir()
		path := writeSessionFile(t, cwd)
		m := newTestManager(t, nil, exe, func(Event) {})
		info, err := m.Start(t.Context(), StartRequest{Path: path, Cwd: cwd})
		if err != nil {
			m.shutdown()
			t.Fatalf("Start: %v", err)
		}
		want := c.want
		if want == "" {
			want = filepath.Join(info.Cwd, c.reply)
		}
		got, err := ExportHtml(t.Context(), m, path)
		m.shutdown()
		if err != nil || got != want {
			t.Errorf("ExportHtml with pi reporting %q = %q, %v; want %q", c.reply, got, err, want)
		}
	}
}

func TestGetModelsReturnsEmptySliceWithoutData(t *testing.T) {
	exe := fakePiProgram(t, pitest.Program{Rules: []pitest.Rule{
		pitest.On("get_available_models", pitest.Reply(`{}`)),
		pitest.On("get_state", pitest.Reply(`{"sessionId":"m"}`)),
	}})
	cwd := t.TempDir()
	path := writeSessionFile(t, cwd)
	m := newTestManager(t, nil, exe, func(Event) {})
	t.Cleanup(m.shutdown)
	info, err := m.Start(t.Context(), StartRequest{Path: path, Cwd: cwd})
	if err != nil {
		t.Fatalf("Start: %v", err)
	}
	models, err := m.GetModels(t.Context(), info.ID)
	if err != nil {
		t.Fatalf("GetModels: %v", err)
	}
	if models == nil || len(models) != 0 {
		t.Fatalf("GetModels = %#v; want non-nil empty slice", models)
	}
}

func TestRefreshModelsRunsBridgeCommandAndReloads(t *testing.T) {
	exe := fakePiProgram(t, pitest.Program{
		Record: "commands",
		Rules: []pitest.Rule{
			pitest.On("prompt", pitest.Reply(`{"disposition":"handled"}`)),
			pitest.On("get_available_models", pitest.Reply(`{"models":[{"id":"fresh","name":"Fresh","provider":"custom","api":"openai-completions"}]}`)),
			pitest.On("get_state", pitest.Reply(`{"sessionId":"r"}`)),
		},
	})
	cwd := t.TempDir()
	path := writeSessionFile(t, cwd)
	m := newTestManager(t, nil, exe, func(Event) {})
	t.Cleanup(m.shutdown)
	info, err := m.Start(t.Context(), StartRequest{Path: path, Cwd: cwd})
	if err != nil {
		t.Fatalf("Start: %v", err)
	}
	models, err := m.RefreshModels(t.Context(), info.ID)
	if err != nil {
		t.Fatalf("RefreshModels: %v", err)
	}
	if len(models) != 1 || models[0].Provider != "custom" || models[0].ID != "fresh" {
		t.Fatalf("RefreshModels = %+v", models)
	}
	recorded, err := os.ReadFile(filepath.Join(cwd, "commands"))
	if err != nil || !strings.Contains(string(recorded), `"message":"/brandy-agent-refresh-models"`) {
		t.Fatalf("recorded commands = %q, %v", recorded, err)
	}

	unhandledExe := fakePiProgram(t, pitest.Program{Rules: []pitest.Rule{
		pitest.On("prompt", pitest.Reply(`{"disposition":"started"}`)),
		pitest.On("get_state", pitest.Reply(`{"sessionId":"r2"}`)),
	}})
	m2 := newTestManager(t, nil, unhandledExe, func(Event) {})
	t.Cleanup(m2.shutdown)
	info2, err := m2.Start(t.Context(), StartRequest{Path: writeSessionFile(t, t.TempDir()), Cwd: t.TempDir()})
	if err != nil {
		t.Fatalf("Start 2: %v", err)
	}
	if _, err := m2.RefreshModels(t.Context(), info2.ID); err == nil || !strings.Contains(err.Error(), "model refresh command") {
		t.Fatalf("RefreshModels without handled disposition = %v; want error", err)
	}
}

func TestDeleteMessagesRunsBridgeCommand(t *testing.T) {
	exe := fakePiProgram(t, pitest.Program{
		Record: "commands",
		Rules: []pitest.Rule{
			pitest.On("prompt", pitest.Reply(`{"disposition":"handled"}`)),
			pitest.On("get_state", pitest.Reply(`{"sessionId":"d"}`)),
		},
	})
	cwd := t.TempDir()
	m := newTestManager(t, nil, exe, func(Event) {})
	t.Cleanup(m.shutdown)
	info, err := m.Start(t.Context(), StartRequest{Path: writeSessionFile(t, cwd), Cwd: cwd})
	if err != nil {
		t.Fatalf("Start: %v", err)
	}
	if err := m.DeleteMessages(t.Context(), info.ID, "a1b2c3d4"); err != nil {
		t.Fatalf("DeleteMessages: %v", err)
	}
	if err := m.RestoreMessages(t.Context(), info.ID, []string{"a1b2c3d4", "e5f6"}); err != nil {
		t.Fatalf("RestoreMessages: %v", err)
	}
	// An id the bridge would read as two arguments, or none, never reaches pi.
	for _, ids := range [][]string{{"a1 b2"}, {""}, {"a/b"}, {}} {
		if err := m.RestoreMessages(t.Context(), info.ID, ids); err == nil {
			t.Fatalf("RestoreMessages(%q) = nil; want an error", ids)
		}
	}
	recorded, err := os.ReadFile(filepath.Join(cwd, "commands"))
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{
		`"message":"/brandy-agent-delete delete a1b2c3d4"`,
		`"message":"/brandy-agent-delete restore a1b2c3d4 e5f6"`,
	} {
		if !strings.Contains(string(recorded), want) {
			t.Fatalf("recorded commands = %q; want %s", recorded, want)
		}
	}
	if strings.Count(string(recorded), "brandy-agent-delete") != 2 {
		t.Fatalf("recorded commands = %q; want two delete commands", recorded)
	}
}

func TestSlimContextRunsBridgeCommand(t *testing.T) {
	exe := fakePiProgram(t, pitest.Program{
		Record: "commands",
		Rules: []pitest.Rule{
			pitest.On("prompt", pitest.Reply(`{"disposition":"handled"}`)),
			pitest.On("get_state", pitest.Reply(`{"sessionId":"d"}`)),
		},
	})
	cwd := t.TempDir()
	m := newTestManager(t, nil, exe, func(Event) {})
	t.Cleanup(m.shutdown)
	info, err := m.Start(t.Context(), StartRequest{Path: writeSessionFile(t, cwd), Cwd: cwd})
	if err != nil {
		t.Fatalf("Start: %v", err)
	}
	if err := m.SlimContext(t.Context(), info.ID, 2); err != nil {
		t.Fatalf("SlimContext: %v", err)
	}
	// A count outside the bridge's range never reaches pi.
	for _, keep := range []int{0, -1, 101} {
		if err := m.SlimContext(t.Context(), info.ID, keep); err == nil {
			t.Fatalf("SlimContext(%d) = nil; want an error", keep)
		}
	}
	recorded, err := os.ReadFile(filepath.Join(cwd, "commands"))
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(recorded), `"message":"/brandy-agent-slim 2"`) ||
		strings.Count(string(recorded), "brandy-agent-slim") != 1 {
		t.Fatalf("recorded commands = %q; want one slim command keeping 2 turns", recorded)
	}
}

func TestCompactFocusTrimsAndCutsByRune(t *testing.T) {
	han := strings.Repeat("压", MaxCompactFocus)
	for _, tc := range []struct{ name, in, want string }{
		{"blank", " \n\t ", ""},
		{"trimmed", "  keep the failing test  \n", "keep the failing test"},
		{"at the limit", han, han},
		{"cut after the limit", han + "缩", han},
		{"cut before a trailing space", strings.Repeat("a", MaxCompactFocus-1) + " tail", strings.Repeat("a", MaxCompactFocus-1)},
		{"multiline kept", "Goal\nNext steps", "Goal\nNext steps"},
		{"invalid UTF-8 replaced", "a\xffb", "a�b"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got := compactFocus(tc.in)
			if got != tc.want {
				t.Fatalf("compactFocus = %q (%d runes), want %q (%d runes)", got, utf8.RuneCountInString(got), tc.want, utf8.RuneCountInString(tc.want))
			}
			if !utf8.ValidString(got) {
				t.Fatalf("compactFocus returned invalid UTF-8: %q", got)
			}
		})
	}
}

func TestCompactSendsFocusOnlyWhenGiven(t *testing.T) {
	exe := fakePiProgram(t, pitest.Program{
		Record: "commands",
		Rules: []pitest.Rule{
			pitest.On("compact", pitest.Reply(`{"summary":"s","tokensBefore":1}`)),
			pitest.On("get_state", pitest.Reply(`{"sessionId":"c"}`)),
		},
	})
	cwd := t.TempDir()
	path := writeSessionFile(t, cwd)
	m := newTestManager(t, nil, exe, func(Event) {})
	t.Cleanup(m.shutdown)
	info, err := m.Start(t.Context(), StartRequest{Path: path, Cwd: cwd})
	if err != nil {
		t.Fatalf("Start: %v", err)
	}
	for _, focus := range []string{"", "  ", " 保留失败的测试 " + strings.Repeat("压", MaxCompactFocus)} {
		if _, err := m.Compact(t.Context(), info.ID, focus); err != nil {
			t.Fatalf("Compact(%.20q): %v", focus, err)
		}
	}
	data, err := os.ReadFile(filepath.Join(cwd, "commands"))
	if err != nil {
		t.Fatal(err)
	}
	lines := strings.Split(strings.TrimSpace(string(data)), "\n")
	if len(lines) != 4 {
		t.Fatalf("pi received %q", lines)
	}
	var sent []map[string]any
	for _, line := range lines[1:] {
		var cmd map[string]any
		if err := json.Unmarshal([]byte(line), &cmd); err != nil {
			t.Fatal(err)
		}
		if cmd["type"] != "compact" {
			t.Fatalf("pi received %s, want compact", line)
		}
		sent = append(sent, cmd)
	}
	for i, cmd := range sent[:2] {
		if _, ok := cmd["customInstructions"]; ok {
			t.Fatalf("compact %d with a blank focus sent customInstructions: %v", i, cmd)
		}
	}
	got, _ := sent[2]["customInstructions"].(string)
	if want := compactFocus("保留失败的测试 " + strings.Repeat("压", MaxCompactFocus)); got != want || utf8.RuneCountInString(got) != MaxCompactFocus {
		t.Fatalf("customInstructions has %d runes, want the %d-rune cut", utf8.RuneCountInString(got), MaxCompactFocus)
	}
}
