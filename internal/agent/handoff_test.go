package agent

import (
	"context"
	"errors"
	"io"
	"os/exec"
	"path/filepath"
	"sync"
	"testing"
	"testing/synctest"
	"time"

	"brandy-agent/internal/pitest"
)

// Hold the predecessor's stdin open before close's grace timer starts.
// The real fake pi remains alive until the test permits stdin EOF.
type handoffCloseGate struct {
	io.WriteCloser
	entered func()
	release <-chan struct{}
}

func (g handoffCloseGate) Close() error {
	g.entered()
	<-g.release
	return g.WriteCloser.Close()
}

type handoffContext struct {
	context.Context
	entered func()
}

func (c handoffContext) Done() <-chan struct{} {
	c.entered()
	return c.Context.Done()
}

func waitHandoff(t *testing.T, what string, ch <-chan struct{}) {
	t.Helper()
	select {
	case <-ch:
	case <-time.After(10 * time.Second):
		t.Fatalf("%s did not complete within 10s", what)
	}
}

func TestStartSamePathHandoff(t *testing.T) { testStartSamePathHandoff(t, false) }

func TestStartSamePathHandoffShutdown(t *testing.T) { testStartSamePathHandoff(t, true) }

func testStartSamePathHandoff(t *testing.T, shutdown bool) {
	t.Helper()
	answer := []pitest.Rule{pitest.On("get_state", pitest.Reply(`{}`))}
	m, _ := newFakeManager(t, pitest.Script{Sequence: []pitest.Program{
		{Rules: answer, OnEOF: []pitest.Step{pitest.Marker("predecessor-eof")}},
		{Rules: answer, Startup: []pitest.Step{pitest.Marker("replacement-launched"), pitest.MarkIfMissing("predecessor-eof", "overlap")}},
	}})
	cwd := t.TempDir()
	req := StartRequest{Path: writeSessionFile(t, cwd)}
	t.Cleanup(m.shutdown) // Stop the children before removing either directory.
	first, err := m.Start(t.Context(), req)
	if err != nil {
		t.Fatal(err)
	}
	p := sessionProcess(t, m, first.ID)
	exitRan := watchExit(t, p)
	closing, release := make(chan struct{}), make(chan struct{})
	open := sync.OnceFunc(func() { close(release) })
	p.stdin = handoffCloseGate{p.stdin, sync.OnceFunc(func() { close(closing) }), release}

	type attempt struct {
		done chan struct{}
		info SessionInfo
		err  error
	}
	start := func(ctx context.Context) *attempt {
		a := &attempt{done: make(chan struct{})}
		go func() {
			defer close(a.done)
			a.info, a.err = m.Start(ctx, req)
		}()
		t.Cleanup(func() {
			open()
			waitHandoff(t, "Start cleanup", a.done)
		})
		return a
	}
	a := start(t.Context())
	waitHandoff(t, "predecessor close entry", closing)
	if got := m.info(first.ID); got.ID != "" {
		t.Fatalf("closing session is still registered: %+v", got)
	}

	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	observed := make(chan struct{})
	b := start(handoffContext{ctx, sync.OnceFunc(func() { close(observed) })})
	// Start first consults Done while waiting for the reservation, or (with
	// no reservation) after it has registered a child and entered get_state.
	waitHandoff(t, "concurrent Start reaching handoff or RPC", observed)
	m.mu.Lock()
	registered := len(m.sessions)
	m.mu.Unlock()
	if registered != 0 {
		waitHandoff(t, "premature Start result", b.done)
		if b.err != nil || b.info.ID == "" || !fileExists(t, filepath.Join(cwd, "overlap")) {
			t.Fatalf("unexpected child during handoff: Start = %+v, %v", b.info, b.err)
		}
		select {
		case <-p.done:
			t.Fatal("predecessor exited despite its blocked stdin close")
		default:
		}
		t.Fatal("concurrent Start launched a child and returned success while the predecessor was still alive with stdin close blocked")
	}
	if shutdown {
		stopped := make(chan struct{})
		go func() {
			defer close(stopped)
			m.shutdown()
		}()
		t.Cleanup(func() {
			open()
			waitHandoff(t, "shutdown cleanup", stopped)
		})
		waitHandoff(t, "handoff owner after shutdown", a.done)
		waitHandoff(t, "handoff waiter after shutdown", b.done)
		if !errors.Is(a.err, errQuitting) || !errors.Is(b.err, errQuitting) || fileExists(t, filepath.Join(cwd, "replacement-launched")) {
			t.Fatalf("Start after shutdown: owner = %v, waiter = %v", a.err, b.err)
		}
		open()
		waitHandoff(t, "shutdown", stopped)
		waitProcessGone(t, p, exitRan)
		if got := RuntimeDiagnostics(m); len(got) != 0 {
			t.Fatalf("handoff shutdown diagnostics = %v", got)
		}
		return
	}
	cancel()
	waitHandoff(t, "cancelled waiter", b.done)
	if !errors.Is(b.err, context.Canceled) || fileExists(t, filepath.Join(cwd, "replacement-launched")) {
		t.Fatalf("cancelled waiter: Start = %+v, %v", b.info, b.err)
	}
	open()
	waitHandoff(t, "replacement Start", a.done)
	if a.err != nil || a.info.ID == "" || !fileExists(t, filepath.Join(cwd, "replacement-launched")) || fileExists(t, filepath.Join(cwd, "overlap")) {
		t.Fatalf("replacement after exit: Start = %+v, %v", a.info, a.err)
	}
	waitProcessGone(t, p, exitRan)
	replacement := sessionProcess(t, m, a.info.ID)
	replacementExit := watchExit(t, replacement)
	m.Close(a.info.ID)
	waitProcessGone(t, replacement, replacementExit)
	if got := RuntimeDiagnostics(m); len(got) != 0 {
		t.Fatalf("handoff diagnostics = %v", got)
	}
}

