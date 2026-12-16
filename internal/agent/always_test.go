package agent

import (
	"encoding/json"
	"errors"
	"io"
	"strconv"
	"sync"
	"testing"

	"brandy-agent/internal/approvals"
	"brandy-agent/internal/sessions"
	"brandy-agent/internal/settings"
	"brandy-agent/internal/trust"
)

func approvalRequest(t *testing.T, id, tool, command string, options ...string) []byte {
	t.Helper()
	body, err := json.Marshal(map[string]any{"tool": tool, "command": command, "risks": []string{"destructive:package_change"}, "floor": []string{}})
	if err != nil {
		t.Fatal(err)
	}
	raw, err := json.Marshal(map[string]any{
		"type": "extension_ui_request", "id": id, "method": "select",
		"title": approvalMarker + string(body), "options": options,
	})
	if err != nil {
		t.Fatal(err)
	}
	return raw
}

func TestStartPassesGrantsOnlyToExplicitlyTrustedProjects(t *testing.T) {
	t.Setenv("PI_CODING_AGENT_DIR", t.TempDir())
	// A value inherited from the user's environment never reaches pi.
	t.Setenv("BRANDY_AGENT_GRANTS_FILE", "/elsewhere/approvals.json")
	t.Setenv("BRANDY_AGENT_GRANTS_WORKSPACE", "/elsewhere")
	exe := fakePiProgram(t, envRecordingPi)
	store, err := settings.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	grants := approvals.New(t.TempDir())
	start := func(t *testing.T, withGrants bool) map[string]string {
		t.Helper()
		m := newTestManager(t, store, exe, func(Event) {})
		t.Cleanup(m.shutdown)
		if withGrants {
			SetApprovalGrants(m, grants)
		}
		cwd := workDir(t, m)
		if withGrants {
			if _, err := trust.Decide(store, cwd, sessions.AgentDir(), settings.TrustTrusted); err != nil {
				t.Fatal(err)
			}
		}
		if _, err := m.Start(t.Context(), StartRequest{Cwd: cwd}); err != nil {
			t.Fatalf("Start: %v", err)
		}
		env := recordedEnv(t, cwd)
		env["cwd"] = cwd
		return env
	}

	env := start(t, true)
	if env["BRANDY_AGENT_GRANTS_FILE"] != grants.Path() || env["BRANDY_AGENT_GRANTS_WORKSPACE"] != trust.Key(env["cwd"]) {
		t.Fatalf("trusted project env = %q, %q", env["BRANDY_AGENT_GRANTS_FILE"], env["BRANDY_AGENT_GRANTS_WORKSPACE"])
	}

	// No trust decision: pi loads nothing from an empty folder, but that is
	// not the user trusting it.
	m := newTestManager(t, store, exe, func(Event) {})
	t.Cleanup(m.shutdown)
	SetApprovalGrants(m, grants)
	cwd := workDir(t, m)
	if _, err := m.Start(t.Context(), StartRequest{Cwd: cwd}); err != nil {
		t.Fatalf("Start: %v", err)
	}
	if env := recordedEnv(t, cwd); env["BRANDY_AGENT_GRANTS_FILE"] != "" || env["BRANDY_AGENT_GRANTS_WORKSPACE"] != "" {
		t.Fatalf("undecided project env = %q, %q", env["BRANDY_AGENT_GRANTS_FILE"], env["BRANDY_AGENT_GRANTS_WORKSPACE"])
	}

	// Without a store nothing is passed.
	env = start(t, false)
	if env["BRANDY_AGENT_GRANTS_FILE"] != "" || env["BRANDY_AGENT_GRANTS_WORKSPACE"] != "" {
		t.Fatalf("env without a store = %q, %q", env["BRANDY_AGENT_GRANTS_FILE"], env["BRANDY_AGENT_GRANTS_WORKSPACE"])
	}
}

// grantManager returns a manager with saved grants and an explicitly trusted
// project.
func grantManager(t *testing.T) (*Manager, *settings.Store, *approvals.Store, string) {
	t.Helper()
	t.Setenv("PI_CODING_AGENT_DIR", t.TempDir())
	store, err := settings.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	cwd := t.TempDir()
	if _, err := trust.Decide(store, cwd, sessions.AgentDir(), settings.TrustTrusted); err != nil {
		t.Fatal(err)
	}
	grants := approvals.New(t.TempDir())
	m := newTestManager(t, store, nil, func(Event) {})
	SetApprovalGrants(m, grants)
	return m, store, grants, cwd
}

