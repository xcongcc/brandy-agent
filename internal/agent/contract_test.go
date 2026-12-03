package agent

import (
	"context"
	"encoding/json"
	"errors"
	"go/ast"
	"go/parser"
	"go/token"
	"path/filepath"
	"reflect"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"testing"
)

// rpcCommands lists every RPC command type Go sends to pi and the real pi
// test that sends it. scripts/test-real-pi.sh runs those tests in CI against
// the pinned floor and latest pi, so a command pi renamed or removed fails
// there with "Unknown command".
var rpcCommands = map[string]string{
	"get_state":                     "TestStartAndInspectRealPi",
	"get_commands":                  "TestStartAndInspectRealPi",
	"get_session_stats":             "TestStartAndInspectRealPi",
	"get_tree":                      "TestStartAndInspectRealPi",
	"get_entries":                   "TestStartAndInspectRealPi",
	"get_available_models":          "TestStartAndInspectRealPi",
	"get_available_thinking_levels": "TestStartAndInspectRealPi",
	"set_auto_compaction":           "TestStartAndInspectRealPi",
	"set_session_name":              "TestStartAndInspectRealPi",
	"set_thinking_level":            "TestStartAndInspectRealPi",
	"clear_queue":                   "TestStartAndInspectRealPi",
	"abort":                         "TestStartAndInspectRealPi",
	"abort_retry":                   "TestStartAndInspectRealPi",
	"export_html":                   "TestAutoTitleRealPi",
	"prompt":                        "TestAutoTitleRealPi",
	"set_model":                     "TestAutoTitleRealPi",
	"compact":                       "TestAutoTitleRealPi",
	"fork":                          "TestPermissionModeSurvivesRestartWithRealPi",
	"clone":                         "TestPermissionModeSurvivesRestartWithRealPi",
	"extension_ui_response":         "TestAutoApprovalRealPi",
}

// realPiTests is the -run pattern of scripts/test-real-pi.sh.
var realPiTests = regexp.MustCompile(`RealPi|RealCompanion`)

// refusals lists the only pi errors a real pi test accepts, by command:
// commands that pi refuses in the small sessions the tests build. Every
// other command must succeed.
var refusals = map[string]string{
	"compact": "Nothing to compact (session too small)",
}

// TestRPCCommandsAreContractTested fails when non-test code in this package
// builds a command the guard cannot read, or one that has no row in
// rpcCommands. It reads every map[string]any (or map[string]interface{})
// composite literal: each key must be a string literal, and a "type" value
// must be one too. Setting "type" by index (command["type"] = x) fails, since
// the guard cannot see the value.
func TestRPCCommandsAreContractTested(t *testing.T) {
	fset := token.NewFileSet()
	paths, err := filepath.Glob("*.go")
	if err != nil {
		t.Fatal(err)
	}
	sent := map[string]bool{}
	for _, path := range paths {
		if strings.HasSuffix(path, "_test.go") {
			continue
		}
		file, err := parser.ParseFile(fset, path, nil, parser.SkipObjectResolution)
		if err != nil {
			t.Fatal(err)
		}
		for _, problem := range commandTypes(file, sent) {
			t.Errorf("%s: %s", fset.Position(problem.pos), problem.what)
		}
	}
	if len(sent) == 0 {
		t.Fatal("found no RPC command literal; the guard no longer matches the code")
	}
	for command := range sent {
		if _, ok := rpcCommands[command]; !ok {
			t.Errorf("RPC command %q has no row in rpcCommands; add it with the real pi test that sends it", command)
		}
	}
	for command := range rpcCommands {
		if !sent[command] {
			t.Errorf("rpcCommands lists %q, which the code no longer sends; remove the row", command)
		}
	}
}

type commandProblem struct {
	pos  token.Pos
	what string
}

