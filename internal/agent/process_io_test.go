package agent

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"runtime"
	"strings"
	"sync"
	"testing"
	"time"
)

// The agent tests re-run this test binary as a synthetic pi child. The mode
// variable selects its behavior; no real pi is started.
const processModeEnv = "BRANDY_AGENT_TEST_PROCESS_MODE"

func TestMain(m *testing.M) {
	if mode := os.Getenv(processModeEnv); mode != "" {
		runProcessFixture(mode)
		return
	}
	os.Exit(m.Run())
}

func runProcessFixture(mode string) {
	switch mode {
	case "respond-exit":
		// Answers one command, emits an event and a diagnostic, and exits
		// at once, before the host has necessarily read any of it.
		id := readCommandID()
		fmt.Fprintf(os.Stdout, `{"type":"response","id":%q,"command":"get_state","success":true}`+"\n", id)
		fmt.Fprintln(os.Stdout, `{"type":"agent_settled"}`)
		fmt.Fprintln(os.Stderr, "diagnostic: last words")
		os.Exit(0)
	case "exit-silent":
		// Reads a command but exits without answering it.
		readCommandID()
		fmt.Fprintln(os.Stderr, "fatal: no answer")
		os.Exit(3)
	case "leave-descendant":
		// Starts a descendant that keeps stdout and stderr open. The parent
		// reports it, lets it write a partial stdout line, and exits.
		self, err := os.Executable()
		if err != nil {
			os.Exit(10)
		}
		ready, signal, err := os.Pipe()
		if err != nil {
			os.Exit(11)
		}
		gc := exec.Command(self)
		gc.Env = append(os.Environ(), processModeEnv+"=descendant")
		gc.Stdout = os.Stdout
		gc.Stderr = os.Stderr
		gc.ExtraFiles = []*os.File{signal}
		goAhead, err := gc.StdinPipe()
		if err != nil {
			os.Exit(12)
		}
		if err := gc.Start(); err != nil {
			os.Exit(13)
		}
		_ = signal.Close()
		fmt.Fprintf(os.Stdout, `{"type":"descendant","pid":%d}`+"\n", gc.Process.Pid)
		fmt.Fprintln(os.Stderr, "diagnostic: parent exiting")
		if _, err := goAhead.Write([]byte{1}); err != nil {
			os.Exit(14)
		}
		if _, err := ready.Read(make([]byte, 1)); err != nil {
			os.Exit(15)
		}
		os.Exit(0)
	case "descendant":
		if _, err := os.Stdin.Read(make([]byte, 1)); err != nil {
			os.Exit(20)
		}
		fmt.Fprint(os.Stdout, `{"type":"cut`)
		signal := os.NewFile(3, "signal")
		_, _ = signal.Write([]byte{1})
		_ = signal.Close()
		// Holds the inherited pipes; the test kills it during cleanup.
		time.Sleep(30 * time.Second)
		os.Exit(0)
	case "no-read":
		// Never reads stdin; the host kills it.
		time.Sleep(time.Minute)
		os.Exit(0)
	default:
		os.Exit(2)
	}
}

func readCommandID() string {
	line, _ := bufio.NewReader(os.Stdin).ReadBytes('\n')
	var cmd struct {
		ID string `json:"id"`
	}
	_ = json.Unmarshal(line, &cmd)
	return cmd.ID
}

type fixtureLog struct {
	mu      sync.Mutex
	entries []string
}

func (l *fixtureLog) add(entry string) {
	l.mu.Lock()
	l.entries = append(l.entries, entry)
	l.mu.Unlock()
}

func (l *fixtureLog) snapshot() []string {
	l.mu.Lock()
	defer l.mu.Unlock()
	return append([]string(nil), l.entries...)
}

type fixtureExit struct {
	err  error
	tail string
}

type fixture struct {
	proc    *process
	log     *fixtureLog
	exited  chan fixtureExit
	records chan []byte
}

