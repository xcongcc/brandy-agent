package agent

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"brandy-agent/internal/bridge"
	"brandy-agent/internal/pitest"
)

// userExtension is an extension of the user's that pi loads beside the
// bridge.
const userExtension = "/home/user/.brandy-agent/agent/extensions/mine.ts"

// stateReply answers get_state like pi does for a fresh session.
var stateReply = pitest.On("get_state", pitest.Reply(`{"sessionId":"s"}`))

// TestStartRequiresTheBridgeHandshake runs one fake pi per way the bridge
// can fail to start. Each Start must fail with a message that names the pi
// version, the bridge version, and the cause, leave no session behind, and
// never report the session ready.
func TestStartRequiresTheBridgeHandshake(t *testing.T) {
	for _, tc := range []struct {
		name    string
		prog    pitest.Program
		want    []string
		notWant []string
	}{
		{
			name: "no handshake",
			prog: pitest.Program{Handshake: "none", Rules: []pitest.Rule{stateReply}},
			want: []string{"brandy's bridge did not start in pi " + fakeVersion, "(bridge " + bridge.Version + ")", "no handshake before get_state", "Update pi"},
		},
		{
			name: "session_start threw",
			prog: pitest.Program{Handshake: "bridge-error", Rules: []pitest.Rule{stateReply}},
			want: []string{"did not start in pi " + fakeVersion, "(bridge " + bridge.Version + ")", pitest.BridgeErrorText + " (in session_start)"},
		},
		{
			name: "another extension failed before the bridge",
			prog: pitest.Program{
				Handshake: "bridge-error",
				Startup:   []pitest.Step{pitest.Emit(pitest.ExtensionError(userExtension, "session_start", "the user's extension broke"))},
				Rules:     []pitest.Rule{stateReply},
			},
			want:    []string{"did not start in pi " + fakeVersion, pitest.BridgeErrorText + " (in session_start)"},
			notWant: []string{"the user's extension broke"},
		},
		{
			name: "only another extension failed",
			prog: pitest.Program{
				Handshake: "none",
				Startup:   []pitest.Step{pitest.Emit(pitest.ExtensionError(userExtension, "session_start", "the user's extension broke"))},
				Rules:     []pitest.Rule{stateReply},
			},
			want:    []string{"did not start in pi " + fakeVersion, "no handshake before get_state"},
			notWant: []string{"the user's extension broke"},
		},
		{
			name: "a missing API",
			prog: pitest.Program{Handshake: "missing", Rules: []pitest.Rule{stateReply}},
			want: []string{"pi " + fakeVersion + " lacks APIs brandy's bridge needs: pi.setActiveTools (bridge " + bridge.Version + ")", "Install a pi version brandy supports (>=1.6.0, <2.0.0)"},
		},
		{
			name: "a malformed handshake",
			prog: pitest.Program{
				Handshake: "none",
				Startup:   []pitest.Step{pitest.Emit(`{"type":"extension_ui_request","id":"h","method":"setStatus","statusKey":"brandy-agent:bridge","statusText":"ready"}`)},
				Rules:     []pitest.Rule{stateReply},
			},
			want: []string{"did not start in pi " + fakeVersion, `malformed handshake "ready"`},
		},
		{
			name: "handshake after get_state",
			prog: pitest.Program{Handshake: "after-state", Rules: []pitest.Rule{stateReply}},
			want: []string{"did not start in pi " + fakeVersion, "no handshake before get_state"},
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			log := newEventLog()
			m := newTestManager(t, nil, fakePiProgram(t, tc.prog), log.emit)
			_, err := m.Start(t.Context(), StartRequest{Cwd: workDir(t, m)})
			if err == nil {
				t.Fatal("Start succeeded without a complete bridge")
			}
			for _, want := range tc.want {
				if !strings.Contains(err.Error(), want) {
					t.Errorf("error %q does not contain %q", err, want)
				}
			}
			for _, notWant := range tc.notWant {
				if strings.Contains(err.Error(), notWant) {
					t.Errorf("error %q blames another extension: %q", err, notWant)
				}
			}
			m.mu.Lock()
			left := len(m.sessions)
			m.mu.Unlock()
			if left != 0 {
				t.Fatalf("%d sessions left after a failed start", left)
			}
			log.settle(t, m)
			for _, ev := range log.snapshot() {
				if ev.Kind == "status" && ev.Status == "ready" {
					t.Fatalf("a failed start reported ready: %+v", log.snapshot())
				}
			}
		})
	}
}

