package auth

import (
	"context"
	"errors"
	"fmt"
	"io"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"
)

// fakeTerminal models both platforms. With closeFirst it behaves like the
// ConPTY terminal: output ends only after Close, the read side stays readable
// until then, and Write and Resize fail once Close has started. Without it,
// output ends when the process exits, like a Unix pty.
type fakeTerminal struct {
	closeFirst bool
	// exitOnClose makes the process exit when the terminal is closed.
	exitOnClose bool
	// holdOutput keeps the output open after Close, like a console process
	// that ignores the close event.
	holdOutput bool
	// finishErr is what finish returns.
	finishErr error

	out      chan string
	eof      chan struct{}
	eofOnce  sync.Once
	exit     chan int
	exitOnce sync.Once

	mu        sync.Mutex
	calls     []string
	closed    bool
	closeOnce sync.Once
	closedCh  chan struct{}
}

func newFakeTerminal(closeFirst bool) *fakeTerminal {
	return &fakeTerminal{
		closeFirst: closeFirst,
		out:        make(chan string, 16),
		eof:        make(chan struct{}),
		exit:       make(chan int, 1),
		closedCh:   make(chan struct{}),
	}
}

func (f *fakeTerminal) record(call string) {
	f.mu.Lock()
	f.calls = append(f.calls, call)
	f.mu.Unlock()
}

func (f *fakeTerminal) callLog() []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	return slices.Clone(f.calls)
}

func (f *fakeTerminal) endOutput() { f.eofOnce.Do(func() { close(f.eof) }) }

// exitWith makes the process exit with code.
func (f *fakeTerminal) exitWith(code int) {
	f.exitOnce.Do(func() { f.exit <- code })
}

func (f *fakeTerminal) Read(p []byte) (int, error) {
	select {
	case s := <-f.out:
		return copy(p, s), nil
	case <-f.eof:
		select {
		case s := <-f.out:
			return copy(p, s), nil
		default:
			return 0, io.EOF
		}
	}
}

func (f *fakeTerminal) CloseRead() error {
	f.record("closeRead")
	return nil
}

func (f *fakeTerminal) Write(p []byte) (int, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.closeFirst && f.closed {
		return 0, errors.New("closed")
	}
	f.calls = append(f.calls, "write:"+string(p))
	return len(p), nil
}

func (f *fakeTerminal) Resize(cols, rows int) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.closeFirst && f.closed {
		return errors.New("closed")
	}
	f.calls = append(f.calls, "resize")
	return nil
}

func (f *fakeTerminal) Close() error {
	f.closeOnce.Do(func() {
		f.mu.Lock()
		f.closed = true
		f.calls = append(f.calls, "close")
		f.mu.Unlock()
		close(f.closedCh)
		if f.exitOnClose {
			f.exitWith(1)
		}
		if f.closeFirst && !f.holdOutput {
			f.endOutput()
		}
	})
	return nil
}

func (f *fakeTerminal) Wait() (int, error) {
	code := <-f.exit
	f.record("exited")
	if !f.closeFirst {
		f.endOutput()
	}
	if code != 0 {
		return code, fmt.Errorf("exit status %d", code)
	}
	return 0, nil
}

func (f *fakeTerminal) Kill() error {
	f.record("kill")
	f.exitWith(9)
	return nil
}

func (f *fakeTerminal) CloseBeforeDrain() bool { return f.closeFirst }

func (f *fakeTerminal) finish(endTree bool) error {
	f.record(fmt.Sprintf("finish:%v", endTree))
	return f.finishErr
}

type lifecycleEvent struct {
	data string
	exit *Exit
}

type lifecycle struct {
	t      *testing.T
	m      *Manager
	events chan lifecycleEvent
	info   Info
}

// useFake replaces startTerminal and the limits for one test.
func useFake(t *testing.T, start func(path string, args, env []string) (terminal, error)) {
	t.Helper()
	prevStart := startTerminal
	prevLimits := []time.Duration{drainLimit, closingDrainLimit, closeKillLimit, interruptKillLimit}
	startTerminal = start
	t.Cleanup(func() {
		startTerminal = prevStart
		drainLimit, closingDrainLimit, closeKillLimit, interruptKillLimit = prevLimits[0], prevLimits[1], prevLimits[2], prevLimits[3]
	})
}

// newLifecycle makes a manager and sets up the fixture environment, so the
// shellpath.Apply call in Start reads the fixture's login PATH, not the
// host shell's.
func newLifecycle(t *testing.T) *lifecycle {
	setupFixture(t)
	return newManager(t)
}

