package agent

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"brandy-agent/internal/companions"
	"brandy-agent/internal/ostest"
	"brandy-agent/internal/pitest"
	"brandy-agent/internal/sessions"
	"brandy-agent/internal/settings"
	"brandy-agent/internal/trust"
)

// companionFixture returns a companion store in a temporary agent directory
// with one saved user companion.
func companionFixture(t *testing.T, store *settings.Store) (*companions.Store, companions.Companion) {
	t.Helper()
	comps := companions.New(store, t.TempDir())
	companion, err := comps.Save(companions.SaveRequest{Name: "Reviewer", Prompt: "Look for regressions"})
	if err != nil {
		t.Fatal(err)
	}
	return comps, companion
}

func TestStartValidatesCompanionBeforeSpawning(t *testing.T) {
	ostest.SetHome(t, t.TempDir())
	t.Setenv("PI_CODING_AGENT_DIR", t.TempDir())
	t.Setenv("PI_CODING_AGENT_SESSION_DIR", t.TempDir())
	store, err := settings.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	comps, companion := companionFixture(t, store)
	m := newTestManager(t, store, nil, func(Event) {})
	t.Cleanup(m.shutdown)
	if _, err := m.Start(t.Context(), StartRequest{CompanionID: companion.ID, Path: "existing.jsonl"}); err == nil || !strings.Contains(err.Error(), "new session") {
		t.Fatalf("a companion must not be reassigned on resume, got %v", err)
	}
	if _, err := m.Start(t.Context(), StartRequest{CompanionID: "malformed"}); !errors.Is(err, companions.ErrNotFound) {
		t.Fatalf("a malformed companion must be rejected, got %v", err)
	}
	if _, err := m.Start(t.Context(), StartRequest{CompanionID: companion.ID}); !errors.Is(err, companions.ErrNotFound) {
		t.Fatalf("a companion requires the companion store, got %v", err)
	}

	// The fake pi records its environment, so a spawn leaves a file.
	m = newTestManager(t, store, fakePiProgram(t, envRecordingPi), func(Event) {})
	t.Cleanup(m.shutdown)
	SetCompanions(m, comps)
	spawned := func(cwd string) bool {
		_, err := os.Stat(filepath.Join(cwd, "env"))
		return err == nil
	}
	if err := comps.Delete(companion.ID, ""); err == nil {
		t.Fatal("delete without a Trash must fail")
	}
	comps.Trash = os.Remove
	if err := comps.Delete(companion.ID, ""); err != nil {
		t.Fatal(err)
	}
	cwd := t.TempDir()
	if _, err := m.Start(t.Context(), StartRequest{Cwd: cwd, CompanionID: companion.ID}); !errors.Is(err, companions.ErrNotFound) || spawned(cwd) {
		t.Fatalf("a deleted companion must be rejected before spawning, got %v", err)
	}

	// A project companion needs its own project and trust.
	project := t.TempDir()
	agents := filepath.Join(project, ".brandy-agent", "agents")
	if err := os.MkdirAll(agents, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(agents, "lint.md"), companions.Create("Lint", "", "Lint it"), 0o644); err != nil {
		t.Fatal(err)
	}
	if _, err := trust.Decide(store, project, sessions.AgentDir(), settings.TrustTrusted); err != nil {
		t.Fatal(err)
	}
	lint, err := comps.Adopt(project, companions.ScopeProject, "lint.md")
	if err != nil {
		t.Fatal(err)
	}
	other := t.TempDir()
	if _, err := m.Start(t.Context(), StartRequest{Cwd: other, CompanionID: lint.ID}); !errors.Is(err, companions.ErrNotFound) || spawned(other) {
		t.Fatalf("a project companion must be rejected in another project, got %v", err)
	}
	if _, err := trust.Decide(store, project, sessions.AgentDir(), settings.TrustUntrusted); err != nil {
		t.Fatal(err)
	}
	if _, err := m.Start(t.Context(), StartRequest{Cwd: project, CompanionID: lint.ID}); !errors.Is(err, companions.ErrNotFound) || spawned(project) {
		t.Fatalf("a project companion must be rejected in an untrusted project, got %v", err)
	}
}

