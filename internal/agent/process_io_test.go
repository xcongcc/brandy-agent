package agent

import (
	"brandy-agent/internal/pitest"

	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"slices"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"
)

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
		gc := exec.Command(self)
		gc.Env = append(os.Environ(), processModeEnv+"=descendant")
		gc.Stdout = os.Stdout
		gc.Stderr = os.Stderr
		ready, err := readiness(gc)
		if err != nil {
			os.Exit(11)
		}
		goAhead, err := gc.StdinPipe()
		if err != nil {
			os.Exit(12)
		}
		if err := gc.Start(); err != nil {
			os.Exit(13)
		}
		fmt.Fprintf(os.Stdout, `{"type":"descendant","pid":%d}`+"\n", gc.Process.Pid)
		fmt.Fprintln(os.Stderr, "diagnostic: parent exiting")
		if _, err := goAhead.Write([]byte{1}); err != nil {
			os.Exit(14)
		}
		if err := ready(); err != nil {
			os.Exit(15)
		}
		os.Exit(0)
	case "descendant":
		if _, err := os.Stdin.Read(make([]byte, 1)); err != nil {
			os.Exit(20)
		}
		fmt.Fprint(os.Stdout, `{"type":"cut`)
		if err := signalReady(); err != nil {
			os.Exit(21)
		}
		// Holds the inherited pipes; the test kills it during cleanup.
		time.Sleep(30 * time.Second)
		os.Exit(0)
	case "stderr-flood":
		// Floods stderr, including one line far over the diagnostic line
		// limit, before answering. A host that stops reading stderr leaves
		// it blocked in that write.
		in := bufio.NewReader(os.Stdin)
		id := readCommandFrom(in)
		for i := range 500 {
			fmt.Fprintf(os.Stderr, "diagnostic %d\n", i)
		}
		if _, err := os.Stderr.WriteString(strings.Repeat("x", 2<<20) + "\n"); err != nil {
			os.Exit(30)
		}
		fmt.Fprintf(os.Stdout, `{"type":"response","id":%q,"command":"get_state","success":true}`+"\n", id)
		id = readCommandFrom(in)
		fmt.Fprintln(os.Stderr, "last words")
		fmt.Fprintf(os.Stdout, `{"type":"response","id":%q,"command":"get_state","success":true}`+"\n", id)
		_, _ = io.Copy(io.Discard, in)
		os.Exit(0)
	case "stream-exit", "stream-approval-exit":
		// Starts a run and crashes in the middle of its text, after asking
		// for an approval in stream-approval-exit.
		in := bufio.NewReader(os.Stdin)
		fmt.Fprintln(os.Stdout, pitest.HandshakeFrame())
		id := readCommandFrom(in)
		fmt.Fprintf(os.Stdout, `{"type":"response","id":%q,"command":"get_state","success":true,"data":{}}`+"\n", id)
		id = readCommandFrom(in)
		fmt.Fprintf(os.Stdout, `{"type":"response","id":%q,"command":"prompt","success":true,"data":{"disposition":"started"}}`+"\n", id)
		fmt.Fprintln(os.Stdout, `{"type":"agent_start"}`)
		for _, delta := range streamExitDeltas {
			fmt.Fprintf(os.Stdout, `{"type":"message_update","assistantMessageEvent":{"type":"text_delta","contentIndex":0,"delta":%q}}`+"\n", delta)
		}
		if mode == "stream-approval-exit" {
			fmt.Fprintln(os.Stdout, streamApproval)
		}
		fmt.Fprintln(os.Stderr, "crash")
		os.Exit(3)
	case "flood-or-text":
		// Behaves by prompt: "flood" streams floodDeltas as tool-call
		// arguments, asks for an approval, and then waits for an answer that
		// never comes; anything else streams streamExitDeltas as text and
		// settles.
		in := bufio.NewReader(os.Stdin)
		fmt.Fprintln(os.Stdout, pitest.HandshakeFrame())
		id := readCommandFrom(in)
		fmt.Fprintf(os.Stdout, `{"type":"response","id":%q,"command":"get_state","success":true,"data":{}}`+"\n", id)
		line, _ := in.ReadBytes('\n')
		var prompt struct {
			ID      string `json:"id"`
			Message string `json:"message"`
		}
		_ = json.Unmarshal(line, &prompt)
		out := bufio.NewWriter(os.Stdout)
		fmt.Fprintf(out, `{"type":"response","id":%q,"command":"prompt","success":true,"data":{"disposition":"started"}}`+"\n", prompt.ID)
		fmt.Fprintln(out, `{"type":"agent_start"}`)
		if prompt.Message == "flood" {
			fmt.Fprintln(out, `{"type":"message_update","usage":{"output":0},"assistantMessageEvent":{"type":"toolcall_start","contentIndex":0,"id":"t1","toolName":"write"}}`)
			for i, delta := range floodDeltas() {
				fmt.Fprintf(out, `{"type":"message_update","usage":{"output":%d},"assistantMessageEvent":{"type":"toolcall_delta","contentIndex":0,"delta":%q}}`+"\n", i, delta)
			}
			fmt.Fprintln(out, streamApproval)
		} else {
			for _, delta := range streamExitDeltas {
				fmt.Fprintf(out, `{"type":"message_update","assistantMessageEvent":{"type":"text_delta","contentIndex":0,"delta":%q}}`+"\n", delta)
			}
			fmt.Fprintln(out, `{"type":"agent_settled","aborted":false}`)
		}
		if err := out.Flush(); err != nil {
			os.Exit(50)
		}
		_, _ = io.Copy(io.Discard, in)
		os.Exit(0)
	case "frames-respond":
		// Writes a status and a record, then the response, then another
		// status, and waits for stdin to close.
		in := bufio.NewReader(os.Stdin)
		id := readCommandFrom(in)
		fmt.Fprintln(os.Stdout, `{"type":"extension_ui_request","id":"u1","method":"setStatus","statusKey":"k","statusText":"before"}`)
		fmt.Fprintln(os.Stdout, `{"type":"agent_settled"}`)
		fmt.Fprintf(os.Stdout, `{"type":"response","id":%q,"command":"get_state","success":true,"data":{}}`+"\n", id)
		fmt.Fprintln(os.Stdout, `{"type":"extension_ui_request","id":"u2","method":"setStatus","statusKey":"k","statusText":"after"}`)
		_, _ = io.Copy(io.Discard, in)
		os.Exit(0)
	case "oversize":
		// Writes one record a byte over oversizeLimit, then a valid record,
		// then answers the command.
		id := readCommandID()
		if _, err := os.Stdout.WriteString(strings.Repeat("x", oversizeLimit+1) + "\n"); err != nil {
			os.Exit(40)
		}
		fmt.Fprintln(os.Stdout, `{"type":"agent_settled"}`)
		fmt.Fprintf(os.Stdout, `{"type":"response","id":%q,"command":"get_state","success":true}`+"\n", id)
		_, _ = io.Copy(io.Discard, os.Stdin)
		os.Exit(0)
	case "no-read":
		// Never reads stdin; the host kills it.
		time.Sleep(time.Minute)
		os.Exit(0)
	default:
		os.Exit(2)
	}
}