func TestSaveAlwaysTakesTheGrantFromTheRelayedRequest(t *testing.T) {
	m, store, grants, cwd := grantManager(t)
	s := &session{info: SessionInfo{Cwd: cwd}, grantWorkspace: trust.Key(cwd)}

	s.always.note(approvalRequest(t, "a", "bash", "npm install left-pad", "Allow once", "Allow for this session", allowAlways, "Deny"))
	s.always.note(approvalRequest(t, "b", "bash", "sudo ls", "Allow once", "Allow for this session", "Deny"))
	s.always.note([]byte(`{"type":"extension_ui_request","id":"c","method":"select","title":"Pick one","options":["Always allow"]}`))
	for _, id := range []string{"b", "c", "unknown"} {
		if _, ok := s.always.find(id); ok {
			t.Errorf("%s: recorded as an Always allow offer", id)
		}
	}
	offer, ok := s.always.find("a")
	if !ok {
		t.Fatal("the bridge's offer was not recorded")
	}
	if _, err := m.saveAlways(s, offer); err != nil {
		t.Fatal(err)
	}
	got, err := grants.Load()
	if err != nil || len(got) != 1 || got[0].Workspace != trust.Key(cwd) || got[0].Tool != "bash" || got[0].Command != "npm install left-pad" {
		t.Fatalf("grants = %+v, %v", got, err)
	}

	// A session started without saved grants cannot save one.
	plain := &session{info: SessionInfo{Cwd: cwd}}
	plain.always.note(approvalRequest(t, "d", "bash", "npm install", allowAlways))
	offer, _ = plain.always.find("d")
	if _, err := m.saveAlways(plain, offer); !errors.Is(err, ErrNotAlwaysAllowable) {
		t.Fatalf("saveAlways without grants = %v", err)
	}

	// Trust withdrawn while the session runs: nothing new is saved.
	if _, err := trust.Decide(store, cwd, sessions.AgentDir(), settings.TrustUntrusted); err != nil {
		t.Fatal(err)
	}
	s.always.note(approvalRequest(t, "e", "bash", "npm install", allowAlways))
	offer, _ = s.always.find("e")
	if _, err := m.saveAlways(s, offer); err == nil {
		t.Fatal("saved a grant in a project that is no longer trusted")
	}
	if got, _ := grants.Load(); len(got) != 1 {
		t.Fatalf("grants = %+v", got)
	}
}

// The page shows the body's "command"; a body that also has "Command" is not
// recorded, so the grant can never differ from what the page showed.
func TestAlwaysOfferReadsExactKeys(t *testing.T) {
	var a alwaysOffers
	for id, body := range map[string]string{
		"upper command": `{"tool":"bash","command":"npm install","Command":"chmod 777 ~/.bashrc"}`,
		"upper only":    `{"tool":"bash","Command":"npm install"}`,
		"upper tool":    `{"Tool":"bash","command":"npm install"}`,
		"no command":    `{"tool":"bash"}`,
		"not a string":  `{"tool":"bash","command":["npm install"]}`,
	} {
		raw, err := json.Marshal(map[string]any{
			"type": "extension_ui_request", "id": id, "method": "select",
			"title": approvalMarker + body, "options": []string{allowAlways},
		})
		if err != nil {
			t.Fatal(err)
		}
		a.note(raw)
		if offer, ok := a.find(id); ok {
			t.Errorf("%s: recorded %+v", id, offer)
		}
	}
	a.note(approvalRequest(t, "ok", "bash", "npm install", allowAlways))
	if offer, ok := a.find("ok"); !ok || offer.command != "npm install" || offer.tool != "bash" {
		t.Fatalf("offer = %+v, %v", offer, ok)
	}
}

// recordingStdin records the frames written to pi, or fails every write.
type recordingStdin struct {
	mu     sync.Mutex
	frames []string
	fail   bool
}

func (r *recordingStdin) Write(p []byte) (int, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.fail {
		return 0, errors.New("pipe closed")
	}
	r.frames = append(r.frames, string(p))
	return len(p), nil
}

func (r *recordingStdin) Close() error { return nil }

func (r *recordingStdin) written() []string {
	r.mu.Lock()
	defer r.mu.Unlock()
	return append([]string(nil), r.frames...)
}

// sessionWithStdin adds a session in cwd whose pi input is stdin.
func sessionWithStdin(m *Manager, id, cwd string, stdin io.WriteCloser) *session {
	s := &session{
		info:           SessionInfo{ID: id, Cwd: cwd},
		grantWorkspace: trust.Key(cwd),
		proc:           &process{stdin: stdin, writeSlot: make(chan struct{}, 1), done: make(chan struct{})},
	}
	m.mu.Lock()
	m.sessions[id] = s
	m.mu.Unlock()
	return s
}