func TestStartPassesCompanionFilesToTheBridge(t *testing.T) {
	ostest.SetHome(t, t.TempDir())
	t.Setenv("PI_CODING_AGENT_DIR", t.TempDir())
	t.Setenv("PI_CODING_AGENT_SESSION_DIR", t.TempDir())
	store, err := settings.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	comps := companions.New(store, t.TempDir())
	m := newTestManager(t, store, fakePiProgram(t, envRecordingPi), func(Event) {})
	t.Cleanup(m.shutdown)
	SetCompanions(m, comps)
	start := func(t *testing.T, cwd string) map[string]string {
		t.Helper()
		if _, err := m.Start(t.Context(), StartRequest{Cwd: cwd}); err != nil {
			t.Fatalf("Start: %v", err)
		}
		return recordedEnv(t, cwd)
	}
	plain := start(t, workDir(t, m))
	if _, ok := plain["BRANDY_AGENT_SETTINGS_PATH"]; ok {
		t.Fatal("the bridge must not read settings.json for companions")
	}
	if plain["BRANDY_AGENT_COMPANIONS_INDEX"] != comps.IndexPath() || plain["BRANDY_AGENT_PROJECT_AGENTS"] != "" || plain["BRANDY_AGENT_PROJECT_AGENT_HASHES"] != "{}" {
		t.Fatalf("env without a project directory = %v", plain)
	}

	project := workDir(t, m)
	agents := filepath.Join(project, ".brandy-agent", "agents")
	if err := os.MkdirAll(agents, 0o755); err != nil {
		t.Fatal(err)
	}
	data := companions.Create("Lint", "", "Lint it")
	if err := os.WriteFile(filepath.Join(agents, "lint.md"), data, 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(agents, "broken.md"), []byte("no frontmatter"), 0o644); err != nil {
		t.Fatal(err)
	}
	untrusted := start(t, project)
	if untrusted["BRANDY_AGENT_PROJECT_AGENTS"] != "" || untrusted["BRANDY_AGENT_PROJECT_AGENT_HASHES"] != "{}" {
		t.Fatalf("an untrusted project must not pass its agents: %v", untrusted)
	}
	if err := os.Remove(filepath.Join(project, "env")); err != nil {
		t.Fatal(err)
	}
	if _, err := trust.Decide(store, project, sessions.AgentDir(), settings.TrustTrusted); err != nil {
		t.Fatal(err)
	}
	// Many project files with long names must not grow the environment:
	// only the session's own companion file is hashed.
	for i := range 450 {
		name := fmt.Sprintf("%03d-%s.md", i, strings.Repeat("x", 230))
		if err := os.WriteFile(filepath.Join(agents, name), companions.Create(name, "", "p"), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := trust.Decide(store, project, sessions.AgentDir(), settings.TrustTrusted); err != nil {
		t.Fatal(err)
	}
	trusted := start(t, project)
	if trusted["BRANDY_AGENT_PROJECT_AGENTS"] != trust.ProjectAgentsDir(project) || trusted["BRANDY_AGENT_PROJECT_AGENT_HASHES"] != "{}" {
		t.Fatalf("an ordinary chat in a trusted project passes no hashes: %v", trusted)
	}
	if err := os.Remove(filepath.Join(project, "env")); err != nil {
		t.Fatal(err)
	}
	lint, err := comps.Adopt(project, companions.ScopeProject, "lint.md")
	if err != nil {
		t.Fatal(err)
	}
	// Resuming the companion's chat passes the hash of its file alone.
	sessionDir := t.TempDir()
	t.Setenv("PI_CODING_AGENT_SESSION_DIR", sessionDir)
	chat := filepath.Join(sessionDir, "chat.jsonl")
	jsonl := `{"type":"session","id":"s1","cwd":` + ostest.JSONPath(project) + `}` + "\n" +
		`{"type":"custom","customType":"brandy-agent:companion","data":{"id":"` + lint.ID + `"}}` + "\n"
	if err := os.WriteFile(chat, []byte(jsonl), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := m.Start(t.Context(), StartRequest{Path: chat}); err != nil {
		t.Fatalf("Start: %v", err)
	}
	resumed := recordedEnv(t, project)
	sum := sha256.Sum256(data)
	wantHashes := `{"lint.md":"` + hex.EncodeToString(sum[:]) + `"}`
	if resumed["BRANDY_AGENT_PROJECT_AGENT_HASHES"] != wantHashes {
		t.Fatalf("hashes = %s, want %s", resumed["BRANDY_AGENT_PROJECT_AGENT_HASHES"], wantHashes)
	}
}

func TestStartRefusesAChatWhoseCompanionIsNotMigrated(t *testing.T) {
	ostest.SetHome(t, t.TempDir())
	t.Setenv("PI_CODING_AGENT_DIR", t.TempDir())
	dataDir := t.TempDir()
	const legacyID = "176bf29c-1ddf-4ed2-afc9-2ff46b2d6535"
	file := `{"version":7,"companions":[{"id":"` + legacyID + `","name":"Old","prompt":"Old prompt"}]}`
	if err := os.WriteFile(filepath.Join(dataDir, "settings.json"), []byte(file), 0o600); err != nil {
		t.Fatal(err)
	}
	store, err := settings.Open(dataDir)
	if err != nil {
		t.Fatal(err)
	}
	agentDir := t.TempDir()
	comps := companions.New(store, agentDir)
	// The index is a directory, so the migration cannot read it.
	if err := os.Mkdir(comps.IndexPath(), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := comps.Migrate(); err == nil {
		t.Fatal("expected the migration to fail")
	}
	m := newTestManager(t, store, fakePiProgram(t, envRecordingPi), func(Event) {})
	t.Cleanup(m.shutdown)
	SetCompanions(m, comps)
	cwd := workDir(t, m)
	withCompanion := func(id string) string {
		dir := t.TempDir()
		t.Setenv("PI_CODING_AGENT_SESSION_DIR", dir)
		path := filepath.Join(dir, "chat.jsonl")
		data := `{"type":"session","id":"s1","cwd":` + ostest.JSONPath(cwd) + `}` + "\n" +
			`{"type":"custom","customType":"brandy-agent:companion","data":{"id":"` + id + `"}}` + "\n"
		if err := os.WriteFile(path, []byte(data), 0o600); err != nil {
			t.Fatal(err)
		}
		return path
	}
	if _, err := m.Start(t.Context(), StartRequest{Path: withCompanion(legacyID)}); !errors.Is(err, ErrCompanionNotMigrated) {
		t.Fatalf("resuming a chat with an unmigrated companion = %v", err)
	}
	if _, err := m.Start(t.Context(), StartRequest{Path: withCompanion("0b6d0a4c-34f5-4d3f-9f39-3f1b8f3f6a10")}); err != nil {
		t.Fatalf("other chats are unaffected: %v", err)
	}
	if err := os.Remove(comps.IndexPath()); err != nil {
		t.Fatal(err)
	}
	if err := comps.Migrate(); err != nil {
		t.Fatal(err)
	}
	if _, err := m.Start(t.Context(), StartRequest{Path: withCompanion(legacyID)}); err != nil {
		t.Fatalf("after a retry the chat resumes: %v", err)
	}
	// Once the migration is done, a resume outside a project with companion
	// files does not read the session summary.
	reads := 0
	readSummary = func(path string) (sessions.Summary, error) {
		reads++
		return sessions.ReadSummary(path)
	}
	t.Cleanup(func() { readSummary = sessions.ReadSummary })
	if _, err := m.Start(t.Context(), StartRequest{Path: withCompanion(legacyID)}); err != nil {
		t.Fatal(err)
	}
	if reads != 0 {
		t.Fatalf("a finished migration read the summary %d times", reads)
	}
}

func TestStartPublishesOnlyVerifiedCompanionStartupEvents(t *testing.T) {
	store, err := settings.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	comps, companion := companionFixture(t, store)
	// The bridge's startup events, its companion acknowledgement (unless
	// the case drops it), and a get_state answer naming the session pi was
	// told to open (unless the case names another one).
	startupPi := func(companionID, failMode string) pitest.Program {
		startup := []pitest.Step{pitest.Emit(
			`{"type":"extension_ui_request","id":"startup-notice","method":"notify","message":"Booting"}`,
			`{"type":"model_select"}`,
		)}
		if companionID != "" && failMode != "no-ack" {
			startup = append(startup, pitest.Emit(`{"type":"extension_ui_request","method":"setStatus","statusKey":"brandy-agent:companion","statusText":"`+companionID+`"}`))
		}
		if failMode == "overflow" {
			for range 256 {
				startup = append(startup, pitest.Emit(`{"type":"model_select"}`))
			}
		}
		sessionID := "$BRANDY_AGENT_SESSION_ID"
		if companionID != "" {
			sessionID = "$BRANDY_AGENT_COMPANION_SESSION_ID"
		}
		if failMode == "wrong-state" {
			sessionID = "another-session"
		}
		return pitest.Program{
			Startup: startup,
			Rules:   []pitest.Rule{pitest.On("get_state", pitest.Reply(`{"sessionId":"`+sessionID+`"}`)), pitest.On("get_tree", pitest.ExitWith(0))},
			OnEOF:   []pitest.Step{pitest.Marker("process-exited")},
		}
	}
	for _, tc := range []struct {
		name, companionID, failMode string
		wantPassive                 []string
	}{
		{"missing acknowledgement", companion.ID, "no-ack", nil},
		{"acknowledgement for wrong state", companion.ID, "wrong-state", nil},
		{"publication overflow", companion.ID, "overflow", nil},
		{"acknowledged", companion.ID, "", []string{"starting", "notice", "companion", "ready"}},
		{"ordinary", "", "", []string{"notice", "ready"}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			cwd := t.TempDir()
			exe := fakePiProgram(t, startupPi(tc.companionID, tc.failMode))
			events := make(chan Event, 32)
			m := newTestManager(t, store, exe, func(ev Event) { events <- ev })
			t.Cleanup(m.shutdown)
			SetCompanions(m, comps)
			req := StartRequest{ID: "startup-test", Cwd: cwd, CompanionID: tc.companionID}
			info, err := m.Start(t.Context(), req)
			if tc.failMode != "" {
				wantError := "could not initialize"
				if tc.failMode == "overflow" {
					wantError = "too many startup events"
				}
				if err == nil || !strings.Contains(err.Error(), wantError) {
					t.Fatalf("expected acknowledgement failure, got %v", err)
				}
				if _, err := os.Stat(filepath.Join(cwd, "process-exited")); err != nil {
					t.Fatalf("failed startup returned without stopping the process: %v", err)
				}
				if m.info(req.ID).ID != "" {
					t.Fatal("failed startup left a registered session")
				}
				m.shutdown()
				if got := RuntimeDiagnostics(m); len(got) != 0 {
					t.Fatalf("startup failure diagnostics = %v", got)
				}
				if len(events) != 0 {
					t.Fatalf("failed startup emitted %d events", len(events))
				}
				return
			}
			if err != nil || info.ID != req.ID {
				t.Fatalf("expected a ready session: %+v (%v)", info, err)
			}
			var passive []string
			var sawRecord, sawReady bool
			deadline := time.After(5 * time.Second)
			for !sawRecord || !sawReady {
				var ev Event
				select {
				case ev = <-events:
				case <-deadline:
					t.Fatal("expected both a ready session and a coalesced startup record")
				}
				if ev.Kind == "event" && string(ev.Raw) == `{"type":"model_select"}` {
					sawRecord = true
				}
				if ev.Kind == "status" && ev.Status == "ready" {
					sawReady = true
				}
				if ev.Kind == "status" && (ev.Status != "starting" || tc.companionID != "") {
					passive = append(passive, ev.Status)
				} else if ev.Kind == "extension-ui" {
					label := "notice"
					if isCompanionStatus(ev.Raw, tc.companionID) {
						label = "companion"
					}
					passive = append(passive, label)
				}
			}
			if !slices.Equal(passive, tc.wantPassive) {
				t.Fatalf("startup passive events = %v, want %v", passive, tc.wantPassive)
			}
			p := sessionProcess(t, m, req.ID)
			exit := watchExit(t, p)
			if _, err := m.GetTree(t.Context(), req.ID); err == nil {
				t.Fatal("expected exit while awaiting tree")
			}
			waitProcessGone(t, p, exit)
			if got := RuntimeDiagnostics(m); !slices.Equal(got, []RuntimeDiagnostic{DiagnosticUnexpectedExit}) {
				t.Fatalf("ready exit diagnostics = %v", got)
			}
		})
	}
}