// newManager makes a manager without touching the environment, for
// parallel tests whose parent called setupFixture.
func newManager(t *testing.T) *lifecycle {
	l := &lifecycle{t: t, events: make(chan lifecycleEvent, 64)}
	l.m = New(func(context.Context) (string, error) { return "pi", nil },
		func(o Output) { l.events <- lifecycleEvent{data: o.Data} },
		func(e Exit) { l.events <- lifecycleEvent{exit: &e} })
	return l
}

func startFake(t *testing.T, f *fakeTerminal) *lifecycle {
	t.Helper()
	useFake(t, func(string, []string, []string) (terminal, error) { return f, nil })
	l := newLifecycle(t)
	info, err := l.m.Start(t.Context(), "test", false)
	if err != nil {
		t.Fatal(err)
	}
	l.info = info
	return l
}

func (l *lifecycle) next(within time.Duration) lifecycleEvent {
	l.t.Helper()
	select {
	case e := <-l.events:
		return e
	case <-time.After(within):
		l.t.Fatalf("no event within %v", within)
		return lifecycleEvent{}
	}
}

// untilExit collects output until the exit event and checks that no second
// exit or late output follows.
func (l *lifecycle) untilExit(within time.Duration) (string, Exit) {
	l.t.Helper()
	var out strings.Builder
	deadline := time.Now().Add(within)
	for {
		e := l.next(time.Until(deadline))
		if e.exit == nil {
			out.WriteString(e.data)
			continue
		}
		select {
		case extra := <-l.events:
			l.t.Fatalf("event after exit: %+v", extra)
		case <-time.After(50 * time.Millisecond):
		}
		return out.String(), *e.exit
	}
}

func indexOf(calls []string, call string) int { return slices.Index(calls, call) }

func TestConptyOrderClosesBeforeDrain(t *testing.T) {
	f := newFakeTerminal(true)
	l := startFake(t, f)
	drainLimit = 5 * time.Second // Long, so a timeout cannot pass the test.
	f.out <- "prompt "
	if e := l.next(time.Second); e.data != "prompt " {
		t.Fatalf("first event = %+v", e)
	}
	f.out <- "final"
	f.exitWith(3)
	begin := time.Now()
	out, exit := l.untilExit(2 * time.Second)
	if out != "final" {
		t.Fatalf("output before exit = %q, want final", out)
	}
	if exit.ID != l.info.ID || exit.Code != 3 || exit.Err != "exit status 3" {
		t.Fatalf("exit = %+v", exit)
	}
	if elapsed := time.Since(begin); elapsed > time.Second {
		t.Fatalf("exit took %v; the drain waited for its limit", elapsed)
	}
	calls := f.callLog()
	if c, r := indexOf(calls, "close"), indexOf(calls, "closeRead"); c < 0 || r < 0 || c > r {
		t.Fatalf("calls = %v, want close before the reader finished", calls)
	}
}

func TestUnixOrderDrainsBeforeClose(t *testing.T) {
	f := newFakeTerminal(false)
	l := startFake(t, f)
	f.out <- "final"
	f.exitWith(0)
	out, exit := l.untilExit(2 * time.Second)
	if out != "final" || exit.Code != 0 || exit.Err != "" {
		t.Fatalf("output %q exit %+v", out, exit)
	}
	calls := f.callLog()
	if c, r := indexOf(calls, "close"), indexOf(calls, "closeRead"); c < 0 || r < 0 || r > c {
		t.Fatalf("calls = %v, want the reader to finish before close", calls)
	}
}

func TestCancelClosesConptyWithoutInterrupt(t *testing.T) {
	f := newFakeTerminal(true)
	f.exitOnClose = true
	l := startFake(t, f)
	if err := l.m.Cancel(l.info.ID); err != nil {
		t.Fatal(err)
	}
	_, exit := l.untilExit(2 * time.Second)
	if exit.Code != 1 {
		t.Fatalf("exit = %+v", exit)
	}
	calls := f.callLog()
	if slices.Contains(calls, "kill") || slices.ContainsFunc(calls, func(c string) bool { return strings.HasPrefix(c, "write:") }) {
		t.Fatalf("calls = %v, want close only", calls)
	}
	if !slices.Contains(calls, "close") {
		t.Fatalf("calls = %v, want close", calls)
	}
}

