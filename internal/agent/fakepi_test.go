package agent

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"
)

// The agent tests re-run this test binary as a synthetic pi child. The mode
// variable selects its behavior; no real pi is started. Mode "pi" runs the
// scripted fake pi below; the other modes are the process fixtures in
// process_io_test.go.
const (
	processModeEnv = "BRANDY_AGENT_TEST_PROCESS_MODE"
	piScriptEnv    = "BRANDY_AGENT_TEST_PI_SCRIPT"
)

func TestMain(m *testing.M) {
	switch mode := os.Getenv(processModeEnv); mode {
	case "":
		os.Exit(m.Run())
	case "pi":
		runFakePi()
	default:
		runProcessFixture(mode)
	}
}

// piScript drives the fake pi. A process runs the program for its session
// id if Sessions has one, otherwise the Nth program of Sequence, where N is
// the number of fake pi processes started in the same directory before it.
type piScript struct {
	Sessions map[string]piProgram `json:"sessions,omitempty"`
	Sequence []piProgram          `json:"sequence,omitempty"`
}

type piProgram struct {
	// Startup runs before any input is read.
	Startup []piStep `json:"startup,omitempty"`
	// Record names a file that gets every received command line.
	Record string `json:"record,omitempty"`
	// Rules are matched in order against each command; the first whose
	// type (or "*") and optional per-type count match runs. A command with
	// no matching rule gets a failed response naming it.
	Rules []piRule `json:"rules,omitempty"`
	// OnEOF runs when stdin closes; the fake then exits 0, or, with
	// IgnoreEOF, keeps running until it is killed.
	OnEOF     []piStep `json:"onEOF,omitempty"`
	IgnoreEOF bool     `json:"ignoreEOF,omitempty"`
}

type piRule struct {
	Type  string   `json:"type"`
	Nth   int      `json:"nth,omitempty"`
	Steps []piStep `json:"steps"`
}

// piStep does one thing; exactly one field is set.
type piStep struct {
	// Respond answers the current command.
	Respond *piReply `json:"respond,omitempty"`
	// RespondLate answers the current command only after the next command
	// arrives, so its response carries a stale id.
	RespondLate *piReply `json:"respondLate,omitempty"`
	// NoReply reads the command and never answers it.
	NoReply bool `json:"noReply,omitempty"`
	// Emit writes each line verbatim to stdout.
	Emit []string `json:"emit,omitempty"`
	// Malformed writes a record that is not JSON.
	Malformed bool `json:"malformed,omitempty"`
	// BadResponse writes a response for the current command whose fields
	// do not decode.
	BadResponse bool `json:"badResponse,omitempty"`
	// Stderr writes diagnostic lines.
	Stderr []string `json:"stderr,omitempty"`
	// Exit ends the process with this code at once.
	Exit *int `json:"exit,omitempty"`
	// Marker creates an empty file.
	Marker string `json:"marker,omitempty"`
	// MarkIfMissing creates Marker when File does not exist.
	MarkIfMissing *piMarkIfMissing `json:"markIfMissing,omitempty"`
	// Env writes the BRANDY_AGENT_* variables it received, sorted, one
	// KEY=value per line.
	Env string `json:"env,omitempty"`
	// Args writes its arguments, one per line.
	Args string `json:"args,omitempty"`
}

type piReply struct {
	// Fail sends success:false with Error.
	Fail  bool   `json:"fail,omitempty"`
	Error string `json:"error,omitempty"`
	// Data is the response data. $VARIABLES in it are expanded from the
	// environment, so it can echo the session ids the host passed.
	Data string `json:"data,omitempty"`
}

type piMarkIfMissing struct {
	File   string `json:"file"`
	Marker string `json:"marker"`
}

// Step constructors keep the scripts in the tests short.

