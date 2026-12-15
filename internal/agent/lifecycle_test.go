package agent

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"brandy-agent/internal/piinfo"
	"brandy-agent/internal/pitest"
)

// These tests drive Manager through each phase of a pi session with the
// scripted fake pi (internal/pitest). They wait on events and channels only;
// every time bound is a failure guard, except the deadlines that are the
// behavior under test, which target a fake that never answers in time.

// startSession starts a new session with a known id and returns its process
// with the exit callback watched.
func startSession(t *testing.T, m *Manager, id string) (*process, <-chan struct{}) {
	t.Helper()
	ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
	defer cancel()
	if _, err := m.Start(ctx, StartRequest{ID: id, Cwd: workDir(t, m)}); err != nil {
		t.Fatalf("Start %s: %v", id, err)
	}
	p := sessionProcess(t, m, id)
	return p, watchExit(t, p)
}

// silentPi reports that it read get_state and never answers it, so a test
// can act while Start awaits that response.
var silentPi = []pitest.Rule{pitest.On("get_state", pitest.Emit(stateSeen), pitest.NoReply())}

const stateSeen = `{"type":"get_state_seen"}`

// startAsync runs Start in the background, waits until the session is
// registered and reported as starting, and watches its exit callback.
func startAsync(t *testing.T, ctx context.Context, m *Manager, log *eventLog, req StartRequest) (string, *process, <-chan struct{}, <-chan error) {
	t.Helper()
	result := make(chan error, 1)
	go func() {
		_, err := m.Start(ctx, req)
		result <- err
	}()
	// The session is registered before starting is pushed.
	_, ev := log.waitFor(t, "starting status", func(ev Event) bool {
		return ev.Kind == "status" && ev.Status == "starting" && (req.ID == "" || ev.SessionID == req.ID)
	})
	p := sessionProcess(t, m, ev.SessionID)
	return ev.SessionID, p, watchExit(t, p), result
}

func waitResult(t *testing.T, what string, ch <-chan error) error {
	t.Helper()
	select {
	case err := <-ch:
		return err
	case <-time.After(10 * time.Second):
		t.Fatalf("%s did not return within 10s", what)
		return nil
	}
}

func countStatus(statuses []string, status string) int {
	n := 0
	for _, s := range statuses {
		if s == status {
			n++
		}
	}
	return n
}

// eventsAfter returns the events for id after index i.
func eventsAfter(log *eventLog, id string, i int) []Event {
	var out []Event
	for _, ev := range log.snapshot()[i+1:] {
		if ev.SessionID == id {
			out = append(out, ev)
		}
	}
	return out
}

func TestStartFailsWhenPiNeverAnswers(t *testing.T) {
	m, log := newFakeManager(t, pitest.Script{Sequence: []pitest.Program{{
		Rules: silentPi,
		OnEOF: []pitest.Step{pitest.Marker("exited")},
	}}})
	cwd := workDir(t, m)
	// Stands for the caller's deadline; the test fires it once the exit
	// callback is watched, so machine speed cannot change the outcome.
	ctx, expire := context.WithCancelCause(t.Context())
	defer expire(nil)
	id, p, exitRan, result := startAsync(t, ctx, m, log, StartRequest{ID: "silent", Cwd: cwd})
	// Expire while Start awaits the get_state response.
	log.waitFor(t, "get_state read", isRecord(id, stateSeen))
	expire(context.DeadlineExceeded)
	if err := waitResult(t, "Start", result); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("Start error = %v, want the deadline", err)
	}
	if m.info(id).ID != "" {
		t.Fatal("a failed start left a registered session")
	}
	// Start closed stdin, so the fake ended in order rather than by a kill.
	if !fileExists(t, filepath.Join(cwd, "exited")) {
		t.Fatal("the fake pi was not closed through stdin EOF")
	}
	waitProcessGone(t, p, exitRan)
	log.settle(t, m)
	// Start returns the failure itself; it removes the session before it
	// closes pi, so the exit is never reported as exited.
	if got := RuntimeDiagnostics(m); len(got) != 0 {
		t.Fatalf("intentional cleanup diagnostics = %v", got)
	}
	if statuses := log.statuses(id); !slices.Equal(statuses, []string{"starting"}) {
		t.Fatalf("statuses = %v, want only starting", statuses)
	}
}