// oversizeLimit is the record limit the oversize fixture runs against.
const oversizeLimit = 1 << 20

// streamExitDeltas is the text the stream-exit fixture writes before it
// crashes.
var streamExitDeltas = []string{"one ", "two ", "three"}

// streamApproval is the approval request the fixtures write after their
// deltas.
const streamApproval = `{"type":"extension_ui_request","id":"a1","method":"confirm","title":"Allow?","message":"write"}`

// floodDeltas are the tool-call argument deltas of the flood-or-text
// fixture's "flood" prompt.
func floodDeltas() []string {
	deltas := make([]string, 5000)
	for i := range deltas {
		deltas[i] = strconv.Itoa(i) + ","
	}
	return deltas
}

func readCommandID() string {
	return readCommandFrom(bufio.NewReader(os.Stdin))
}

// readCommandFrom reads one command frame and returns its id. Fixtures that
// read several commands keep one reader so no buffered input is lost.
func readCommandFrom(in *bufio.Reader) string {
	line, _ := in.ReadBytes('\n')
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
	exitRan chan struct{}
	records chan []byte
}

func startFixture(t *testing.T, mode string, options ...func(*processOptions)) *fixture {
	t.Helper()
	self, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	f := &fixture{
		log:     &fixtureLog{},
		exited:  make(chan fixtureExit, 1),
		exitRan: make(chan struct{}),
		records: make(chan []byte, 16),
	}
	env := append(os.Environ(), processModeEnv+"="+mode, "GORACE="+os.Getenv("GORACE")+" atexit_sleep_ms=0")
	opts := processOptions{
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
			close(f.exitRan)
		},
	}
	for _, option := range options {
		option(&opts)
	}
	proc, err := startProcess(opts)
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