func reply(data string) piStep { return piStep{Respond: &piReply{Data: data}} }
func replyLate(data string) piStep {
	return piStep{RespondLate: &piReply{Data: data}}
}
func reject(msg string) piStep          { return piStep{Respond: &piReply{Fail: true, Error: msg}} }
func noReply() piStep                   { return piStep{NoReply: true} }
func emit(lines ...string) piStep       { return piStep{Emit: lines} }
func stderrLine(lines ...string) piStep { return piStep{Stderr: lines} }
func exitWith(code int) piStep          { return piStep{Exit: &code} }
func marker(name string) piStep         { return piStep{Marker: name} }
func markIfMissing(file, name string) piStep {
	return piStep{MarkIfMissing: &piMarkIfMissing{File: file, Marker: name}}
}
func on(typ string, steps ...piStep) piRule { return piRule{Type: typ, Steps: steps} }
func onNth(typ string, nth int, steps ...piStep) piRule {
	return piRule{Type: typ, Nth: nth, Steps: steps}
}

// answersState is a program that answers get_state and nothing else.
func answersState(data string) piProgram {
	return piProgram{Rules: []piRule{on("get_state", reply(data))}}
}

func runFakePi() {
	var script piScript
	if err := json.Unmarshal([]byte(os.Getenv(piScriptEnv)), &script); err != nil {
		fmt.Fprintln(os.Stderr, "fake pi: bad script:", err)
		os.Exit(90)
	}
	prog, ok := script.Sessions[os.Getenv("BRANDY_AGENT_SESSION_ID")]
	if !ok {
		if len(script.Sequence) == 0 {
			fmt.Fprintln(os.Stderr, "fake pi: no program")
			os.Exit(91)
		}
		n := 0
		if len(script.Sequence) > 1 {
			// The first free ordinal in this directory; os.Mkdir is atomic.
			for os.Mkdir(fmt.Sprintf(".fakepi-%d", n), 0o700) != nil {
				n++
			}
		}
		prog = script.Sequence[min(n, len(script.Sequence)-1)]
	}
	f := &fakePiRun{counts: map[string]int{}}
	f.run(prog.Startup, fakeCommand{})
	in := bufio.NewReader(os.Stdin)
	for {
		line, err := in.ReadBytes('\n')
		if err != nil {
			f.run(prog.OnEOF, fakeCommand{})
			if prog.IgnoreEOF {
				// Only the host's kill ends the process; the cap keeps a
				// failed run from leaving it behind for long.
				time.Sleep(time.Minute)
			}
			os.Exit(0)
		}
		if prog.Record != "" {
			appendFile(prog.Record, line)
		}
		var cmd fakeCommand
		if json.Unmarshal(line, &cmd) != nil {
			continue
		}
		if f.late != nil {
			f.respond(f.late.cmd, f.late.reply)
			f.late = nil
		}
		f.counts[cmd.Type]++
		rule := -1
		for i, r := range prog.Rules {
			if (r.Type == "*" || r.Type == cmd.Type) && (r.Nth == 0 || r.Nth == f.counts[cmd.Type]) {
				rule = i
				break
			}
		}
		if rule < 0 {
			f.respond(cmd, piReply{Fail: true, Error: "fake pi: no rule for " + cmd.Type})
			continue
		}
		f.run(prog.Rules[rule].Steps, cmd)
	}
}

type fakeCommand struct {
	ID   string `json:"id"`
	Type string `json:"type"`
}

type fakePiRun struct {
	counts map[string]int
	late   *struct {
		cmd   fakeCommand
		reply piReply
	}
}

func (f *fakePiRun) run(steps []piStep, cmd fakeCommand) {
	for _, s := range steps {
		switch {
		case s.Respond != nil:
			f.respond(cmd, *s.Respond)
		case s.RespondLate != nil:
			f.late = &struct {
				cmd   fakeCommand
				reply piReply
			}{cmd, *s.RespondLate}
		case s.NoReply:
		case s.Emit != nil:
			for _, line := range s.Emit {
				writeLine(os.Stdout, line)
			}
		case s.Malformed:
			writeLine(os.Stdout, `{"type":`)
		case s.BadResponse:
			writeLine(os.Stdout, fmt.Sprintf(`{"type":"response","id":%q,"success":"x"}`, cmd.ID))
		case s.Stderr != nil:
			for _, line := range s.Stderr {
				writeLine(os.Stderr, line)
			}
		case s.Exit != nil:
			os.Exit(*s.Exit)
		case s.Marker != "":
			appendFile(s.Marker, nil)
		case s.MarkIfMissing != nil:
			if _, err := os.Stat(s.MarkIfMissing.File); errors.Is(err, os.ErrNotExist) {
				appendFile(s.MarkIfMissing.Marker, nil)
			}
		case s.Env != "":
			var lines []string
			for _, kv := range os.Environ() {
				if strings.HasPrefix(kv, "BRANDY_AGENT_") {
					lines = append(lines, kv)
				}
			}
			slices.Sort(lines)
			appendFile(s.Env, []byte(strings.Join(lines, "\n")+"\n"))
		case s.Args != "":
			appendFile(s.Args, []byte(strings.Join(os.Args[1:], "\n")+"\n"))
		default:
			fmt.Fprintf(os.Stderr, "fake pi: empty step %+v\n", s)
			os.Exit(92)
		}
	}
}