func TestCallTimeoutKeepsSessionAndDropsLateResponse(t *testing.T) {
	m, log := newFakeManager(t, pitest.Script{Sequence: []pitest.Program{{Rules: []pitest.Rule{
		pitest.On("get_state", pitest.Reply(`{}`)),
		pitest.OnNth("get_commands", 1, pitest.ReplyLate(`{"which":"stale"}`)),
		pitest.OnNth("get_commands", 2, pitest.Reply(`{"which":"fresh"}`)),
	}}}})
	p, _ := startSession(t, m, "late")

	// The fake answers the first call only after the next command, so the
	// short deadline always expires first.
	ctx, cancel := context.WithTimeout(t.Context(), 200*time.Millisecond)
	_, err := m.GetCommands(ctx, "late")
	cancel()
	if !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("first call error = %v, want its deadline", err)
	}
	if n := pendingCount(p); n != 0 {
		t.Fatalf("%d pending calls after a timeout", n)
	}
	got, err := m.GetCommands(t.Context(), "late")
	if err != nil {
		t.Fatalf("second call: %v", err)
	}
	if string(got) != `{"which":"fresh"}` {
		t.Fatalf("second call = %s, want its own answer", got)
	}
	if m.info("late").ID != "late" {
		t.Fatal("a timed-out call dropped the session")
	}
	// The stale response was read before the fresh one; settle so anything
	// it produced has been emitted.
	log.settle(t, m)
	for _, raw := range log.records("late") {
		if strings.Contains(raw, `"type":"response"`) {
			t.Fatalf("a stale response was emitted as an event: %s", raw)
		}
	}
}

func TestHungPiIgnoringEOFIsKilledOnClose(t *testing.T) {
	m, log := newFakeManager(t, pitest.Script{Sequence: []pitest.Program{{
		Rules:     []pitest.Rule{pitest.On("get_state", pitest.Reply(`{}`))},
		IgnoreEOF: true,
	}}})
	p, exitRan := startSession(t, m, "hung")
	closed := make(chan error, 1)
	go func() {
		m.Close("hung")
		closed <- nil
	}()
	select {
	case <-closed:
	case <-time.After(closeGrace + 5*time.Second):
		t.Fatal("Close did not return after the grace period")
	}
	waitProcessGone(t, p, exitRan)
	if m.info("hung").ID != "" {
		t.Fatal("the closed session is still registered")
	}
	log.settle(t, m)
	if got := RuntimeDiagnostics(m); len(got) != 0 {
		t.Fatalf("intentional cleanup diagnostics = %v", got)
	}
	if n := countStatus(log.statuses("hung"), "exited"); n != 0 {
		t.Fatalf("a user close reported %d exited statuses", n)
	}
}

func TestExitWhileCallPendingReturnsExitError(t *testing.T) {
	m, log := newFakeManager(t, pitest.Script{Sequence: []pitest.Program{{Rules: []pitest.Rule{
		pitest.On("get_state", pitest.Reply(`{}`)),
		pitest.On("get_tree", pitest.Stderr("boom"), pitest.ExitWith(4)),
	}}}})
	p, exitRan := startSession(t, m, "crash")
	_, err := m.GetTree(t.Context(), "crash")
	if err == nil || !strings.Contains(err.Error(), "pi exited") || !strings.Contains(err.Error(), "boom") {
		t.Fatalf("GetTree error = %v, want the exit with its diagnostics", err)
	}
	if n := pendingCount(p); n != 0 {
		t.Fatalf("%d pending calls after the exit", n)
	}
	waitProcessGone(t, p, exitRan)
	log.settle(t, m)
	if n := countStatus(log.statuses("crash"), "exited"); n != 1 {
		t.Fatalf("%d exited statuses, want 1", n)
	}
	if got := RuntimeDiagnostics(m); !slices.Equal(got, []RuntimeDiagnostic{DiagnosticUnexpectedExit}) {
		t.Fatalf("exit diagnostics = %v", got)
	}
	if m.info("crash").ID != "" {
		t.Fatal("the exited session is still registered")
	}
}

func TestMalformedFramesAreReportedAndStreamContinues(t *testing.T) {
	m, log := newFakeManager(t, pitest.Script{Sequence: []pitest.Program{{Rules: []pitest.Rule{
		pitest.On("get_state", pitest.Reply(`{}`)),
		pitest.On("get_commands",
			pitest.Step{Malformed: true},
			pitest.Step{BadResponse: true},
			pitest.Emit(`{"type":"agent_settled"}`),
			pitest.Reply(`{"commands":[]}`)),
	}}}})
	startSession(t, m, "garbled")
	if _, err := m.GetCommands(t.Context(), "garbled"); err != nil {
		t.Fatalf("GetCommands after malformed frames: %v", err)
	}
	log.waitFor(t, "agent_settled", isRecord("garbled", `{"type":"agent_settled"}`))
	want := []string{
		`{"type":"error","error":"malformed pi record"}`,
		`{"type":"error","error":"malformed pi response"}`,
		`{"type":"agent_settled"}`,
	}
	if got := log.records("garbled"); !slices.Equal(got, want) {
		t.Fatalf("records = %q, want %q", got, want)
	}
	if _, err := m.fetchState(t.Context(), "garbled", commandTimeout); err != nil {
		t.Fatalf("the session should stay usable: %v", err)
	}
}