func TestCancelKillsConptyLoginThatIgnoresClose(t *testing.T) {
	f := newFakeTerminal(true)
	f.holdOutput = true // conhost keeps the output open after the login exits.
	l := startFake(t, f)
	closeKillLimit = 50 * time.Millisecond
	drainLimit = 10 * time.Second
	closingDrainLimit = 100 * time.Millisecond
	if err := l.m.Cancel(l.info.ID); err != nil {
		t.Fatal(err)
	}
	// The exit only arrives in time if Cancel selected the closing limit.
	_, exit := l.untilExit(2 * time.Second)
	if exit.Code != 9 {
		t.Fatalf("exit = %+v, want the killed code", exit)
	}
	calls := f.callLog()
	if c, k := indexOf(calls, "close"), indexOf(calls, "kill"); c < 0 || k < 0 || c > k {
		t.Fatalf("calls = %v, want close before kill", calls)
	}
	// Output that arrives after the exit event is dropped.
	f.out <- "late"
	f.endOutput()
	select {
	case e := <-l.events:
		t.Fatalf("event after exit: %+v", e)
	case <-time.After(100 * time.Millisecond):
	}
}

func TestCancelInterruptsUnixPty(t *testing.T) {
	f := newFakeTerminal(false)
	l := startFake(t, f)
	interruptKillLimit = 50 * time.Millisecond
	if err := l.m.Cancel(l.info.ID); err != nil {
		t.Fatal(err)
	}
	l.untilExit(2 * time.Second)
	calls := f.callLog()
	if w, k := indexOf(calls, "write:\x03"), indexOf(calls, "kill"); w < 0 || k < 0 || w > k {
		t.Fatalf("calls = %v, want Ctrl+C then kill", calls)
	}
}

func TestWriteAndResizeFailAfterConptyClose(t *testing.T) {
	f := newFakeTerminal(true)
	l := startFake(t, f)
	if err := l.m.Write(l.info.ID, "a"); err != nil {
		t.Fatal(err)
	}
	if err := l.m.Cancel(l.info.ID); err != nil {
		t.Fatal(err)
	}
	<-f.closedCh
	if err := l.m.Write(l.info.ID, "b"); err == nil {
		t.Fatal("Write after close succeeded")
	}
	if err := l.m.Resize(l.info.ID, 80, 24); err == nil {
		t.Fatal("Resize after close succeeded")
	}
	if calls := f.callLog(); slices.Contains(calls, "write:b") || slices.Contains(calls, "resize") {
		t.Fatalf("calls = %v, input reached a closed terminal", calls)
	}
	f.exitWith(1)
	l.untilExit(2 * time.Second)
}

func TestShutdownReturnsAfterConptyExit(t *testing.T) {
	f := newFakeTerminal(true)
	f.exitOnClose = true
	l := startFake(t, f)
	l.m.shutdown()
	// The exit event was sent before shutdown returned.
	select {
	case e := <-l.events:
		if e.exit == nil {
			t.Fatalf("event = %+v, want exit", e)
		}
	default:
		t.Fatal("shutdown returned before the exit was reported")
	}
	if !slices.Contains(f.callLog(), "close") {
		t.Fatal("shutdown did not close the terminal")
	}
}

func TestShutdownKillsConptyLoginThatIgnoresClose(t *testing.T) {
	f := newFakeTerminal(true)
	l := startFake(t, f)
	closeKillLimit = 50 * time.Millisecond
	l.m.shutdown()
	calls := f.callLog()
	if c, k := indexOf(calls, "close"), indexOf(calls, "kill"); c < 0 || k < 0 || c > k {
		t.Fatalf("calls = %v, want close before kill", calls)
	}
}

func TestStartReservesTheLoginSlotBeforeSpawning(t *testing.T) {
	f := newFakeTerminal(false)
	release := make(chan struct{})
	entered := make(chan struct{})
	var mu sync.Mutex
	spawned := 0
	useFake(t, func(string, []string, []string) (terminal, error) {
		mu.Lock()
		spawned++
		mu.Unlock()
		close(entered)
		<-release
		return f, nil
	})
	l := newLifecycle(t)
	first := make(chan error, 1)
	go func() {
		_, err := l.m.Start(t.Context(), "test", false)
		first <- err
	}()
	<-entered
	if _, err := l.m.Start(t.Context(), "test", false); err == nil || !strings.Contains(err.Error(), "already open") {
		t.Fatalf("second Start error = %v, want already open", err)
	}
	close(release)
	if err := <-first; err != nil {
		t.Fatal(err)
	}
	mu.Lock()
	defer mu.Unlock()
	if spawned != 1 {
		t.Fatalf("spawned %d terminals, want 1", spawned)
	}
	f.exitWith(0)
	l.untilExit(2 * time.Second)
}

