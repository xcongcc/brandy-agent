package bridge

import (
	"os"
	"regexp"
	"strconv"
	"strings"
	"testing"
)

// bridgeEvents lists every pi event the bridge subscribes to with pi.on. pi
// accepts an unknown event name without an error, so an event pi renamed
// would stop the matching bridge feature (approvals on tool_call, for
// example) without any sign. The real pi tests in internal/agent run the
// bridge against the pinned floor and latest pi (scripts/test-real-pi.sh).
var bridgeEvents = []string{
	"session_start",
	"session_tree",
	"session_info_changed",
	"session_shutdown",
	"before_agent_start",
	"context_with_system",
	"tool_call",
	"agent_end",
	"agent_settled",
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
	listed := map[string]bool{}
	for _, name := range bridgeEvents {
		listed[name] = true
	}
	used := map[string]bool{}
	for _, name := range names {
		used[name] = true
		if !listed[name] {
			t.Errorf("bridge.ts subscribes to %q, which bridgeEvents does not list", name)
		}
	}
	for _, name := range bridgeEvents {
		if !used[name] {
			t.Errorf("bridgeEvents lists %q, which bridge.ts no longer subscribes to", name)
		}
	}
}