// commandTypes adds the command types that file sends to sent and reports
// each "type" value that is not a string literal.
func commandTypes(file *ast.File, sent map[string]bool) []commandProblem {
	var problems []commandProblem
	ast.Inspect(file, func(n ast.Node) bool {
		if assign, ok := n.(*ast.AssignStmt); ok {
			for _, lhs := range assign.Lhs {
				index, ok := lhs.(*ast.IndexExpr)
				if !ok {
					continue
				}
				if key, ok := index.Index.(*ast.BasicLit); ok && key.Kind == token.STRING {
					if name, _ := strconv.Unquote(key.Value); name == "type" {
						problems = append(problems, commandProblem{lhs.Pos(), `"type" is set by index; put it in the command literal so rpcCommands can check it`})
					}
				}
			}
			return true
		}
		lit, ok := n.(*ast.CompositeLit)
		if !ok || !isAnyMap(lit.Type) {
			return true
		}
		for _, elt := range lit.Elts {
			kv, ok := elt.(*ast.KeyValueExpr)
			if !ok {
				continue
			}
			key, ok := kv.Key.(*ast.BasicLit)
			if !ok || key.Kind != token.STRING {
				problems = append(problems, commandProblem{kv.Key.Pos(), "map key is not a string literal, so the guard cannot tell whether it sets the command type"})
				continue
			}
			if name, _ := strconv.Unquote(key.Value); name != "type" {
				continue
			}
			value, ok := kv.Value.(*ast.BasicLit)
			if !ok || value.Kind != token.STRING {
				problems = append(problems, commandProblem{kv.Value.Pos(), "RPC command type is not a string literal, so rpcCommands cannot check it"})
				continue
			}
			command, _ := strconv.Unquote(value.Value)
			sent[command] = true
		}
		return true
	})
	return problems
}

func isAnyMap(expr ast.Expr) bool {
	m, ok := expr.(*ast.MapType)
	if !ok {
		return false
	}
	if key, ok := m.Key.(*ast.Ident); !ok || key.Name != "string" {
		return false
	}
	switch value := m.Value.(type) {
	case *ast.Ident:
		return value.Name == "any"
	case *ast.InterfaceType:
		return value.Methods == nil || len(value.Methods.List) == 0
	}
	return false
}

// TestRPCCommandRowsNameContractTests fails when a row of rpcCommands names a
// function that does not exist or that scripts/test-real-pi.sh does not run.
func TestRPCCommandRowsNameContractTests(t *testing.T) {
	fset := token.NewFileSet()
	paths, err := filepath.Glob("*_test.go")
	if err != nil {
		t.Fatal(err)
	}
	funcs := map[string]bool{}
	for _, path := range paths {
		file, err := parser.ParseFile(fset, path, nil, parser.SkipObjectResolution)
		if err != nil {
			t.Fatal(err)
		}
		for _, decl := range file.Decls {
			if fn, ok := decl.(*ast.FuncDecl); ok && fn.Recv == nil {
				funcs[fn.Name.Name] = true
			}
		}
	}
	for command, test := range rpcCommands {
		if !funcs[test] {
			t.Errorf("rpcCommands[%q] names %s, which is not a test in this package", command, test)
		} else if !realPiTests.MatchString(test) {
			t.Errorf("rpcCommands[%q] names %s, which scripts/test-real-pi.sh does not run", command, test)
		}
	}
}

// contract records the RPC commands a real pi test sent. When the test ends
// without another failure, every rpcCommands row that names it must have
// been sent.
type contract struct {
	mu   sync.Mutex
	sent map[string]bool
}

func newContract(t *testing.T) *contract {
	c := &contract{sent: map[string]bool{}}
	t.Cleanup(func() {
		if t.Failed() {
			return
		}
		var missing []string
		for command, test := range rpcCommands {
			if test == t.Name() && !c.sent[command] {
				missing = append(missing, command)
			}
		}
		sort.Strings(missing)
		if len(missing) > 0 {
			t.Errorf("rpcCommands says %s sends %v, but it did not", t.Name(), missing)
		}
	})
	return c
}