func TestReopenAfterExit(t *testing.T) {
	m, log := newFakeManager(t, pitest.Script{Sequence: []pitest.Program{
		{Rules: []pitest.Rule{
			pitest.On("get_state", pitest.Reply(`{}`)),
			pitest.On("prompt", pitest.Marker("exited-0"), pitest.ExitWith(1)),
		}},
		{
			Startup: []pitest.Step{pitest.MarkIfMissing("exited-0", "overlap")},
			Rules:   []pitest.Rule{pitest.On("get_state", pitest.Reply(`{}`))},
		},
	}})
	cwd := workDir(t, m)
	path := writeSessionFile(t, cwd)
	first, err := m.Start(t.Context(), StartRequest{Path: path})
	if err != nil {
		t.Fatalf("first Start: %v", err)
	}
	p := sessionProcess(t, m, first.ID)
	exitRan := watchExit(t, p)
	if _, err := m.Prompt(t.Context(), PromptRequest{SessionID: first.ID, Message: "hi"}); err == nil {
		t.Fatal("a prompt that made pi exit succeeded")
	}
	exitedAt, _ := log.waitFor(t, "exited status", isStatus(first.ID, "exited"))
	waitProcessGone(t, p, exitRan)
	if m.info(first.ID).ID != "" {
		t.Fatal("the exited session is still registered")
	}

	second, err := m.Start(t.Context(), StartRequest{Path: path})
	if err != nil {
		t.Fatalf("second Start: %v", err)
	}
	if second.ID == first.ID || m.info(second.ID).ID != second.ID {
		t.Fatalf("second session = %+v, first id %s", second, first.ID)
	}
	if fileExists(t, filepath.Join(cwd, "overlap")) {
		t.Fatal("the second pi started while the first was still running")
	}
	log.settle(t, m)
	if after := eventsAfter(log, first.ID, exitedAt); len(after) != 0 {
		t.Fatalf("events for the exited session after exited: %+v", after)
	}
}

func TestReopenAfterClose(t *testing.T) {
	m, _ := newFakeManager(t, pitest.Script{Sequence: []pitest.Program{
		{Rules: []pitest.Rule{pitest.On("get_state", pitest.Reply(`{}`))}, OnEOF: []pitest.Step{pitest.Marker("exited-0")}},
		{
			Startup: []pitest.Step{pitest.MarkIfMissing("exited-0", "overlap")},
			Rules:   []pitest.Rule{pitest.On("get_state", pitest.Reply(`{}`))},
		},
	}})
	cwd := workDir(t, m)
	path := writeSessionFile(t, cwd)
	first, err := m.Start(t.Context(), StartRequest{Path: path})
	if err != nil {
		t.Fatalf("first Start: %v", err)
	}
	p := sessionProcess(t, m, first.ID)
	exitRan := watchExit(t, p)
	m.Close(first.ID)
	second, err := m.Start(t.Context(), StartRequest{Path: path})
	if err != nil {
		t.Fatalf("second Start: %v", err)
	}
	if second.ID == first.ID || m.info(second.ID).ID != second.ID || m.info(first.ID).ID != "" {
		t.Fatalf("sessions after reopen: first %s, second %+v", first.ID, second)
	}
	if fileExists(t, filepath.Join(cwd, "overlap")) {
		t.Fatal("the second pi started before the first had exited")
	}
	waitProcessGone(t, p, exitRan)
}

func TestAbortDuringStart(t *testing.T) {
	for _, tc := range []struct {
		name  string
		abort func(m *Manager, cancel context.CancelFunc, id, path string)
	}{
		{"cancel", func(_ *Manager, cancel context.CancelFunc, _, _ string) { cancel() }},
		{"close", func(m *Manager, _ context.CancelFunc, id, _ string) { m.Close(id) }},
		{"close by file", func(m *Manager, _ context.CancelFunc, _, path string) { CloseByFile(m, path) }},
		{"shutdown", func(m *Manager, _ context.CancelFunc, _, _ string) { m.shutdown() }},
	} {
		t.Run(tc.name, func(t *testing.T) {
			m, log := newFakeManager(t, pitest.Script{Sequence: []pitest.Program{{
				Rules: silentPi,
			}}})
			cwd := workDir(t, m)
			path := writeSessionFile(t, cwd)
			ctx, cancel := context.WithCancel(t.Context())
			defer cancel()
			id, p, exitRan, result := startAsync(t, ctx, m, log, StartRequest{Path: path})
			log.waitFor(t, "get_state read", isRecord(id, stateSeen))
			tc.abort(m, cancel, id, path)
			err := waitResult(t, "Start", result)
			if err == nil {
				t.Fatal("an aborted Start succeeded")
			}
			if tc.name == "cancel" && !errors.Is(err, context.Canceled) {
				t.Fatalf("Start error = %v, want context.Canceled", err)
			}
			if tc.name != "cancel" && !errors.Is(err, ErrNoSession) && !strings.Contains(err.Error(), "pi exited") {
				t.Fatalf("Start error = %v, want ErrNoSession or the exit", err)
			}
			if m.info(id).ID != "" {
				t.Fatal("an aborted start left a registered session")
			}
			waitProcessGone(t, p, exitRan)
			if tc.name != "shutdown" {
				log.settle(t, m)
			}
			statuses := log.statuses(id)
			if slices.Contains(statuses, "ready") {
				t.Fatalf("an aborted start reported ready: %v", statuses)
			}
			// Every abort removes the session before pi exits, so none is
			// reported as exited.
			if n := countStatus(statuses, "exited"); n != 0 {
				t.Fatalf("statuses = %v, want no exited", statuses)
			}
		})
	}
}