func startFixture(t *testing.T, mode string) *fixture {
	t.Helper()
	self, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	f := &fixture{
		log:     &fixtureLog{},
		exited:  make(chan fixtureExit, 1),
		records: make(chan []byte, 16),
	}
	env := append(os.Environ(), processModeEnv+"="+mode, "GORACE="+os.Getenv("GORACE")+" atexit_sleep_ms=0")
	proc, err := startProcess(processOptions{
		executable: self,
		cwd:        t.TempDir(),
		env:        env,
		onRecord: func(raw []byte) {
			f.log.add("record " + string(raw))
			select {
			case f.records <- append([]byte(nil), raw...):
			default:
			}
		},
		onExit: func(err error, tail string) {
			f.log.add("exit")
			f.exited <- fixtureExit{err: err, tail: tail}
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	f.proc = proc
	t.Cleanup(proc.close)
	// Runs before close, so fixtures that ignore stdin EOF do not hold the
	// test for the close grace period.
	t.Cleanup(func() { proc.kill(errors.New("test finished")) })
	return f
}

func (f *fixture) waitExit(t *testing.T, within time.Duration) fixtureExit {
	t.Helper()
	select {
	case ex := <-f.exited:
		return ex
	case <-time.After(within):
		t.Fatalf("no exit report within %s", within)
		return fixtureExit{}
	}
}

func TestResponseAndDiagnosticsSurviveImmediateExit(t *testing.T) {
	for i := range 100 {
		f := startFixture(t, "respond-exit")
		ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
		resp, err := f.proc.call(ctx, map[string]any{"type": "get_state"})
		cancel()
		if err != nil {
			t.Fatalf("run %d: a response written before exit was lost: %v", i, err)
		}
		if !resp.Success || resp.Command != "get_state" {
			t.Fatalf("run %d: response = %+v", i, resp)
		}
		ex := f.waitExit(t, 10*time.Second)
		if ex.err != nil {
			t.Fatalf("run %d: exit error = %v", i, ex.err)
		}
		if !strings.Contains(ex.tail, "diagnostic: last words") {
			t.Fatalf("run %d: stderr tail = %q", i, ex.tail)
		}
		if got := f.log.snapshot(); strings.Join(got, "|") != `record {"type":"agent_settled"}|exit` {
			t.Fatalf("run %d: delivery order = %q", i, got)
		}
	}
}

func TestPendingCallGetsExitErrorWithDiagnostics(t *testing.T) {
	f := startFixture(t, "exit-silent")
	ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
	defer cancel()
	_, err := f.proc.call(ctx, map[string]any{"type": "get_state"})
	if err == nil {
		t.Fatal("an unanswered call must fail when pi exits")
	}
	if !strings.Contains(err.Error(), "pi exited") || !strings.Contains(err.Error(), "fatal: no answer") {
		t.Fatalf("exit error = %q", err)
	}
	ex := f.waitExit(t, 10*time.Second)
	if ex.err == nil || !strings.Contains(ex.tail, "fatal: no answer") {
		t.Fatalf("exit report = %+v", ex)
	}
}

func TestExitIsReportedWhileDescendantHoldsPipes(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("the fixture passes a readiness pipe through ExtraFiles")
	}
	f := startFixture(t, "leave-descendant")
	var pid int
	select {
	case raw := <-f.records:
		var rec struct {
			PID int `json:"pid"`
		}
		if err := json.Unmarshal(raw, &rec); err != nil || rec.PID == 0 {
			t.Fatalf("descendant record = %s", raw)
		}
		pid = rec.PID
	case <-time.After(10 * time.Second):
		t.Fatal("no descendant record")
	}
	t.Cleanup(func() {
		if gc, err := os.FindProcess(pid); err == nil {
			_ = gc.Kill()
			_, _ = gc.Wait()
		}
	})
	ex := f.waitExit(t, readerDrain+5*time.Second)
	if ex.err != nil {
		t.Fatalf("exit error = %v", ex.err)
	}
	if !strings.Contains(ex.tail, "diagnostic: parent exiting") {
		t.Fatalf("stderr tail = %q", ex.tail)
	}
	for _, entry := range f.log.snapshot() {
		if strings.Contains(entry, "malformed") || strings.Contains(entry, "cut") {
			t.Fatalf("a line cut off by exit handling was delivered: %q", f.log.snapshot())
		}
	}
}

// largeCommand is bigger than any OS pipe buffer, so writing it blocks while
// the child does not read.
func largeCommand() map[string]any {
	return map[string]any{"type": "prompt", "message": strings.Repeat("x", 2<<20)}
}

func TestStalledWriteHonorsCancellationAndClosesSession(t *testing.T) {
	f := startFixture(t, "no-read")
	entered := f.watchWrites()
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	result := make(chan error, 1)
	go func() {
		_, err := f.proc.call(ctx, largeCommand())
		result <- err
	}()
	select {
	case <-entered:
	case <-time.After(10 * time.Second):
		t.Fatal("the write never started")
	}
	// The child never reads, so the write is blocked on a full pipe.
	cancel()
	select {
	case err := <-result:
		if !errors.Is(err, errInputStalled) {
			t.Fatalf("stalled write error = %v", err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("a cancelled write stayed blocked")
	}
	ex := f.waitExit(t, 10*time.Second)
	if !errors.Is(ex.err, errInputStalled) {
		t.Fatalf("exit report error = %v, want the stall reason", ex.err)
	}
	// The broken stream rejects later frames instead of queueing them.
	_, err := f.proc.call(t.Context(), map[string]any{"type": "abort"})
	if !errors.Is(err, errInputStalled) {
		t.Fatalf("write after a torn frame = %v", err)
	}
}

func TestExpiredRequestIsNeverSent(t *testing.T) {
	f := startFixture(t, "no-read")
	entered := f.watchWrites()
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	if _, err := f.proc.call(ctx, map[string]any{"type": "abort"}); !errors.Is(err, context.Canceled) {
		t.Fatalf("expired call error = %v", err)
	}
	select {
	case <-entered:
		t.Fatal("an expired request was written")
	default:
	}
}

// enteredWriter reports when the first Write starts.
type enteredWriter struct {
	io.WriteCloser
	once    sync.Once
	entered chan struct{}
}

func (w *enteredWriter) Write(b []byte) (int, error) {
	w.once.Do(func() { close(w.entered) })
	return w.WriteCloser.Write(b)
}

// watchWrites wraps stdin before any command is sent and returns a channel
// closed when the first write starts.
func (f *fixture) watchWrites() <-chan struct{} {
	entered := make(chan struct{})
	f.proc.stdin = &enteredWriter{WriteCloser: f.proc.stdin, entered: entered}
	return entered
}

func TestQueuedWriteHonorsItsOwnDeadline(t *testing.T) {
	f := startFixture(t, "no-read")
	entered := f.watchWrites()

	firstCtx, cancelFirst := context.WithCancel(t.Context())
	defer cancelFirst()
	first := make(chan error, 1)
	go func() {
		_, err := f.proc.call(firstCtx, largeCommand())
		first <- err
	}()
	select {
	case <-entered:
	case <-time.After(10 * time.Second):
		t.Fatal("the first write never started")
	}

	secondCtx, cancelSecond := context.WithTimeout(t.Context(), 100*time.Millisecond)
	defer cancelSecond()
	_, err := f.proc.call(secondCtx, map[string]any{"type": "abort"})
	if !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("queued call error = %v, want its own deadline", err)
	}
	select {
	case err := <-first:
		t.Fatalf("the first write finished early: %v", err)
	default:
	}

	cancelFirst()
	select {
	case err := <-first:
		if !errors.Is(err, errInputStalled) {
			t.Fatalf("cancelled stalled write = %v", err)
		}
	case <-time.After(10 * time.Second):
		t.Fatal("the cancelled write did not return")
	}
	if ex := f.waitExit(t, 10*time.Second); !errors.Is(ex.err, errInputStalled) {
		t.Fatalf("exit report error = %v", ex.err)
	}
}