func TestStalledWriteClosesSessionAtItsDeadline(t *testing.T) {
	f := startFixture(t, "no-read")
	entered := f.watchWrites()
	command := largeCommand()
	command["_timeout"] = 300 * time.Millisecond
	// The child never reads, so the write blocks on a full pipe until the
	// command's deadline. The deadline starts after the frame is encoded, so
	// the 300 ms covers only waiting for the slot and the write, not encoding
	// 2 MiB on a busy machine (#148).
	_, err := f.proc.call(t.Context(), command)
	if !errors.Is(err, errInputStalled) {
		t.Fatalf("stalled write error = %v", err)
	}
	select {
	case <-entered:
	case <-time.After(10 * time.Second):
		t.Fatal("the write never started")
	}
	ex := f.waitExit(t, 10*time.Second)
	if !errors.Is(ex.err, errInputStalled) {
		t.Fatalf("exit report error = %v, want the stall reason", ex.err)
	}
	// The broken stream rejects later frames instead of queueing them.
	_, err = f.proc.call(t.Context(), map[string]any{"type": "abort"})
	if !errors.Is(err, errInputStalled) {
		t.Fatalf("write after a torn frame = %v", err)
	}
	// The torn write's goroutine returned once the kill broke the pipe.
	waitProcessGone(t, f.proc, f.exitRan)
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
	f.proc.kill(errors.New("test finished"))
	waitProcessGone(t, f.proc, f.exitRan)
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

	// The first command's deadline is the stall deadline under test; the
	// queued call's own deadline is shorter, so it ends first.
	const firstTimeout = 2 * time.Second
	firstCtx, cancelFirst := context.WithCancel(t.Context())
	defer cancelFirst()
	command := largeCommand()
	command["_timeout"] = firstTimeout
	// call sets its deadline after this, once the frame is encoded, so the
	// stall cannot come earlier and the encoding of the large frame does not
	// spend the window the queued call runs in (#148).
	stallNotBefore := time.Now().Add(firstTimeout)
	first := make(chan error, 1)
	go func() {
		_, err := f.proc.call(firstCtx, command)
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

	// Cancelling stops the caller waiting but leaves the frame in flight.
	cancelFirst()
	select {
	case err := <-first:
		if !errors.Is(err, context.Canceled) {
			t.Fatalf("cancelled write = %v, want context.Canceled", err)
		}
	case <-time.After(10 * time.Second):
		t.Fatal("the cancelled write did not return")
	}
	// The child still never reads, so the frame stalls and pi is killed at
	// the first command's deadline, not at the cancel.
	ex := f.waitExit(t, 10*time.Second)
	if !errors.Is(ex.err, errInputStalled) {
		t.Fatalf("exit report error = %v", ex.err)
	}
	if time.Now().Before(stallNotBefore) {
		t.Fatal("pi was killed before the stalled command's deadline")
	}
	if _, err := f.proc.call(t.Context(), map[string]any{"type": "abort"}); !errors.Is(err, errInputStalled) {
		t.Fatalf("write after a torn frame = %v", err)
	}
	waitProcessGone(t, f.proc, f.exitRan)
}

// blockingValue encodes as a JSON string only after the test releases it,
// standing in for an encoding slower than the command's deadline.
type blockingValue struct {
	started chan struct{}
	release chan struct{}
	once    sync.Once
}

func newBlockingValue(t *testing.T) *blockingValue {
	t.Helper()
	v := &blockingValue{started: make(chan struct{}), release: make(chan struct{})}
	t.Cleanup(v.open)
	return v
}

func (v *blockingValue) open() { v.once.Do(func() { close(v.release) }) }

func (v *blockingValue) MarshalJSON() ([]byte, error) {
	close(v.started)
	<-v.release
	return []byte(`"slow"`), nil
}

// holdEncodingPast waits for v's encoding to start, keeps it blocked until
// longer than timeout has passed, and then lets it finish.
func holdEncodingPast(t *testing.T, v *blockingValue, timeout time.Duration) {
	t.Helper()
	select {
	case <-v.started:
	case <-time.After(10 * time.Second):
		t.Fatal("encoding never started")
	}
	// A deliberate wait, not an ordering sleep: a deadline started before
	// encoding would have passed by now.
	past, cancel := context.WithTimeout(t.Context(), 2*timeout)
	defer cancel()
	<-past.Done()
	v.open()
}

func TestCommandDeadlineStartsAfterEncoding(t *testing.T) {
	f := startFixture(t, "no-read")
	entered := f.watchWrites()
	value := newBlockingValue(t)
	const timeout = 500 * time.Millisecond
	result := make(chan error, 1)
	go func() {
		_, err := f.proc.call(t.Context(), map[string]any{"type": "prompt", "message": value, "_timeout": timeout})
		result <- err
	}()
	holdEncodingPast(t, value, timeout)
	select {
	case <-entered:
	case <-time.After(10 * time.Second):
		t.Fatal("a frame whose encoding outlasted the timeout was never written")
	}
	// The child never answers, so the call ends at its own deadline, which
	// names the command and still matches context.DeadlineExceeded.
	err := waitResult(t, "the call", result)
	if !errors.Is(err, context.DeadlineExceeded) || err.Error() != "pi prompt timed out after 500ms: context deadline exceeded" {
		t.Fatalf("call error = %v", err)
	}
	f.proc.kill(errors.New("test finished"))
	waitProcessGone(t, f.proc, f.exitRan)
}

func TestStallKillReportsStallToWriter(t *testing.T) {
	f := startFixture(t, "no-read")
	entered := f.watchWrites()
	command := largeCommand()
	// Far past the test: the kill below stands in for the stall timer.
	command["_timeout"] = time.Minute
	result := make(chan error, 1)
	go func() {
		_, err := f.proc.call(t.Context(), command)
		result <- err
	}()
	select {
	case <-entered:
	case <-time.After(10 * time.Second):
		t.Fatal("the write never started")
	}
	// The kill the stall timer makes, so the timer acting before the
	// caller's deadline is reproduced: the blocked write then fails with a
	// broken pipe, which must still be reported as the stall.
	f.proc.kill(errInputStalled)
	if err := waitResult(t, "the stalled call", result); !errors.Is(err, errInputStalled) {
		t.Fatalf("stalled call error = %v, want the stall reason", err)
	}
	ex := f.waitExit(t, 10*time.Second)
	if !errors.Is(ex.err, errInputStalled) {
		t.Fatalf("exit report error = %v, want the stall reason", ex.err)
	}
	waitProcessGone(t, f.proc, f.exitRan)
}

func TestOversizedRecordIsSkipped(t *testing.T) {
	m := &Manager{}
	f := startFixture(t, "oversize", func(o *processOptions) {
		o.recordLimit = oversizeLimit
		o.onDiagnostic = m.diagnostics.record
	})
	ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
	defer cancel()
	if _, err := f.proc.call(ctx, map[string]any{"type": "get_state"}); err != nil {
		t.Fatalf("call after an oversized record: %v", err)
	}
	// The reader delivers records before it dispatches the response that
	// follows them, so both are logged by now.
	want := []string{
		`record {"type":"error","error":"pi record exceeded limit"}`,
		`record {"type":"agent_settled"}`,
	}
	if got := f.log.snapshot(); !slices.Equal(got, want) {
		t.Fatalf("delivered = %.200q, want %q", got, want)
	}
	if got := RuntimeDiagnostics(m); !slices.Equal(got, []RuntimeDiagnostic{DiagnosticOversizedRecord}) {
		t.Fatalf("diagnostics = %v, want oversized_record", got)
	}
	f.proc.close()
	waitProcessGone(t, f.proc, f.exitRan)
}

func TestStderrFloodDoesNotStallPi(t *testing.T) {
	f := startFixture(t, "stderr-flood")
	for i := range 2 {
		ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
		_, err := f.proc.call(ctx, map[string]any{"type": "get_state"})
		cancel()
		if err != nil {
			t.Fatalf("call %d after a stderr flood: %v", i+1, err)
		}
	}
	f.proc.close()
	select {
	case <-f.proc.done:
	case <-time.After(10 * time.Second):
		t.Fatal("pi did not exit after close")
	}
	tail := f.proc.StderrTail()
	lines := strings.Split(tail, "\n")
	if len(lines) > stderrLines {
		t.Fatalf("tail has %d lines, over %d", len(lines), stderrLines)
	}
	if !slices.Contains(lines, stderrTooLong) {
		t.Fatalf("tail has no %q marker for the long line", stderrTooLong)
	}
	if lines[len(lines)-1] != "last words" {
		t.Fatalf("tail ends with %q, want the last diagnostic", lines[len(lines)-1])
	}
	for i, line := range lines {
		if len(line) > stderrLineBytes {
			t.Fatalf("tail line %d has %d bytes, over %d", i, len(line), stderrLineBytes)
		}
	}
}

func TestMidStreamExitReportsInOrder(t *testing.T) {
	t.Run("text then exit", func(t *testing.T) { checkMidStreamExit(t, "stream-exit") })
	// The page shows the approval only after all text before it, and the
	// exit after the approval.
	t.Run("text then approval then exit", func(t *testing.T) { checkMidStreamExit(t, "stream-approval-exit") })
}

func checkMidStreamExit(t *testing.T, mode string) {
	self, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	t.Setenv(processModeEnv, mode)
	t.Setenv("GORACE", "atexit_sleep_ms=0")
	events := make(chan Event, 256)
	m := newTestManager(t, nil, fixedExecutable(self), func(ev Event) { events <- ev })
	t.Cleanup(m.shutdown)
	ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
	defer cancel()
	info, err := m.Start(ctx, StartRequest{Cwd: workDir(t, m)})
	if err != nil {
		t.Fatal(err)
	}
	m.mu.Lock()
	proc := m.sessions[info.ID].proc
	m.mu.Unlock()
	res, err := m.Prompt(ctx, PromptRequest{SessionID: info.ID, Message: "hi"})
	if err != nil || res.Disposition != "started" {
		t.Fatalf("prompt = %+v, %v", res, err)
	}

	var got []Event
	for exited := false; !exited; {
		select {
		case ev := <-events:
			got = append(got, ev)
			exited = ev.SessionID == info.ID && ev.Kind == "status" && ev.Status == "exited"
		case <-time.After(10 * time.Second):
			t.Fatalf("no exited status; events so far: %+v", got)
		}
	}
	if m.info(info.ID).ID != "" {
		t.Fatal("the crashed session is still registered")
	}
	if n := RunningCount(m); n != 0 {
		t.Fatalf("RunningCount = %d after the crash", n)
	}
	for name, ch := range map[string]chan struct{}{"done": proc.done, "stdout": proc.stdoutDone, "stderr": proc.stderrDone} {
		select {
		case <-ch:
		case <-time.After(10 * time.Second):
			t.Fatalf("%s did not finish after the exit", name)
		}
	}
	// shutdown flushes pending deltas before Close returns, so a delta held
	// back past `exited` shows up in the drain below.
	m.shutdown()
	for drained := false; !drained; {
		select {
		case ev := <-events:
			got = append(got, ev)
		default:
			drained = true
		}
	}

	var statuses []string
	var text strings.Builder
	agentStart, firstText, lastText, approval, exitedAt := -1, -1, -1, -1, -1
	for i, ev := range got {
		if ev.SessionID != info.ID {
			continue
		}
		if exitedAt >= 0 {
			t.Fatalf("event after exited: %+v (all events: %+v)", ev, got)
		}
		switch ev.Kind {
		case "status":
			statuses = append(statuses, ev.Status)
			if ev.Status == "exited" {
				exitedAt = i
				if !strings.Contains(ev.Error, "exit status 3") || !strings.Contains(ev.Error, "crash") {
					t.Fatalf("exited error = %q", ev.Error)
				}
			}
		case "event":
			if string(ev.Raw) == `{"type":"agent_start"}` {
				agentStart = i
			}
			if strings.Contains(string(ev.Raw), `"type":"response"`) {
				t.Fatalf("a response was emitted as an event: %s", ev.Raw)
			}
		case "text":
			if firstText < 0 {
				firstText = i
			}
			lastText = i
			text.WriteString(ev.Delta)
		case "extension-ui":
			if string(ev.Raw) != streamApproval || approval >= 0 {
				t.Fatalf("unexpected extension UI event: %+v", ev)
			}
			approval = i
		}
	}
	if !slices.Equal(statuses, []string{"starting", "ready", "exited"}) {
		t.Fatalf("statuses = %v", statuses)
	}
	if agentStart < 0 || firstText < agentStart {
		t.Fatalf("agent_start at %d, first text at %d: %+v", agentStart, firstText, got)
	}
	if want := strings.Join(streamExitDeltas, ""); text.String() != want {
		t.Fatalf("text = %q, want %q", text.String(), want)
	}
	if mode == "stream-approval-exit" && (approval < lastText || approval > exitedAt) {
		t.Fatalf("approval at %d, last text at %d, exited at %d: %+v", approval, lastText, exitedAt, got)
	}
	if mode == "stream-exit" && approval >= 0 {
		t.Fatalf("approval without a request: %+v", got)
	}
}

// A session stalled on an approval, after flooding tool-call arguments,
// holds up no other session: B runs to the end while A still waits. A's
// argument deltas join back to what it wrote, and its approval comes after
// all of them.
func TestStalledSessionDoesNotHoldAnother(t *testing.T) {
	self, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	t.Setenv(processModeEnv, "flood-or-text")
	t.Setenv("GORACE", "atexit_sleep_ms=0")
	events := make(chan Event, 8192)
	m := newTestManager(t, nil, fixedExecutable(self), func(ev Event) { events <- ev })
	t.Cleanup(m.shutdown)
	ctx, cancel := context.WithTimeout(t.Context(), 30*time.Second)
	defer cancel()
	start := func(prompt string) string {
		t.Helper()
		info, err := m.Start(ctx, StartRequest{Cwd: workDir(t, m)})
		if err != nil {
			t.Fatal(err)
		}
		res, err := m.Prompt(ctx, PromptRequest{SessionID: info.ID, Message: prompt})
		if err != nil || res.Disposition != "started" {
			t.Fatalf("prompt = %+v, %v", res, err)
		}
		return info.ID
	}
	var got []Event
	waitFor := func(what string, pred func(Event) bool) {
		t.Helper()
		for {
			select {
			case ev := <-events:
				got = append(got, ev)
				if pred(ev) {
					return
				}
			case <-ctx.Done():
				t.Fatalf("no %s; events so far: %d", what, len(got))
			}
		}
	}

	a := start("flood")
	waitFor("approval from A", func(ev Event) bool { return ev.SessionID == a && ev.Kind == "extension-ui" })
	b := start("hi")
	waitFor("agent_settled from B", func(ev Event) bool {
		return ev.SessionID == b && ev.Kind == "event" && strings.Contains(string(ev.Raw), `"agent_settled"`)
	})
	if m.info(a).ID == "" {
		t.Fatal("A is no longer running")
	}

	var args, text strings.Builder
	lastDelta, approval := -1, -1
	for i, ev := range got {
		switch {
		case ev.SessionID == b && ev.Kind == "text":
			text.WriteString(ev.Delta)
		case ev.SessionID != a:
		case ev.Kind == "status" && ev.Status == "exited":
			t.Fatalf("A exited: %+v", ev)
		case ev.Kind == "extension-ui":
			approval = i
		case ev.Kind == "event" && strings.Contains(string(ev.Raw), `"toolcall_delta"`):
			var rec struct {
				AssistantMessageEvent struct {
					Delta string `json:"delta"`
				} `json:"assistantMessageEvent"`
			}
			if err := json.Unmarshal(ev.Raw, &rec); err != nil {
				t.Fatal(err)
			}
			args.WriteString(rec.AssistantMessageEvent.Delta)
			lastDelta = i
		}
	}
	if want := strings.Join(floodDeltas(), ""); args.String() != want {
		t.Fatalf("A's arguments joined to %d bytes, want %d", args.Len(), len(want))
	}
	if approval < lastDelta {
		t.Fatalf("A's approval at %d, before its delta at %d", approval, lastDelta)
	}
	if want := strings.Join(streamExitDeltas, ""); text.String() != want {
		t.Fatalf("B's text = %q, want %q", text.String(), want)
	}
}

// onResponse runs in the reader after every frame that preceded the
// response and before the waiting call receives it, which is what seals the
// bridge handshake at pi's first response.
func TestOnResponseRunsBetweenEarlierFramesAndTheCaller(t *testing.T) {
	returned, responded := make(chan struct{}), make(chan struct{})
	var seen []string
	callReturnedFirst := false
	var f *fixture
	f = startFixture(t, "frames-respond", func(opts *processOptions) {
		opts.onUI = func(raw []byte) {
			var req struct {
				StatusText string `json:"statusText"`
			}
			_ = json.Unmarshal(raw, &req)
			f.log.add("ui " + req.StatusText)
		}
		opts.onResponse = func() {
			seen = f.log.snapshot()
			// The caller is blocked until onResponse returns, so it
			// cannot have returned within this wait.
			select {
			case <-returned:
				callReturnedFirst = true
			case <-time.After(200 * time.Millisecond):
			}
			close(responded)
		}
	})
	ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
	defer cancel()
	if _, err := f.proc.call(ctx, map[string]any{"type": "get_state"}); err != nil {
		t.Fatal(err)
	}
	close(returned)
	<-responded
	if callReturnedFirst {
		t.Fatal("the call received its response before onResponse ran")
	}
	if got := strings.Join(seen, "|"); got != `ui before|record {"type":"agent_settled"}` {
		t.Fatalf("onResponse saw %q", got)
	}
}