func TestAbortWhileAwaitingResponse(t *testing.T) {
	m, log := newFakeManager(t, pitest.Script{Sequence: []pitest.Program{{Rules: []pitest.Rule{
		pitest.On("get_state", pitest.Reply(`{}`)),
		pitest.On("compact", pitest.Emit(`{"type":"compaction_start"}`), pitest.NoReply()),
	}}}})
	p, _ := startSession(t, m, "compact")
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	result := make(chan error, 1)
	go func() {
		_, err := m.Compact(ctx, "compact", "")
		result <- err
	}()
	// The fake reports the command before ignoring it, so the call is
	// pending once this record arrives.
	log.waitFor(t, "compaction_start", isRecord("compact", `{"type":"compaction_start"}`))
	cancel()
	if err := waitResult(t, "Compact", result); !errors.Is(err, context.Canceled) {
		t.Fatalf("Compact error = %v, want context.Canceled", err)
	}
	if n := pendingCount(p); n != 0 {
		t.Fatalf("%d pending calls after the cancel", n)
	}
	if _, err := m.fetchState(t.Context(), "compact", commandTimeout); err != nil {
		t.Fatalf("the next call failed: %v", err)
	}
}

// gatedWriter holds the first Write until release is closed: entered is
// closed when that Write starts, so a test can act while a frame is in
// flight.
type gatedWriter struct {
	io.WriteCloser
	once    sync.Once
	entered chan struct{}
	release chan struct{}
	opened  sync.Once
}

func (w *gatedWriter) open() { w.opened.Do(func() { close(w.release) }) }

func (w *gatedWriter) Write(b []byte) (int, error) {
	first := false
	w.once.Do(func() {
		first = true
		close(w.entered)
	})
	if first {
		<-w.release
	}
	return w.WriteCloser.Write(b)
}

// gateWrites wraps a started process's stdin; nothing writes to it between
// Start returning and the test's next call. The gate opens at cleanup at
// the latest.
func gateWrites(t *testing.T, p *process) *gatedWriter {
	t.Helper()
	w := &gatedWriter{WriteCloser: p.stdin, entered: make(chan struct{}), release: make(chan struct{})}
	p.stdin = w
	t.Cleanup(w.open)
	return w
}

