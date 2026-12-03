package agent

import (
	"context"
	"errors"
	"fmt"
	"os"
	"slices"
	"sync"
	"testing"
	"time"

	"brandy-agent/internal/piinfo"
	"brandy-agent/internal/pitest"
	"brandy-agent/internal/settings"
)

// The agent tests re-run this test binary as a synthetic pi child; no real
// pi is started. pitest.RunChild plays the scripted fake pi when a test set
// its script; otherwise the mode variable selects one of the process
// fixtures in process_io_test.go.
const processModeEnv = "BRANDY_AGENT_TEST_PROCESS_MODE"

func TestMain(m *testing.M) {
	pitest.RunChild()
	if mode := os.Getenv(processModeEnv); mode != "" {
		runProcessFixture(mode)
	}
	os.Exit(m.Run())
}

// fakePi makes every pi start in this test run the scripted fake pi. It uses
// t.Setenv, so the test cannot run in parallel; Manager.Start passes the
// environment on to the child.
func fakePi(t *testing.T, script pitest.Script) func(context.Context) (piinfo.Executable, error) {
	t.Helper()
	return fixedExecutable(pitest.Use(t, script))
}

// fakePiProgram runs one program for every pi started in the test.
func fakePiProgram(t *testing.T, prog pitest.Program) func(context.Context) (piinfo.Executable, error) {
	t.Helper()
	return fakePi(t, pitest.Script{Sequence: []pitest.Program{prog}})
}

// fakeVersion is the version the fake executables report to the manager.
const fakeVersion = "1.6.0"

// fixedExecutable resolves every start to path.
func fixedExecutable(path string) func(context.Context) (piinfo.Executable, error) {
	return func(context.Context) (piinfo.Executable, error) {
		return piinfo.Executable{Path: path, Version: fakeVersion}, nil
	}
}

// discovered resolves every start to the pi that discovery found.
func discovered(st piinfo.Status) func(context.Context) (piinfo.Executable, error) {
	return func(context.Context) (piinfo.Executable, error) {
		return piinfo.Executable{Path: st.Path, Version: st.Version}, nil
	}
}

// newTestManager is NewManager with a temporary app data directory, where
// Start writes the bridge that every session loads.
func newTestManager(t *testing.T, store *settings.Store, resolve func(context.Context) (piinfo.Executable, error), emit func(Event)) *Manager {
	t.Helper()
	m := NewManager(store, resolve, emit)
	m.setDataDir(t.TempDir())
	return m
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
func newFakeManager(t *testing.T, script pitest.Script) (*Manager, *eventLog) {
	t.Helper()
	log := newEventLog()
	m := newTestManager(t, nil, fakePi(t, script), log.emit)
	t.Cleanup(m.shutdown)
	return m, log
}

// workDir returns a temporary working directory for m's sessions and stops
// them before the directory is removed: cleanups run in reverse order, and
// Windows cannot remove the working directory of a running process.
func workDir(t *testing.T, m *Manager) string {
	t.Helper()
	dir := t.TempDir()
	t.Cleanup(m.shutdown)
	return dir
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
