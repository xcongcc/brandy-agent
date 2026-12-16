package agent

import (
	"encoding/json"
	"errors"
	"testing"

	"brandy-agent/internal/approvals"
	"brandy-agent/internal/sessions"
	"brandy-agent/internal/settings"
	"brandy-agent/internal/trust"
)

func approvalRequest(t *testing.T, id, tool, command string, options ...string) []byte {
	t.Helper()
	body, err := json.Marshal(map[string]any{"tool": tool, "command": command, "risks": []string{"outside_command"}, "floor": []string{}})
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

func TestSaveAlwaysTakesTheGrantFromTheRelayedRequest(t *testing.T) {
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
	s := &session{info: SessionInfo{Cwd: cwd}, grantWorkspace: trust.Key(cwd)}

	s.always.note(approvalRequest(t, "a", "bash", "ls /etc", "Allow once", "Allow for this session", allowAlways, "Deny"))
	s.always.note(approvalRequest(t, "b", "bash", "sudo ls", "Allow once", "Allow for this session", "Deny"))
	s.always.note([]byte(`{"type":"extension_ui_request","id":"c","method":"select","title":"Pick one","options":["Always allow"]}`))

	for _, id := range []string{"b", "c", "unknown"} {
		if err := m.saveAlways(s, id); !errors.Is(err, ErrNotAlwaysAllowable) {
			t.Errorf("%s: saveAlways error = %v, want ErrNotAlwaysAllowable", id, err)
		}
	}
	if err := m.saveAlways(s, "a"); err != nil {
		t.Fatal(err)
	}
	got, err := grants.Load()
	if err != nil || len(got) != 1 || got[0].Workspace != trust.Key(cwd) || got[0].Tool != "bash" || got[0].Command != "ls /etc" {
		t.Fatalf("grants = %+v, %v", got, err)
	}

	// A session started without saved grants cannot save one.
	plain := &session{info: SessionInfo{Cwd: cwd}}
	plain.always.note(approvalRequest(t, "d", "bash", "ls /tmp", allowAlways))
	if err := m.saveAlways(plain, "d"); !errors.Is(err, ErrNotAlwaysAllowable) {
		t.Fatalf("saveAlways without grants = %v", err)
	}

	// Trust withdrawn while the session runs: nothing new is saved, and the
	// request stays open for another answer.
	if _, err := trust.Decide(store, cwd, sessions.AgentDir(), settings.TrustUntrusted); err != nil {
		t.Fatal(err)
	}
	s.always.note(approvalRequest(t, "e", "bash", "ls /var", allowAlways))
	if err := m.saveAlways(s, "e"); err == nil {
		t.Fatal("saved a grant in a project that is no longer trusted")
	}
	if _, ok := s.always.find("e"); !ok {
		t.Fatal("a failed save closed the request")
	}
	if got, _ := grants.Load(); len(got) != 1 {
		t.Fatalf("grants = %+v", got)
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