func TestCancelMidWriteKeepsPiRunning(t *testing.T) {
	m, log := newFakeManager(t, pitest.Script{Sequence: []pitest.Program{{
		Record: "commands.log",
		Rules: []pitest.Rule{
			pitest.On("get_state", pitest.Reply(`{}`)),
			pitest.On("set_session_name", pitest.Reply(`{}`)),
			pitest.On("get_available_thinking_levels", pitest.Reply(`{"levels":["low"]}`)),
		},
	}}})
	cwd := workDir(t, m)
	startCtx, cancelStart := context.WithTimeout(t.Context(), 10*time.Second)
	defer cancelStart()
	if _, err := m.Start(startCtx, StartRequest{ID: "midwrite", Cwd: cwd}); err != nil {
		t.Fatalf("Start: %v", err)
	}
	p := sessionProcess(t, m, "midwrite")
	exitRan := watchExit(t, p)
	gate := gateWrites(t, p)

	// The deadline leaves the gate open long before it under -race.
	const firstTimeout = 2 * time.Second
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	// call sets its deadline after this, so the deadline is no earlier.
	firstDeadline := time.Now().Add(firstTimeout)
	first := make(chan error, 1)
	go func() {
		_, err := p.call(ctx, map[string]any{"type": "set_session_name", "name": "x", "_timeout": firstTimeout})
		first <- err
	}()
	select {
	case <-gate.entered:
	case <-time.After(10 * time.Second):
		t.Fatal("the first write never started")
	}
	cancel()
	if err := waitResult(t, "the cancelled call", first); !errors.Is(err, context.Canceled) {
		t.Fatalf("cancelled call = %v, want context.Canceled", err)
	}

	// The next call queues behind the frame still in flight.
	second := make(chan error, 1)
	go func() {
		_, err := p.call(t.Context(), map[string]any{"type": "get_available_thinking_levels"})
		second <- err
	}()
	gate.open()
	if err := waitResult(t, "the queued call", second); err != nil {
		t.Fatalf("queued call after a cancel: %v", err)
	}
	raw, err := os.ReadFile(filepath.Join(cwd, "commands.log"))
	if err != nil {
		t.Fatal(err)
	}
	var types []string
	for _, line := range bytes.Split(bytes.TrimSpace(raw), []byte("\n")) {
		var cmd struct{ Type string }
		if err := json.Unmarshal(line, &cmd); err != nil {
			t.Fatalf("pi got a torn frame %q: %v", line, err)
		}
		types = append(types, cmd.Type)
	}
	want := []string{"get_state", "set_session_name", "get_available_thinking_levels"}
	if !slices.Equal(types, want) {
		t.Fatalf("pi got %v, want %v", types, want)
	}

	// A deliberate wait, not an ordering sleep: past the cancelled frame's
	// deadline, a stall timer left armed would have killed pi.
	past, cancelPast := context.WithDeadline(t.Context(), firstDeadline.Add(500*time.Millisecond))
	defer cancelPast()
	<-past.Done()
	if _, err := p.call(t.Context(), map[string]any{"type": "get_available_thinking_levels"}); err != nil {
		t.Fatalf("call after the cancelled frame's deadline: %v", err)
	}
	log.settle(t, m)
	if n := countStatus(log.statuses("midwrite"), "exited"); n != 0 {
		t.Fatalf("a cancel mid-write reported %d exited statuses", n)
	}
	m.Close("midwrite")
	waitProcessGone(t, p, exitRan)
}

// promptSeen is emitted by the fake when it reads a prompt it never answers.
const promptSeen = `{"type":"prompt_seen"}`

func TestManagerCommandDeadlineStartsAfterEncoding(t *testing.T) {
	m, log := newFakeManager(t, pitest.Script{Sequence: []pitest.Program{{Rules: []pitest.Rule{
		pitest.On("get_state", pitest.Reply(`{}`)),
		pitest.On("prompt", pitest.Emit(promptSeen), pitest.NoReply()),
	}}}})
	p, exitRan := startSession(t, m, "slow-encode")
	value := newBlockingValue(t)
	const timeout = 500 * time.Millisecond
	result := make(chan error, 1)
	go func() {
		_, err := m.call(t.Context(), "slow-encode", map[string]any{"type": "prompt", "message": value}, timeout)
		result <- err
	}()
	holdEncodingPast(t, value, timeout)
	// pi reads the frame: no deadline in the manager started before encoding.
	log.waitFor(t, "prompt read by pi", isRecord("slow-encode", promptSeen))
	err := waitResult(t, "the call", result)
	if !errors.Is(err, context.DeadlineExceeded) || err.Error() != "pi prompt timed out after 500ms: context deadline exceeded" {
		t.Fatalf("call error = %v", err)
	}
	m.Close("slow-encode")
	waitProcessGone(t, p, exitRan)
}

// postForwardWriter holds Write after the complete frame reaches pi.
type postForwardWriter struct {
	io.WriteCloser
	release chan struct{}
}

func (w *postForwardWriter) Write(b []byte) (int, error) {
	n, err := w.WriteCloser.Write(b)
	<-w.release
	return n, err
}