// check records command and fails t (the test or one of its subtests) unless
// pi accepted the command or refused it with the exact error refusals lists.
func (c *contract) check(t *testing.T, command string, err error) {
	t.Helper()
	if _, ok := rpcCommands[command]; !ok {
		t.Fatalf("%s is not in rpcCommands", command)
	}
	c.mu.Lock()
	c.sent[command] = true
	c.mu.Unlock()
	if err == nil {
		return
	}
	var cmdErr *ErrCommand
	if !errors.As(err, &cmdErr) {
		t.Fatalf("%s: %v", command, err)
	}
	if cmdErr.Message == "Unknown command: "+command {
		t.Fatalf("pi does not know %s: %v", command, err)
	}
	if want, ok := refusals[command]; ok && cmdErr.Message == want {
		t.Logf("%s: pi refused it as expected: %v", command, err)
		return
	}
	t.Fatalf("%s failed: %v", command, err)
}

// checkStateKeys fails when pi's raw get_state data lacks a field that
// SessionState reads; a renamed field would otherwise decode as a zero value.
func checkStateKeys(t *testing.T, data json.RawMessage) {
	t.Helper()
	var raw map[string]json.RawMessage
	if err := json.Unmarshal(data, &raw); err != nil {
		t.Fatalf("get_state data is not an object: %v: %s", err, data)
	}
	fields := reflect.TypeFor[SessionState]()
	for i := range fields.NumField() {
		name, _, _ := strings.Cut(fields.Field(i).Tag.Get("json"), ",")
		if name == "" || name == "-" {
			continue
		}
		if _, ok := raw[name]; !ok {
			t.Errorf("get_state has no %q field: %s", name, data)
		}
	}
}

// bridgeEventLog records which pi events reached the bridge in a real pi
// test, from the counts the bridge reports with BRANDY_AGENT_TEST_EVENTS=1.
// internal/bridge's bridgeEvents table names, for each event, the test that
// calls eventFired for it.
type bridgeEventLog struct {
	mu      sync.Mutex
	seen    map[string]bool
	changed chan struct{}
}

func watchBridgeEvents(m *Manager) *bridgeEventLog {
	l := &bridgeEventLog{seen: map[string]bool{}, changed: make(chan struct{}, 1)}
	m.eventCounts = func(_ string, counts map[string]int) {
		l.mu.Lock()
		for name, n := range counts {
			if n > 0 {
				l.seen[name] = true
			}
		}
		l.mu.Unlock()
		select {
		case l.changed <- struct{}{}:
		default:
		}
	}
	return l
}

// eventFired waits until the bridge has received the pi event name.
func (l *bridgeEventLog) eventFired(ctx context.Context, t *testing.T, name string) {
	t.Helper()
	for {
		l.mu.Lock()
		seen := l.seen[name]
		l.mu.Unlock()
		if seen {
			return
		}
		select {
		case <-l.changed:
		case <-ctx.Done():
			t.Fatalf("the bridge never received pi's %s event", name)
		}
	}
}

// shutdownSaved records the counts the bridge saved to the session file
// during session_shutdown, and fails when it saved none.
func (l *bridgeEventLog) shutdownSaved(t *testing.T, sessionFile []byte) {
	t.Helper()
	saved := false
	for line := range strings.Lines(string(sessionFile)) {
		var entry struct {
			Type       string         `json:"type"`
			CustomType string         `json:"customType"`
			Data       map[string]int `json:"data"`
		}
		if json.Unmarshal([]byte(line), &entry) != nil || entry.Type != "custom" || entry.CustomType != bridgeEventsKey {
			continue
		}
		saved = true
		l.mu.Lock()
		for name, n := range entry.Data {
			if n > 0 {
				l.seen[name] = true
			}
		}
		l.mu.Unlock()
	}
	if !saved {
		t.Fatal("the bridge saved no event counts during session_shutdown")
	}
}