func (f *fakePiRun) respond(cmd fakeCommand, r piReply) {
	resp := map[string]any{"type": "response", "id": cmd.ID, "command": cmd.Type, "success": !r.Fail}
	if r.Error != "" {
		resp["error"] = r.Error
	}
	if r.Data != "" {
		resp["data"] = json.RawMessage(os.ExpandEnv(r.Data))
	}
	raw, err := json.Marshal(resp)
	if err != nil {
		fmt.Fprintln(os.Stderr, "fake pi: bad response data:", err)
		os.Exit(93)
	}
	writeLine(os.Stdout, string(raw))
}

func writeLine(f *os.File, line string) {
	if _, err := f.WriteString(line + "\n"); err != nil {
		os.Exit(94)
	}
}

// appendFile creates name (relative to the working directory, which the
// host sets to the session's cwd) and appends data to it.
func appendFile(name string, data []byte) {
	file, err := os.OpenFile(name, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o600)
	if err != nil {
		fmt.Fprintln(os.Stderr, "fake pi:", err)
		os.Exit(95)
	}
	if _, err := file.Write(data); err != nil {
		os.Exit(96)
	}
	if err := file.Close(); err != nil {
		os.Exit(97)
	}
}

// fakePi makes every pi start in this test run the scripted fake pi. It uses
// t.Setenv, so the test cannot run in parallel; Manager.Start passes the
// environment on to the child. halt_on_error makes a data race in the child
// exit with code 66.
func fakePi(t *testing.T, script piScript) func(context.Context) (string, error) {
	t.Helper()
	raw, err := json.Marshal(script)
	if err != nil {
		t.Fatal(err)
	}
	self, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	t.Setenv(processModeEnv, "pi")
	t.Setenv(piScriptEnv, string(raw))
	t.Setenv("GORACE", "atexit_sleep_ms=0 halt_on_error=1")
	return fixedExecutable(self)
}

// fakePiProgram runs one program for every pi started in the test.
func fakePiProgram(t *testing.T, prog piProgram) func(context.Context) (string, error) {
	t.Helper()
	return fakePi(t, piScript{Sequence: []piProgram{prog}})
}

// fixedExecutable resolves every start to path.
func fixedExecutable(path string) func(context.Context) (string, error) {
	return func(context.Context) (string, error) { return path, nil }
}

// eventLog records every event a manager emits. Waits block on its notify
// channel, never on elapsed time; the bounds only guard a failing test.
type eventLog struct {
	mu       sync.Mutex
	events   []Event
	notify   chan struct{}
	sentinel int
}

func newEventLog() *eventLog { return &eventLog{notify: make(chan struct{}, 1)} }

func (l *eventLog) emit(ev Event) {
	l.mu.Lock()
	l.events = append(l.events, ev)
	l.mu.Unlock()
	select {
	case l.notify <- struct{}{}:
	default:
	}
}

func (l *eventLog) snapshot() []Event {
	l.mu.Lock()
	defer l.mu.Unlock()
	return slices.Clone(l.events)
}

// waitFor returns the index and value of the first event matching pred.
func (l *eventLog) waitFor(t *testing.T, what string, pred func(Event) bool) (int, Event) {
	t.Helper()
	guard := time.NewTimer(10 * time.Second)
	defer guard.Stop()
	for {
		for i, ev := range l.snapshot() {
			if pred(ev) {
				return i, ev
			}
		}
		select {
		case <-l.notify:
		case <-guard.C:
			t.Fatalf("no %s within 10s; events: %+v", what, l.snapshot())
		}
	}
}