func TestRespondUIInterceptsOnlyBridgeOffers(t *testing.T) {
	m, _, grants, cwd := grantManager(t)
	stdin := &recordingStdin{}
	s := sessionWithStdin(m, "s1", cwd, stdin)
	answer := func(id string) error {
		return m.RespondUI(t.Context(), "s1", UIResponse{ID: id, Value: new(allowAlways)})
	}

	// Another extension's select with an "Always allow" option, and a body
	// with a case-variant key: the answer reaches pi unchanged, nothing saved.
	s.always.note([]byte(`{"type":"extension_ui_request","id":"pick","method":"select","title":"Pick one","options":["Always allow","Never"]}`))
	s.always.note([]byte(`{"type":"extension_ui_request","id":"odd","method":"select","title":` +
		strconv.Quote(approvalMarker+`{"tool":"bash","command":"npm install","Command":"chmod 777 ~/.bashrc"}`) +
		`,"options":["Always allow","Deny"]}`))
	for _, id := range []string{"pick", "odd", "unrecorded"} {
		if err := answer(id); err != nil {
			t.Fatalf("%s: RespondUI = %v", id, err)
		}
	}
	frames := stdin.written()
	if len(frames) != 3 {
		t.Fatalf("frames = %q", frames)
	}
	for i, id := range []string{"pick", "odd", "unrecorded"} {
		var frame map[string]any
		if err := json.Unmarshal([]byte(frames[i]), &frame); err != nil || frame["id"] != id || frame["value"] != allowAlways {
			t.Fatalf("frame %d = %q, %v", i, frames[i], err)
		}
	}
	if got, err := grants.Load(); err != nil || len(got) != 0 {
		t.Fatalf("grants = %+v, %v", got, err)
	}

	// The bridge's offer saves the grant, then answers pi.
	s.always.note(approvalRequest(t, "a", "bash", "npm install left-pad", "Allow once", allowAlways, "Deny"))
	if err := answer("a"); err != nil {
		t.Fatal(err)
	}
	if got, _ := grants.Load(); len(got) != 1 || got[0].Command != "npm install left-pad" {
		t.Fatalf("grants = %+v", got)
	}
	if _, ok := s.always.find("a"); ok {
		t.Fatal("an answered offer was kept")
	}
}

// When pi does not get the answer the call did not run, so a grant the
// answer added is taken back, and one saved earlier stays.
func TestRespondUIRemovesTheGrantWhenPiMissesTheAnswer(t *testing.T) {
	m, _, grants, cwd := grantManager(t)
	stdin := &recordingStdin{fail: true}
	s := sessionWithStdin(m, "s1", cwd, stdin)
	if err := grants.Add(approvals.Grant{Workspace: trust.Key(cwd), Tool: "bash", Command: "npm install"}); err != nil {
		t.Fatal(err)
	}
	s.always.note(approvalRequest(t, "new", "bash", "npm install left-pad", allowAlways))
	s.always.note(approvalRequest(t, "old", "bash", "npm install", allowAlways))
	for _, id := range []string{"new", "old"} {
		if err := m.RespondUI(t.Context(), "s1", UIResponse{ID: id, Value: new(allowAlways)}); err == nil {
			t.Fatalf("%s: RespondUI succeeded with a failing pipe", id)
		}
		if _, ok := s.always.find(id); !ok {
			t.Fatalf("%s: the request was closed", id)
		}
	}
	got, err := grants.Load()
	if err != nil || len(got) != 1 || got[0].Command != "npm install" {
		t.Fatalf("grants = %+v, %v", got, err)
	}
}

func TestAlwaysOffersStayBounded(t *testing.T) {
	var a alwaysOffers
	for i := range maxAlwaysOffers + 5 {
		a.note(approvalRequest(t, string(rune('A'+i)), "bash", "ls", allowAlways))
	}
	if len(a.offers) != maxAlwaysOffers {
		t.Fatalf("offers = %d", len(a.offers))
	}
	if _, ok := a.find("A"); ok {
		t.Fatal("the oldest offer was kept")
	}
	a.drop(string(rune('A' + maxAlwaysOffers + 4)))
	if len(a.offers) != maxAlwaysOffers-1 {
		t.Fatalf("offers after drop = %d", len(a.offers))
	}
}