func TestPromptResponseReaderOrder(t *testing.T) {
	for _, tc := range []struct {
		name, disposition string
		response          pitest.Step
		settled, rejected bool
	}{
		{"started settled", "started", pitest.Reply(`{"disposition":"started"}`), true, false},
		{"queued settled", "queued", pitest.Reply(`{"disposition":"queued"}`), true, false},
		{"started", "started", pitest.Reply(`{"disposition":"started"}`), false, false},
		{"queued", "queued", pitest.Reply(`{"disposition":"queued"}`), false, false},
		{"rejected", "", pitest.Reject("synthetic rejection"), false, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			const marker = `{"type":"prompt_response_seen"}`
			steps := []pitest.Step{tc.response}
			if tc.settled {
				steps = append(steps, pitest.Emit(`{"type":"agent_settled"}`))
			}
			steps = append(steps, pitest.Emit(marker))
			m, log := newFakeManager(t, pitest.Script{Sequence: []pitest.Program{{Rules: []pitest.Rule{
				pitest.On("get_state", pitest.Reply(`{}`)),
				pitest.On("prompt", steps...),
			}}}})
			p, exitRan := startSession(t, m, "prompt-order")
			release := make(chan struct{})
			p.stdin = &postForwardWriter{WriteCloser: p.stdin, release: release}
			var once sync.Once
			open := func() { once.Do(func() { close(release) }) }
			defer open()
			var result PromptResult
			finished := make(chan error, 1)
			go func() {
				var err error
				result, err = m.Prompt(t.Context(), PromptRequest{SessionID: "prompt-order", Message: "synthetic"})
				finished <- err
			}()
			log.waitFor(t, "reader marker", isRecord("prompt-order", marker))
			select {
			case err := <-finished:
				t.Fatalf("Prompt returned before writer released: %v", err)
			default:
			}
			want := 0
			if !tc.settled && !tc.rejected {
				want = 1
			}
			if got := RunningCount(m); got != want {
				t.Errorf("RunningCount before Prompt return = %d, want %d", got, want)
			}
			open()
			err := waitResult(t, "Prompt", finished)
			if tc.rejected {
				var rejection *ErrCommand
				if !errors.As(err, &rejection) || rejection.Message != "synthetic rejection" {
					t.Errorf("Prompt rejection = %v", err)
				}
			} else if err != nil || result.Disposition != tc.disposition {
				t.Errorf("Prompt = %+v, %v", result, err)
			}
			if got := RunningCount(m); got != want {
				t.Errorf("RunningCount after Prompt return = %d, want %d", got, want)
			}
			m.Close("prompt-order")
			waitProcessGone(t, p, exitRan)
		})
	}
}

// streamingPi starts a run on prompt and stays in it.
var streamingPi = pitest.Program{Rules: []pitest.Rule{
	pitest.On("get_state", pitest.Reply(`{}`)),
	pitest.On("prompt",
		pitest.Reply(`{"disposition":"started"}`),
		pitest.Emit(`{"type":"agent_start"}`,
			`{"type":"message_update","assistantMessageEvent":{"type":"text_delta","contentIndex":0,"delta":"partial"}}`)),
	pitest.On("abort", pitest.Emit(`{"type":"agent_settled"}`), pitest.Reply(`{}`)),
}}

func startStreaming(t *testing.T, m *Manager, log *eventLog, id string) (*process, <-chan struct{}) {
	t.Helper()
	p, exitRan := startSession(t, m, id)
	res, err := m.Prompt(t.Context(), PromptRequest{SessionID: id, Message: "go"})
	if err != nil || res.Disposition != "started" {
		t.Fatalf("Prompt = %+v, %v", res, err)
	}
	log.waitFor(t, "streamed text", func(ev Event) bool { return ev.SessionID == id && ev.Kind == "text" })
	return p, exitRan
}

func TestAbortWhileStreaming(t *testing.T) {
	m, log := newFakeManager(t, pitest.Script{Sequence: []pitest.Program{streamingPi}})
	startStreaming(t, m, log, "stream")
	if n := RunningCount(m); n != 1 {
		t.Fatalf("RunningCount = %d while streaming", n)
	}
	if err := m.Abort(t.Context(), "stream"); err != nil {
		t.Fatalf("Abort: %v", err)
	}
	// agent_settled was observed before the abort response was dispatched.
	if n := RunningCount(m); n != 0 {
		t.Fatalf("RunningCount = %d after the run settled", n)
	}
	settledAt, _ := log.waitFor(t, "agent_settled", isRecord("stream", `{"type":"agent_settled"}`))
	startAt, _ := log.waitFor(t, "agent_start", isRecord("stream", `{"type":"agent_start"}`))
	textAt, _ := log.waitFor(t, "text", func(ev Event) bool { return ev.SessionID == "stream" && ev.Kind == "text" })
	if !(startAt < textAt && textAt < settledAt) {
		t.Fatalf("order: agent_start %d, text %d, agent_settled %d", startAt, textAt, settledAt)
	}
	if m.info("stream").ID != "stream" {
		t.Fatal("Abort dropped the session")
	}
}

func TestCloseWhileStreaming(t *testing.T) {
	m, log := newFakeManager(t, pitest.Script{Sequence: []pitest.Program{streamingPi}})
	p, exitRan := startStreaming(t, m, log, "stream")
	m.Close("stream")
	waitProcessGone(t, p, exitRan)
	if m.info("stream").ID != "" {
		t.Fatal("the closed session is still registered")
	}
	if n := RunningCount(m); n != 0 {
		t.Fatalf("RunningCount = %d after Close", n)
	}
	// Events queued before Close may still be flushed before the sentinel;
	// nothing for the session may follow it.
	at := log.settle(t, m)
	if n := countStatus(log.statuses("stream"), "exited"); n != 0 {
		t.Fatalf("a user close reported %d exited statuses", n)
	}
	if after := eventsAfter(log, "stream", at); len(after) != 0 {
		t.Fatalf("events after the sentinel: %+v", after)
	}
}