// The bridge's handshake and event-count statuses are for Go only: neither
// reaches the page at startup or when a fork starts the bridge again.
func TestBridgeStatusFramesNeverReachThePage(t *testing.T) {
	counts := `{"type":"extension_ui_request","id":"c","method":"setStatus","statusKey":"brandy-agent:bridge-events","statusText":"{\"session_start\":2}"}`
	log := newEventLog()
	m := newTestManager(t, nil, fakePiProgram(t, pitest.Program{
		Startup: []pitest.Step{pitest.Emit(counts)},
		Rules: []pitest.Rule{
			stateReply,
			pitest.On("fork", pitest.Emit(pitest.HandshakeFrame(), counts), pitest.Reply(`{"cancelled":false}`)),
		},
	}), log.emit)
	got := make(chan map[string]int, 4)
	m.eventCounts = func(_ string, c map[string]int) { got <- c }
	info, err := m.Start(t.Context(), StartRequest{Cwd: workDir(t, m)})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := m.Fork(t.Context(), info.ID, "entry-1"); err != nil {
		t.Fatal(err)
	}
	log.settle(t, m)
	for _, ev := range log.snapshot() {
		if ev.Kind == "extension-ui" && (strings.Contains(string(ev.Raw), bridgeStatusKey+`"`) || strings.Contains(string(ev.Raw), bridgeEventsKey)) {
			t.Fatalf("a bridge status reached the page: %s", ev.Raw)
		}
	}
	if c := <-got; c["session_start"] != 2 {
		t.Fatalf("event counts = %v", c)
	}
}

// BRANDY_AGENT_TEST_EVENTS is always set for pi, so the user's environment
// cannot turn the counts on; only the test hook sets it to 1.
func TestStartSetsTheEventCountSwitch(t *testing.T) {
	t.Setenv("BRANDY_AGENT_TEST_EVENTS", "1")
	for _, tc := range []struct {
		name string
		hook bool
		want string
	}{
		{"the parent's value is overridden", false, ""},
		{"the test hook turns it on", true, "1"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			m := newTestManager(t, nil, fakePiProgram(t, envRecordingPi), func(Event) {})
			if tc.hook {
				m.eventCounts = func(string, map[string]int) {}
			}
			cwd := workDir(t, m)
			if _, err := m.Start(t.Context(), StartRequest{Cwd: cwd}); err != nil {
				t.Fatal(err)
			}
			env := recordedEnv(t, cwd)
			if value, ok := env["BRANDY_AGENT_TEST_EVENTS"]; !ok || value != tc.want {
				t.Fatalf("BRANDY_AGENT_TEST_EVENTS = %q (set %v), want %q", value, ok, tc.want)
			}
		})
	}
}

// A bridge that cannot be written refuses the start with the reason and how
// to recover, and the next start in the same manager works once the cause is
// gone.
func TestStartWritesTheBridgeEveryTime(t *testing.T) {
	log := newEventLog()
	m := newTestManager(t, nil, fakePiProgram(t, pitest.Program{Rules: []pitest.Rule{stateReply}}), log.emit)
	dataDir := t.TempDir()
	m.setDataDir(dataDir)
	blocker := filepath.Join(dataDir, "extensions")
	if err := os.WriteFile(blocker, []byte("not a directory"), 0o600); err != nil {
		t.Fatal(err)
	}
	cwd := workDir(t, m)
	_, err := m.Start(t.Context(), StartRequest{Cwd: cwd})
	if err == nil || !strings.Contains(err.Error(), "brandy's bridge is not available: ") ||
		!strings.Contains(err.Error(), "fix the permissions of "+blocker) {
		t.Fatalf("Start with an unwritable bridge = %v", err)
	}
	if err := os.Remove(blocker); err != nil {
		t.Fatal(err)
	}
	if _, err := m.Start(t.Context(), StartRequest{Cwd: cwd}); err != nil {
		t.Fatalf("Start after the cause was fixed: %v", err)
	}
	if _, err := os.Stat(filepath.Join(blocker, "brandy-agent-bridge-"+bridge.Version+".ts")); err != nil {
		t.Fatal(err)
	}
}

// The handshake ends at pi's first response: a frame or an error that comes
// later does not count, whatever the scheduling.
func TestHandshakeIgnoresWhatComesAfterTheFirstResponse(t *testing.T) {
	bridgePath := filepath.Join(t.TempDir(), "brandy-agent-bridge-"+bridge.Version+".ts")
	h := &handshake{bridgePath: bridgePath}
	h.seal()
	h.receive(`{"missing":[]}`)
	h.observe([]byte(pitest.ExtensionError(bridgePath, "session_start", "late")))
	err := h.check(fakeVersion)
	if err == nil || !strings.Contains(err.Error(), "no handshake before get_state") {
		t.Fatalf("check after a late handshake = %v", err)
	}
}

// Only the bridge's own extension_error explains a missing handshake; pi
// reports the path Start passed with -e.
func TestHandshakeKeepsOnlyTheBridgesErrors(t *testing.T) {
	bridgePath := filepath.Join(t.TempDir(), "extensions", "brandy-agent-bridge-"+bridge.Version+".ts")
	h := &handshake{bridgePath: bridgePath}
	h.observe([]byte(pitest.ExtensionError(userExtension, "session_start", "the user's extension broke")))
	h.observe([]byte(pitest.ExtensionError("", "session_start", "no path")))
	h.observe([]byte(pitest.ExtensionError(bridgePath, "session_start", "the bridge broke")))
	h.seal()
	err := h.check(fakeVersion)
	if err == nil || !strings.Contains(err.Error(), "the bridge broke (in session_start)") || strings.Contains(err.Error(), "user's") || strings.Contains(err.Error(), "no path") {
		t.Fatalf("check = %v", err)
	}
}