func TestShutdownWaitsForDetachedFilelessProcess(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		m := NewManager(nil, nil, func(Event) {})
		entered, release := make(chan struct{}), make(chan struct{})
		open := sync.OnceFunc(func() { close(release) })
		p := &process{cmd: &exec.Cmd{}, stdin: handoffCloseGate{handoffInput{io.Discard}, func() { close(entered) }, release}, done: make(chan struct{})}
		s := &session{info: SessionInfo{ID: "fileless"}, proc: p, ready: true}
		m.sessions[s.info.ID] = s
		closed, stopped := make(chan struct{}), make(chan struct{})
		go func() {
			defer close(closed)
			m.Close(s.info.ID)
		}()
		<-entered
		defer func() {
			open()
			<-closed
			<-stopped
			close(p.done)
			if m.sessionExited(s.info.ID, s) {
				t.Error("detached process was still registered on exit")
			}
			if _, tracked := m.closing[p]; tracked {
				t.Error("detached process was still tracked after exit")
			}
		}()
		go func() {
			defer close(stopped)
			m.shutdown()
		}()
		synctest.Wait()
		select {
		case <-stopped:
			t.Fatal("shutdown returned during detached fileless process close")
		default:
		}
		open()
		// Shutdown waits for the bounded close attempt, not confirmed exit.
		<-stopped
		<-closed
		if _, tracked := m.closing[p]; !tracked {
			t.Fatal("detached process was forgotten before confirmed exit")
		}
		select {
		case <-p.done:
			t.Fatal("synthetic process unexpectedly exited")
		default:
		}
	})
}

type handoffInput struct{ io.Writer }

func (handoffInput) Close() error { return nil }

func TestStartSamePathHandoffUnconfirmedExit(t *testing.T) {
	// A real child cannot reliably be made to survive Kill. Keep the exit
	// notification open and let synctest run close's bounded timers.
	path := filepath.Join(t.TempDir(), "chat.jsonl")
	synctest.Test(t, func(t *testing.T) {
		m := NewManager(nil, nil, func(Event) {})
		defer m.shutdown()
		p := &process{cmd: &exec.Cmd{}, stdin: handoffInput{io.Discard}, done: make(chan struct{})}
		s := &session{info: SessionInfo{ID: "previous", File: path}, proc: p}
		m.mu.Lock()
		m.sessions[s.info.ID] = s
		m.mu.Unlock()

		for range 2 {
			release, err := m.prepareResume(t.Context(), path)
			if release != nil {
				release()
			}
			if !errors.Is(err, errWriterStillLive) || release != nil {
				t.Fatalf("resume permitted while exit unconfirmed: %v", err)
			}
		}
		close(p.done)
		if m.sessionExited(s.info.ID, s) {
			t.Fatal("detached process was still registered on exit")
		}
		release, err := m.prepareResume(t.Context(), path)
		if err != nil {
			t.Fatalf("resume after confirmed exit: %v", err)
		}
		release()
	})
}