// TestCloseAllOnReload plays a page reload: every session stops, the
// manager keeps starting sessions, and the new page's reopen of the last
// file, which follows at once, waits until the old writer has exited. The
// old writer's stdin close is held open, so the reopen can only succeed
// early by launching a second writer beside it.
func TestCloseAllOnReload(t *testing.T) {
	answer := []pitest.Rule{pitest.On("get_state", pitest.Reply(`{}`))}
	m, log := newFakeManager(t, pitest.Script{
		Sessions: map[string]pitest.Program{"stream": streamingPi},
		Sequence: []pitest.Program{
			{Rules: answer, OnEOF: []pitest.Step{pitest.Marker("exited-0")}},
			{Rules: answer, Startup: []pitest.Step{pitest.Marker("replacement-launched"), pitest.MarkIfMissing("exited-0", "overlap")}},
		},
	})
	streamProc, streamExit := startStreaming(t, m, log, "stream")
	cwd := workDir(t, m)
	path := writeSessionFile(t, cwd)
	first, err := m.Start(t.Context(), StartRequest{Path: path})
	if err != nil {
		t.Fatalf("Start %s: %v", path, err)
	}
	fileProc := sessionProcess(t, m, first.ID)
	fileExit := watchExit(t, fileProc)
	closing, release := make(chan struct{}), make(chan struct{})
	open := sync.OnceFunc(func() { close(release) })
	t.Cleanup(open)
	fileProc.stdin = handoffCloseGate{fileProc.stdin, sync.OnceFunc(func() { close(closing) }), release}
	if n := RunningCount(m); n != 1 {
		t.Fatalf("RunningCount = %d before the reload", n)
	}

	done := CloseAll(m)
	if n := RunningCount(m); n != 0 {
		t.Fatalf("RunningCount = %d after CloseAll", n)
	}
	if m.info("stream").ID != "" || m.info(first.ID).ID != "" {
		t.Fatal("CloseAll left a session registered")
	}
	waitHandoff(t, "old writer close entry", closing)

	// The reloaded page reopens the same file while the old writer lives.
	observed := make(chan struct{})
	reopened := make(chan struct{})
	var second SessionInfo
	var reopenErr error
	go func() {
		defer close(reopened)
		ctx := handoffContext{t.Context(), sync.OnceFunc(func() { close(observed) })}
		second, reopenErr = m.Start(ctx, StartRequest{Path: path})
	}()
	t.Cleanup(func() {
		open()
		waitHandoff(t, "reopen cleanup", reopened)
	})
	// Start first consults Done while it waits for the old writer, or, with
	// nothing to wait for, after it has registered a child and asked get_state.
	waitHandoff(t, "reopen reaching the handoff or RPC", observed)
	m.mu.Lock()
	registered := len(m.sessions)
	m.mu.Unlock()
	if registered != 0 || fileExists(t, filepath.Join(cwd, "replacement-launched")) {
		t.Fatalf("the reopen launched a second writer while the old one was alive (%d registered)", registered)
	}
	select {
	case <-reopened:
		t.Fatalf("the reopen returned before the old writer exited: %+v, %v", second, reopenErr)
	default:
	}

	open()
	waitHandoff(t, "reopen", reopened)
	if reopenErr != nil {
		t.Fatalf("reopen after CloseAll: %v", reopenErr)
	}
	if fileExists(t, filepath.Join(cwd, "overlap")) {
		t.Fatal("the reopened pi started before the old writer had exited")
	}
	if _, err := m.fetchState(t.Context(), second.ID, 10*time.Second); err != nil {
		t.Fatalf("the reopened session does not answer: %v", err)
	}
	waitHandoff(t, "close attempts", done)
	waitProcessGone(t, streamProc, streamExit)
	waitProcessGone(t, fileProc, fileExit)
	startSession(t, m, "fresh")
	m.mu.Lock()
	sessions, detached := len(m.sessions), len(m.closing)
	m.mu.Unlock()
	if sessions != 2 || detached != 0 {
		t.Fatalf("after the reload: %d sessions open, %d closing; want 2 and 0", sessions, detached)
	}
	log.settle(t, m)
	for _, id := range []string{"stream", first.ID} {
		if n := countStatus(log.statuses(id), "exited"); n != 0 {
			t.Fatalf("closing %s on reload reported %d exited statuses", id, n)
		}
	}
}