func TestFailedStartReleasesTheLoginSlot(t *testing.T) {
	f := newFakeTerminal(false)
	fail := true
	useFake(t, func(string, []string, []string) (terminal, error) {
		if fail {
			fail = false
			return nil, errors.New("no terminal")
		}
		return f, nil
	})
	l := newLifecycle(t)
	if _, err := l.m.Start(t.Context(), "test", false); err == nil {
		t.Fatal("first Start succeeded")
	}
	if _, err := l.m.Start(t.Context(), "test", false); err != nil {
		t.Fatalf("Start after a failed start: %v", err)
	}
	f.exitWith(0)
	l.untilExit(2 * time.Second)
}

func TestStartDuringShutdownStopsItsLogin(t *testing.T) {
	f := newFakeTerminal(true)
	f.exitOnClose = true
	release := make(chan struct{})
	entered := make(chan struct{})
	useFake(t, func(string, []string, []string) (terminal, error) {
		close(entered)
		<-release
		return f, nil
	})
	l := newLifecycle(t)
	result := make(chan error, 1)
	go func() {
		_, err := l.m.Start(t.Context(), "test", false)
		result <- err
	}()
	<-entered
	l.m.shutdown()
	close(release)
	if err := <-result; !errors.Is(err, errQuitting) {
		t.Fatalf("Start error = %v, want errQuitting", err)
	}
	if !slices.Contains(f.callLog(), "close") {
		t.Fatal("the login started during shutdown was not closed")
	}
	if _, err := l.m.Start(t.Context(), "test", false); !errors.Is(err, errQuitting) {
		t.Fatalf("Start after shutdown error = %v, want errQuitting", err)
	}
}

// startFakeAtExit starts a login on f and returns the fake's calls as they
// were when the exit event was sent.
func startFakeAtExit(t *testing.T, f *fakeTerminal) (*lifecycle, func() []string) {
	t.Helper()
	useFake(t, func(string, []string, []string) (terminal, error) { return f, nil })
	l := newLifecycle(t)
	atExit := make(chan []string, 1)
	emit := l.m.emitExit
	l.m.emitExit = func(e Exit) {
		atExit <- f.callLog()
		emit(e)
	}
	info, err := l.m.Start(t.Context(), "test", false)
	if err != nil {
		t.Fatal(err)
	}
	l.info = info
	return l, func() []string { return <-atExit }
}

func TestCancelEndsConptyTreeAfterDrain(t *testing.T) {
	for _, end := range []string{"cancel", "shutdown"} {
		t.Run(end, func(t *testing.T) {
			f := newFakeTerminal(true)
			f.exitOnClose = true
			f.holdOutput = true // A late console child keeps conhost alive.
			l, calls := startFakeAtExit(t, f)
			closingDrainLimit = 50 * time.Millisecond
			if end == "cancel" {
				if err := l.m.Cancel(l.info.ID); err != nil {
					t.Fatal(err)
				}
			} else {
				l.m.shutdown()
			}
			l.untilExit(2 * time.Second)
			got := calls()
			if c, e := indexOf(got, "close"), indexOf(got, "finish:true"); c < 0 || e < 0 || c > e {
				t.Fatalf("calls at exit = %v, want close, then finish:true before the exit event", got)
			}
			if n := len(slices.DeleteFunc(slices.Clone(got), func(c string) bool { return !strings.HasPrefix(c, "finish:") })); n != 1 {
				t.Fatalf("calls at exit = %v, want one finish", got)
			}
		})
	}
}

func TestNormalExitLeavesTheTreeRunning(t *testing.T) {
	for _, closeFirst := range []bool{true, false} {
		t.Run(fmt.Sprintf("closeFirst=%v", closeFirst), func(t *testing.T) {
			f := newFakeTerminal(closeFirst)
			l, calls := startFakeAtExit(t, f)
			f.exitWith(0)
			l.untilExit(2 * time.Second)
			got := calls()
			if !slices.Contains(got, "finish:false") || slices.Contains(got, "finish:true") {
				t.Fatalf("calls at exit = %v, want finish:false only", got)
			}
		})
	}
}

func TestExitReportsAFailedTreeEnd(t *testing.T) {
	f := newFakeTerminal(true)
	f.exitOnClose = true
	f.finishErr = errors.New("end login processes: still starting")
	l := startFake(t, f)
	if err := l.m.Cancel(l.info.ID); err != nil {
		t.Fatal(err)
	}
	_, exit := l.untilExit(2 * time.Second)
	if exit.Code != 1 || exit.Err != "exit status 1; end login processes: still starting" {
		t.Fatalf("exit = %+v, want the login's status and the failed end", exit)
	}
}
