package bridge

import (
	"go/ast"
	"go/parser"
	"go/token"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"testing"
)

// bridgeEvents maps every pi event the bridge subscribes to with pi.on to
// the real pi test in internal/agent that proves pi delivers it: that test
// calls eventFired with the event's name, which waits for the bridge's
// test-only count (BRANDY_AGENT_TEST_EVENTS). pi accepts an unknown event
// name without an error, so an event pi renamed would stop the matching
// bridge feature (approvals on tool_call, for example) without any sign.
// scripts/test-real-pi.sh runs those tests against the pinned floor and
// latest pi.
var bridgeEvents = map[string]string{
	"session_start":          "TestAutoTitleRealPi",
	"session_tree":           "TestPermissionModeSurvivesRestartWithRealPi",
	"session_info_changed":   "TestPermissionModeSurvivesRestartWithRealPi",
	"session_shutdown":       "TestPermissionModeSurvivesRestartWithRealPi",
	"before_agent_start":     "TestAutoTitleRealPi",
	"context_with_system":    "TestAutoTitleRealPi",
	"tool_call":              "TestAutoApprovalRealPi",
	"agent_end":              "TestAutoTitleRealPi",
	"agent_settled":          "TestAutoTitleRealPi",
	"context":                "TestDeleteMessagesRealPi",
	"session_before_compact": "TestDeleteMessagesRealPi",
	"session_before_tree":    "TestDeleteMessagesRealPi",
	"turn_end":               "TestDeleteMessagesRealPi",
	"agent_before_settle":    "TestDeleteMessagesRealPi",
	"session_compact":        "TestSlimContextRealPi",
}

var piOn = regexp.MustCompile(`\bpi\s*\.\s*on\s*\(\s*`)
var eventName = regexp.MustCompile(`^"([a-z_]+)"`)

// bridgeSubscriptions returns the event names src passes to pi.on, and a
// description of each call whose first argument is not a string literal.
func bridgeSubscriptions(src string) (names []string, problems []string) {
	for _, loc := range piOn.FindAllStringIndex(src, -1) {
		line := strings.Count(src[:loc[0]], "\n") + 1
		m := eventName.FindStringSubmatch(src[loc[1]:])
		if m == nil {
			problems = append(problems, "bridge.ts:"+strconv.Itoa(line)+": pi.on is called with a first argument that is not a string literal")
			continue
		}
		names = append(names, m[1])
	}
	return names, problems
}

// TestBridgeEventsMatchSource fails when bridge.ts subscribes to an event
// that bridgeEvents does not list, when a row is no longer subscribed, or
// when pi.on gets an event name that is not a literal.
func TestBridgeEventsMatchSource(t *testing.T) {
	src, err := os.ReadFile("bridge.ts")
	if err != nil {
		t.Fatal(err)
	}
	names, problems := bridgeSubscriptions(string(src))
	for _, problem := range problems {
		t.Error(problem)
	}
	if len(names) == 0 {
		t.Fatal("found no pi.on call in bridge.ts; the guard no longer matches the source")
	}
	used := map[string]bool{}
	for _, name := range names {
		used[name] = true
		if _, ok := bridgeEvents[name]; !ok {
			t.Errorf("bridge.ts subscribes to %q, which bridgeEvents does not list", name)
		}
	}
	for name := range bridgeEvents {
		if !used[name] {
			t.Errorf("bridgeEvents lists %q, which bridge.ts no longer subscribes to", name)
		}
	}
}

// TestBridgeEventRowsAreProved fails when the test a bridgeEvents row names
// does not exist in internal/agent, is not one scripts/test-real-pi.sh runs,
// or never calls eventFired with the row's event as a string literal.
func TestBridgeEventRowsAreProved(t *testing.T) {
	paths, err := filepath.Glob(filepath.Join("..", "agent", "*_test.go"))
	if err != nil {
		t.Fatal(err)
	}
	proved := map[string]map[string]bool{}
	fset := token.NewFileSet()
	for _, path := range paths {
		file, err := parser.ParseFile(fset, path, nil, parser.SkipObjectResolution)
		if err != nil {
			t.Fatal(err)
		}
		for _, decl := range file.Decls {
			fn, ok := decl.(*ast.FuncDecl)
			if !ok || fn.Recv != nil || fn.Body == nil {
				continue
			}
			events := map[string]bool{}
			ast.Inspect(fn.Body, func(n ast.Node) bool {
				call, ok := n.(*ast.CallExpr)
				if !ok {
					return true
				}
				sel, ok := call.Fun.(*ast.SelectorExpr)
				if !ok || sel.Sel.Name != "eventFired" {
					return true
				}
				for _, arg := range call.Args {
					if lit, ok := arg.(*ast.BasicLit); ok && lit.Kind == token.STRING {
						name, _ := strconv.Unquote(lit.Value)
						events[name] = true
					}
				}
				return true
			})
			// eventFired calls in a loop over a literal list count too.
			ast.Inspect(fn.Body, func(n ast.Node) bool {
				loop, ok := n.(*ast.RangeStmt)
				if !ok {
					return true
				}
				list, ok := loop.X.(*ast.CompositeLit)
				if !ok || !callsEventFired(loop.Body) {
					return true
				}
				for _, elt := range list.Elts {
					if lit, ok := elt.(*ast.BasicLit); ok && lit.Kind == token.STRING {
						name, _ := strconv.Unquote(lit.Value)
						events[name] = true
					}
				}
				return true
			})
			proved[fn.Name.Name] = events
		}
	}
	realPi := regexp.MustCompile(`RealPi|RealCompanion`)
	for event, test := range bridgeEvents {
		events, ok := proved[test]
		switch {
		case !ok:
			t.Errorf("bridgeEvents[%q] names %s, which is not a function in internal/agent", event, test)
		case !realPi.MatchString(test):
			t.Errorf("bridgeEvents[%q] names %s, which scripts/test-real-pi.sh does not run", event, test)
		case !events[event]:
			t.Errorf("bridgeEvents[%q] names %s, which never calls eventFired(%q)", event, test, event)
		}
	}
}

func callsEventFired(body *ast.BlockStmt) bool {
	found := false
	ast.Inspect(body, func(n ast.Node) bool {
		if call, ok := n.(*ast.CallExpr); ok {
			if sel, ok := call.Fun.(*ast.SelectorExpr); ok && sel.Sel.Name == "eventFired" {
				found = true
			}
		}
		return !found
	})
	return found
}
