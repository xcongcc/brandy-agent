package agent

import (
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"

	"brandy-agent/internal/bridge"
	"brandy-agent/internal/ostest"
	"brandy-agent/internal/pitest"
	"brandy-agent/internal/settings"
	"brandy-agent/internal/trust"
)

// The renderer can call every exported method of a bound type. This is the
// complete "Agent" binding; anything else must stay unexported.
var boundAgentMethods = []string{
	"Abort", "AbortRetry", "ClearQueue", "Clone", "Close", "Compact", "Fork", "GetCommands", "GetEntries", "GetModels", "GetStats",
	"DeleteMessages", "GetThinkingLevels", "GetTree", "NavigateTree", "Prompt", "RefreshModels", "RespondUI", "RestoreMessages",
	"SetAutoCompaction", "SetModel", "SetName", "SetThinking", "SlimContext",
	"Start",
	// Review mode (ADR-044): the page names the session and what to review;
	// Go takes the project from the session and reads the diff itself.
	"StartReview", "CancelReview",
}

func TestBoundAgentSurfaceIsAllowlisted(t *testing.T) {
	typ := reflect.TypeFor[*Manager]()
	var got []string
	for i := range typ.NumMethod() {
		got = append(got, typ.Method(i).Name)
	}
	slices.Sort(got)
	want := slices.Sorted(slices.Values(boundAgentMethods))
	if !slices.Equal(got, want) {
		t.Fatalf("bound Agent methods = %v, want %v", got, want)
	}
	if _, ok := reflect.TypeFor[StartRequest]().FieldByName("Trusted"); ok {
		t.Fatal("StartRequest must not let the caller choose trust")
	}
	if _, ok := reflect.TypeFor[StartRequest]().FieldByName("BridgePath"); ok {
		t.Fatal("StartRequest must not let the caller choose the extension")
	}
	review := reflect.TypeFor[ReviewRequest]()
	for i := range review.NumField() {
		if name := review.Field(i).Name; name != "SessionID" && name != "Target" && name != "Base" {
			t.Fatalf("ReviewRequest must not let the caller supply %s", name)
		}
	}
}

// argsRecordingPi records its arguments in argsFile and answers get_state.
// It never loads project resources.
func argsRecordingPi(argsFile string) pitest.Program {
	return pitest.Program{
		Startup: []pitest.Step{{Args: argsFile}},
		Rules:   []pitest.Rule{pitest.On("get_state", pitest.Reply(`{"sessionId":"$BRANDY_AGENT_SESSION_ID"}`))},
	}
}

func TestStartDerivesApproveFromStoredTrust(t *testing.T) {
	ostest.SetHome(t, t.TempDir())
	agentDir := t.TempDir()
	t.Setenv("PI_CODING_AGENT_DIR", agentDir)
	t.Setenv("PI_CODING_AGENT_SESSION_DIR", t.TempDir())
	withExtension := func(t *testing.T) string {
		dir := t.TempDir()
		path := filepath.Join(dir, ".pi", "extensions", "tool.ts")
		if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte("throw new Error('must not run')"), 0o600); err != nil {
			t.Fatal(err)
		}
		return dir
	}
	link := func(t *testing.T, dir string) string {
		path := filepath.Join(t.TempDir(), "link")
		if err := os.Symlink(dir, path); err != nil {
			t.Skipf("symlinks unavailable: %v", err)
		}
		return path
	}
	for _, tc := range []struct {
		name    string
		setup   func(t *testing.T, store *settings.Store) string
		approve bool
	}{
		{"no resources", func(t *testing.T, _ *settings.Store) string { return t.TempDir() }, true},
		{"undecided", func(t *testing.T, _ *settings.Store) string { return withExtension(t) }, false},
		{"trusted", func(t *testing.T, store *settings.Store) string {
			dir := withExtension(t)
			decide(t, store, dir, settings.TrustTrusted)
			return dir
		}, true},
		{"untrusted", func(t *testing.T, store *settings.Store) string {
			dir := withExtension(t)
			decide(t, store, dir, settings.TrustUntrusted)
			return dir
		}, false},
		{"trusted then changed", func(t *testing.T, store *settings.Store) string {
			dir := withExtension(t)
			decide(t, store, dir, settings.TrustTrusted)
			if err := os.WriteFile(filepath.Join(dir, ".pi", "extensions", "new.ts"), []byte("x"), 0o600); err != nil {
				t.Fatal(err)
			}
			return dir
		}, false},
		{"trusted through a symlinked cwd", func(t *testing.T, store *settings.Store) string {
			dir := withExtension(t)
			decide(t, store, dir, settings.TrustTrusted)
			return link(t, dir)
		}, true},
		{"trusted by symlink, started by real path", func(t *testing.T, store *settings.Store) string {
			dir := withExtension(t)
			decide(t, store, link(t, dir), settings.TrustTrusted)
			return dir
		}, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			store, err := settings.Open(t.TempDir())
			if err != nil {
				t.Fatal(err)
			}
			cwd := tc.setup(t, store)
			argsFile := filepath.Join(t.TempDir(), "args")
			m := newTestManager(t, store, fakePiProgram(t, argsRecordingPi(argsFile)), func(Event) {})
			t.Cleanup(m.shutdown)
			if _, err := m.Start(t.Context(), StartRequest{Cwd: cwd}); err != nil {
				t.Fatal(err)
			}
			data, err := os.ReadFile(argsFile)
			if err != nil {
				t.Fatal(err)
			}
			args := strings.Split(strings.TrimSpace(string(data)), "\n")
			if got := slices.Contains(args, "--approve"); got != tc.approve {
				t.Fatalf("--approve = %v, want %v (args %q)", got, tc.approve, args)
			}
			if i := slices.Index(args, "-e"); i < 0 || i+1 >= len(args) || filepath.Base(args[i+1]) != "brandy-agent-bridge-"+bridge.Version+".ts" ||
				slices.Index(args[i+1:], "-e") >= 0 {
				t.Fatalf("only the bundled bridge may load with -e: %q", args)
			}
		})
	}
}

func decide(t *testing.T, store *settings.Store, dir string, d settings.TrustDecision) {
	t.Helper()
	if _, err := trust.Decide(store, dir, os.Getenv("PI_CODING_AGENT_DIR"), d); err != nil {
		t.Fatal(err)
	}
}