func TestShutdownWhileStartResolvesPi(t *testing.T) {
	t.Setenv("PI_CODING_AGENT_DIR", t.TempDir())
	t.Setenv("PI_CODING_AGENT_SESSION_DIR", t.TempDir())
	const id = "late-start"
	const marker = "pi-started"
	resolve := fakePiProgram(t, pitest.Program{
		Startup: []pitest.Step{pitest.Marker(marker)},
		Rules:   []pitest.Rule{pitest.On("get_state", pitest.Reply(`{}`))},
	})
	entered := make(chan struct{})
	release := make(chan struct{})
	unblock := sync.OnceFunc(func() { close(release) })
	m := newTestManager(t, nil, func(ctx context.Context) (piinfo.Executable, error) {
		close(entered)
		<-release
		return resolve(ctx)
	}, func(Event) {})
	cwd := workDir(t, m)

	wait := func(what string, done <-chan struct{}) {
		t.Helper()
		select {
		case <-done:
		case <-time.After(10 * time.Second):
			t.Fatalf("%s did not complete within 10s", what)
		}
	}
	var startErr error
	startDone := make(chan struct{})
	var shutdownDone chan struct{}
	t.Cleanup(func() {
		unblock()
		wait("Start", startDone)
		if shutdownDone != nil {
			wait("Shutdown", shutdownDone)
		}
		// A late child in the unfixed manager stays registered after Start.
		m.mu.Lock()
		s := m.sessions[id]
		m.mu.Unlock()
		if s != nil {
			exitRan := watchExit(t, s.proc)
			m.Close(id)
			waitProcessGone(t, s.proc, exitRan)
		}
	})
	go func() {
		defer close(startDone)
		_, startErr = m.Start(t.Context(), StartRequest{ID: id, Cwd: cwd})
	}()
	wait("resolver entry", entered)
	shutdownDone = make(chan struct{})
	go func() {
		defer close(shutdownDone)
		Shutdown(m)
	}()
	wait("Shutdown", shutdownDone)
	unblock()
	wait("Start", startDone)

	if !errors.Is(startErr, errQuitting) {
		t.Errorf("Start error = %v, want %v", startErr, errQuitting)
	}
	if fileExists(t, filepath.Join(cwd, marker)) {
		t.Error("Start launched pi after shutdown")
	}
	if m.info(id).ID != "" {
		t.Error("Start registered a session after shutdown")
	}
}

func TestShutdownWithSessionsInEveryPhase(t *testing.T) {
	answers := pitest.Program{Rules: streamingPi.Rules}
	m, log := newFakeManager(t, pitest.Script{Sessions: map[string]pitest.Program{
		"starting":  {Rules: silentPi},
		"idle":      answers,
		"streaming": answers,
		"pending": {Rules: []pitest.Rule{
			pitest.On("get_state", pitest.Reply(`{}`)),
			pitest.On("compact", pitest.Emit(`{"type":"compaction_start"}`), pitest.NoReply()),
		}},
	}})
	type watched struct {
		p       *process
		exitRan <-chan struct{}
	}
	procs := map[string]watched{}

	_, startingProc, startingExit, startResult := startAsync(t, t.Context(), m, log, StartRequest{ID: "starting", Cwd: workDir(t, m)})
	procs["starting"] = watched{startingProc, startingExit}
	log.waitFor(t, "get_state read", isRecord("starting", stateSeen))
	p, exitRan := startSession(t, m, "idle")
	procs["idle"] = watched{p, exitRan}
	p, exitRan = startStreaming(t, m, log, "streaming")
	procs["streaming"] = watched{p, exitRan}
	p, exitRan = startSession(t, m, "pending")
	procs["pending"] = watched{p, exitRan}
	callResult := make(chan error, 1)
	go func() {
		_, err := m.Compact(t.Context(), "pending", "")
		callResult <- err
	}()
	log.waitFor(t, "compaction_start", isRecord("pending", `{"type":"compaction_start"}`))

	shutdownDone := make(chan error, 1)
	go func() {
		m.shutdown()
		shutdownDone <- nil
	}()
	waitResult(t, "shutdown", shutdownDone)
	if err := waitResult(t, "the starting session's Start", startResult); err == nil {
		t.Fatal("Start succeeded during shutdown")
	}
	if err := waitResult(t, "the pending call", callResult); err == nil {
		t.Fatal("a pending call succeeded during shutdown")
	}
	for id, w := range procs {
		t.Run(id, func(t *testing.T) { waitProcessGone(t, w.p, w.exitRan) })
		if m.info(id).ID != "" {
			t.Fatalf("session %s is still registered", id)
		}
	}
	if got := RuntimeDiagnostics(m); len(got) != 0 {
		t.Fatalf("intentional cleanup diagnostics = %v", got)
	}
	select {
	case <-m.coalesce.done:
	default:
		t.Fatal("shutdown returned before the event queue stopped")
	}
	pushed := make(chan struct{})
	go func() {
		defer close(pushed)
		for range 2 * cap(m.coalesce.in) {
			m.coalesce.Push(Event{SessionID: "late", Kind: "status", Status: "exited"})
		}
	}()
	select {
	case <-pushed:
	case <-time.After(10 * time.Second):
		t.Fatal("Push blocked after shutdown")
	}
}