// settle pushes a sentinel through the manager's ordered event queue and
// waits for it, so every event pushed before it has been emitted. It returns
// the sentinel's index.
func (l *eventLog) settle(t *testing.T, m *Manager) int {
	t.Helper()
	l.mu.Lock()
	l.sentinel++
	id := fmt.Sprintf("sentinel-%d", l.sentinel)
	l.mu.Unlock()
	m.coalesce.Push(Event{SessionID: id, Kind: "status", Status: "sentinel"})
	i, _ := l.waitFor(t, id, func(ev Event) bool { return ev.SessionID == id })
	return i
}

// statuses returns the status sequence of one session.
func (l *eventLog) statuses(id string) []string {
	var out []string
	for _, ev := range l.snapshot() {
		if ev.SessionID == id && ev.Kind == "status" {
			out = append(out, ev.Status)
		}
	}
	return out
}

// records returns the raw pi records emitted for one session, in order.
func (l *eventLog) records(id string) []string {
	var out []string
	for _, ev := range l.snapshot() {
		if ev.SessionID == id && ev.Kind == "event" {
			out = append(out, string(ev.Raw))
		}
	}
	return out
}

func isStatus(id, status string) func(Event) bool {
	return func(ev Event) bool { return ev.SessionID == id && ev.Kind == "status" && ev.Status == status }
}

func isRecord(id, raw string) func(Event) bool {
	return func(ev Event) bool { return ev.SessionID == id && ev.Kind == "event" && string(ev.Raw) == raw }
}

// newFakeManager returns a manager whose sessions run the scripted fake pi
// and whose events go to the returned log.
func newFakeManager(t *testing.T, script piScript) (*Manager, *eventLog) {
	t.Helper()
	log := newEventLog()
	m := NewManager(nil, fakePi(t, script), log.emit)
	t.Cleanup(m.shutdown)
	return m, log
}

// sessionProcess returns a registered session's process.
func sessionProcess(t *testing.T, m *Manager, id string) *process {
	t.Helper()
	m.mu.Lock()
	defer m.mu.Unlock()
	s := m.sessions[id]
	if s == nil {
		t.Fatalf("session %s is not registered", id)
	}
	return s.proc
}

// watchExit wraps a live process's exit callback and returns a channel that
// is closed once the callback has returned. A close the user asked for
// emits no status, so this is the only sign that exit handling finished.
// The swap happens under deliverMu before done is closed; wait takes that
// lock before it reads the callback, which orders the two.
func watchExit(t *testing.T, p *process) <-chan struct{} {
	t.Helper()
	ran := make(chan struct{})
	p.deliverMu.Lock()
	defer p.deliverMu.Unlock()
	select {
	case <-p.done:
		t.Fatal("the process exited before its exit callback was watched")
	default:
	}
	inner := p.opts.onExit
	p.opts.onExit = func(err error, tail string) {
		defer close(ran)
		if inner != nil {
			inner(err, tail)
		}
	}
	return ran
}

// waitProcessGone checks that nothing of a process is left running: wait
// reaped it, both readers returned, the exit callback ran (the last work of
// the wait goroutine), and no write goroutine still holds the write slot.
// Each step has its own 10 s failure guard.
func waitProcessGone(t *testing.T, p *process, exitRan <-chan struct{}) {
	t.Helper()
	for _, step := range []struct {
		name string
		ch   <-chan struct{}
	}{
		{"process reaped", p.done},
		{"stdout reader returned", p.stdoutDone},
		{"stderr reader returned", p.stderrDone},
		{"exit callback returned", exitRan},
	} {
		select {
		case <-step.ch:
		case <-time.After(10 * time.Second):
			t.Fatalf("%s: not within 10s", step.name)
		}
	}
	select {
	case p.writeSlot <- struct{}{}:
		<-p.writeSlot
	case <-time.After(10 * time.Second):
		t.Fatal("a write goroutine still holds the write slot")
	}
}

func pendingCount(p *process) int {
	p.pendingMu.Lock()
	defer p.pendingMu.Unlock()
	return len(p.pending)
}

// fileExists reports whether a marker the fake pi writes exists.
func fileExists(t *testing.T, path string) bool {
	t.Helper()
	_, err := os.Stat(path)
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		t.Fatal(err)
	}
	return err == nil
}
