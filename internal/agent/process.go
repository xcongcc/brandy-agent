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
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

const (
	commandTimeout = 15 * time.Second
	closeGrace     = 3 * time.Second
	stderrLines    = 200
	// stderrLineBytes caps one diagnostic line. A longer line is replaced by
	// stderrTooLong in the tail; the pipe keeps being read either way, so pi
	// never blocks writing diagnostics.
	stderrLineBytes = 64 << 10
	stderrTooLong   = "[diagnostic line too long]"
	// readerDrain bounds how long exit handling waits for stdout and stderr to
	// reach EOF. A descendant that inherited the pipes can keep them open.
	readerDrain = 2 * time.Second
)

// errInputStalled reports a command write that did not finish within its
// deadline, whether or not its caller was still waiting. Part of the frame
// may already be in the pipe, so the session cannot continue.
var errInputStalled = errors.New("pi stopped reading input; the session was closed")

type processOptions struct {
	executable string
	cwd        string
	args       []string
	env        []string
	onRecord   func(raw []byte)
	onUI       func(raw []byte)
	// onResponse runs in the reader for each response, before the waiting
	// call receives it, so it sees exactly the records that preceded it.
	onResponse   func()
	onDiagnostic func(RuntimeDiagnostic)
	onExit       func(error, string)
	// recordLimit bounds one stdout record; zero means maxRecordBytes. Only
	// tests set it.
	recordLimit int
}

type pendingResponse struct {
	ch      chan Response
	observe func(Response)
}

type process struct {
	cmd   *exec.Cmd
	stdin io.WriteCloser
	// writeSlot holds one token while a frame is being written. It is a
	// channel so waiting for it can observe a context.
	writeSlot chan struct{}
	// broken is set when a torn write forced a kill; later writes fail at once.
	broken atomic.Bool

	stdout, stderr         *os.File
	stdoutDone, stderrDone chan struct{}

	// deliverMu orders record delivery against close(done): no record or UI
	// request is delivered after done is closed.
	deliverMu sync.Mutex

	pendingMu sync.Mutex
	pending   map[string]pendingResponse
	nextID    atomic.Uint64

	done    chan struct{}
	waitErr error
	once    sync.Once

	stopMu     sync.Mutex
	stopReason error

	stderrMu     sync.Mutex
	stderrTail   []string
	stderrFrozen bool

	opts processOptions
}

func startProcess(opts processOptions) (*process, error) {
	if opts.executable == "" {
		return nil, errors.New("empty pi executable")
	}
	cmd := exec.Command(opts.executable, opts.args...)
	cmd.Dir = opts.cwd
	cmd.Env = append([]string{}, opts.env...)
	// stdout and stderr are plain OS pipes rather than StdoutPipe/StderrPipe:
	// Wait closes those before the readers finish, dropping the last frames.
	// With *os.File outputs exec starts no copy goroutines, and the read ends
	// stay open until wait has drained them.
	var opened []*os.File
	closeAll := func() {
		for _, f := range opened {
			_ = f.Close()
		}
	}
	stdoutR, stdoutW, err := os.Pipe()
	if err != nil {
		return nil, err
	}
	opened = append(opened, stdoutR, stdoutW)
	stderrR, stderrW, err := os.Pipe()
	if err != nil {
		closeAll()
		return nil, err
	}
	opened = append(opened, stderrR, stderrW)
	cmd.Stdout = stdoutW
	cmd.Stderr = stderrW
	stdin, err := cmd.StdinPipe()
	if err != nil {
		closeAll()
		return nil, err
	}
	p := &process{
		cmd:        cmd,
		stdin:      stdin,
		writeSlot:  make(chan struct{}, 1),
		stdout:     stdoutR,
		stderr:     stderrR,
		stdoutDone: make(chan struct{}),
		stderrDone: make(chan struct{}),
		pending:    map[string]pendingResponse{},
		done:       make(chan struct{}),
		opts:       opts,
	}
	// A failed Start closes the stdin pipe itself.
	if err := cmd.Start(); err != nil {
		closeAll()
		return nil, fmt.Errorf("start pi: %w", err)
	}
	// The child holds its own copies; the parent's write ends must close so
	// the readers see EOF when the child (and its descendants) exit.
	_ = stdoutW.Close()
	_ = stderrW.Close()
	go p.readStdout()
	go p.readStderr()
	go p.wait()
	return p, nil
}

func (p *process) readStdout() {
	defer close(p.stdoutDone)
	limit := p.opts.recordLimit
	if limit == 0 {
		limit = maxRecordBytes
	}
	readRecords(p.stdout, limit, func(line []byte) {
		p.dispatch(line)
	}, func() {
		p.rejectRecord(DiagnosticOversizedRecord, []byte(`{"type":"error","error":"pi record exceeded limit"}`))
	})
}

// deliver passes one record to a callback unless the process has already
// been reported as exited.
func (p *process) deliver(fn func([]byte), raw []byte) {
	if fn == nil {
		return
	}
	p.deliverMu.Lock()
	defer p.deliverMu.Unlock()
	select {
	case <-p.done:
		return
	default:
	}
	fn(raw)
}

// readRecords emits newline-terminated lines up to max payload bytes. A line
// over the limit is skipped without being buffered in full, so a huge record
// cannot grow memory before it is rejected. A final line without a newline is
// emitted at EOF, but not when the read failed because the reader was closed:
// that line was cut off by exit handling, not ended by pi.
func readRecords(r io.Reader, max int, emit func([]byte), tooLong func()) {
	reader := bufio.NewReaderSize(r, 64*1024)
	var line []byte
	skip := false
	flush := func() {
		if skip {
			if tooLong != nil {
				tooLong()
			}
		} else if trimmed := trimLine(line); len(trimmed) > 0 && emit != nil {
			emit(trimmed)
		}
		line = nil
		skip = false
	}
	for {
		chunk, err := reader.ReadSlice('\n')
		if len(chunk) > 0 {
			ends := chunk[len(chunk)-1] == '\n'
			payload := len(chunk)
			if ends {
				payload--
			}
			if !skip {
				if len(line)+payload > max {
					skip = true
					line = nil
				} else {
					line = append(line, chunk...)
				}
			}
			if ends {
				flush()
			}
		}
		if err == bufio.ErrBufferFull {
			continue
		}
		if err != nil {
			if (len(line) > 0 || skip) && !errors.Is(err, os.ErrClosed) {
				flush()
			}
			return
		}
	}
}

func trimLine(b []byte) []byte {
	for len(b) > 0 && (b[len(b)-1] == '\n' || b[len(b)-1] == '\r') {
		b = b[:len(b)-1]
	}
	return b
}

func (p *process) recordDiagnostic(kind RuntimeDiagnostic) {
	if p.opts.onDiagnostic != nil {
		p.opts.onDiagnostic(kind)
	}
}

// rejectRecord orders reader classifications and their error events against
// exit just like other records, even if no event callback is installed.
func (p *process) rejectRecord(kind RuntimeDiagnostic, raw []byte) {
	p.deliver(func(raw []byte) {
		p.recordDiagnostic(kind)
		if p.opts.onRecord != nil {
			p.opts.onRecord(raw)
		}
	}, raw)
}

func (p *process) dispatch(raw []byte) {
	var head struct {
		Type string `json:"type"`
		ID   string `json:"id"`
	}
	if err := json.Unmarshal(raw, &head); err != nil {
		p.rejectRecord(DiagnosticMalformedRecord, []byte(`{"type":"error","error":"malformed pi record"}`))
		return
	}
	switch head.Type {
	case "response":
		var resp Response
		if err := json.Unmarshal(raw, &resp); err != nil {
			p.rejectRecord(DiagnosticMalformedResponse, []byte(`{"type":"error","error":"malformed pi response"}`))
			return
		}
		p.pendingMu.Lock()
		pending, ok := p.pending[resp.ID]
		if ok {
			delete(p.pending, resp.ID)
		}
		p.pendingMu.Unlock()
		if p.opts.onResponse != nil {
			p.opts.onResponse()
		}
		if ok {
			if pending.observe != nil {
				p.deliver(func([]byte) { pending.observe(resp) }, raw)
			}
			pending.ch <- resp
		}
		return
	case "extension_ui_request":
		if p.opts.onUI != nil {
			p.deliver(p.opts.onUI, raw)
			return
		}
	}
	p.deliver(p.opts.onRecord, raw)
}

func (p *process) readStderr() {
	defer close(p.stderrDone)
	readRecords(p.stderr, stderrLineBytes, func(line []byte) {
		p.addStderr(string(line))
	}, func() {
		p.addStderr(stderrTooLong)
	})
}

// addStderr appends one line to the diagnostic tail unless exit handling
// has frozen it.
func (p *process) addStderr(line string) {
	p.stderrMu.Lock()
	defer p.stderrMu.Unlock()
	if p.stderrFrozen {
		return
	}
	if len(p.stderrTail) == stderrLines {
		p.stderrTail = p.stderrTail[1:]
	}
	p.stderrTail = append(p.stderrTail, line)
}

// wait reaps pi, lets the readers deliver what pi wrote before exiting, and
// then reports the exit. Callers waiting on a response observe done; a
// response that arrived first stays in its channel.
func (p *process) wait() {
	err := p.cmd.Wait()
	timer := time.NewTimer(readerDrain)
	defer timer.Stop()
drain:
	for _, ch := range []chan struct{}{p.stdoutDone, p.stderrDone} {
		select {
		case <-ch:
		case <-timer.C:
			break drain
		}
	}
	p.stderrMu.Lock()
	p.stderrFrozen = true
	p.stderrMu.Unlock()
	if reason := p.stopCause(); reason != nil {
		err = reason
	}
	p.once.Do(func() {
		p.deliverMu.Lock()
		p.waitErr = err
		close(p.done)
		p.deliverMu.Unlock()
		// Unblocks readers still held open by a descendant. Records they
		// return after this point are dropped by deliver and the frozen tail.
		_ = p.stdout.Close()
		_ = p.stderr.Close()
		if p.opts.onExit != nil {
			p.opts.onExit(err, p.StderrTail())
		}
	})
}

// kill records why the host ended pi, marks the input broken, and kills it.
// The reason replaces the signal error in the exit report.
func (p *process) kill(reason error) {
	p.stopMu.Lock()
	if p.stopReason == nil {
		p.stopReason = reason
	}
	p.stopMu.Unlock()
	p.broken.Store(true)
	if p.cmd.Process != nil {
		_ = p.cmd.Process.Kill()
	}
}

func (p *process) stopCause() error {
	p.stopMu.Lock()
	defer p.stopMu.Unlock()
	return p.stopReason
}

// call sends one command and waits for its matching response. The deadline
// is the command's _timeout (commandTimeout when absent). It starts once the
// frame is encoded and covers waiting to write, the write itself, and the
// response, so it measures pi, not the host's encoding work. Its cause names
// the command and wraps context.DeadlineExceeded.
func (p *process) call(ctx context.Context, command map[string]any) (Response, error) {
	return p.callObserved(ctx, command, nil)
}

// callObserved observes a correlated response in reader order before publishing it.
func (p *process) callObserved(ctx context.Context, command map[string]any, observe func(Response)) (Response, error) {
	if _, ok := command["type"]; !ok {
		return Response{}, errors.New("command has no type")
	}
	timeout := commandTimeout
	if v, ok := command["_timeout"].(time.Duration); ok {
		timeout = v
	}
	delete(command, "_timeout")
	id := fmt.Sprintf("brandy-agent-%d", p.nextID.Add(1))
	command["id"] = id
	frame, err := encodeFrame(command)
	if err != nil {
		return Response{}, err
	}
	cctx, cancel := context.WithTimeoutCause(ctx, timeout, fmt.Errorf("pi %v timed out after %s: %w", command["type"], timeout, context.DeadlineExceeded))
	defer cancel()
	ch := make(chan Response, 1)
	p.pendingMu.Lock()
	p.pending[id] = pendingResponse{ch: ch, observe: observe}
	p.pendingMu.Unlock()
	cleanup := func() {
		p.pendingMu.Lock()
		delete(p.pending, id)
		p.pendingMu.Unlock()
	}
	if err := p.write(cctx, frame); err != nil {
		cleanup()
		return Response{}, err
	}
	return p.await(cctx, ch, cleanup)
}

// await waits for the response to a written command. When pi has exited, a
// response that already arrived still wins over the exit error.
func (p *process) await(ctx context.Context, ch <-chan Response, cleanup func()) (Response, error) {
	select {
	case resp := <-ch:
		return responseResult(resp)
	case <-ctx.Done():
		cleanup()
		if ctx.Err() == context.DeadlineExceeded {
			p.recordDiagnostic(DiagnosticResponseDeadline)
		}
		return Response{}, context.Cause(ctx)
	case <-p.done:
		select {
		case resp := <-ch:
			return responseResult(resp)
		default:
		}
		cleanup()
		return Response{}, p.exitError()
	}
}

func responseResult(resp Response) (Response, error) {
	if !resp.Success {
		return resp, &ErrCommand{Command: resp.Command, Message: resp.Error}
	}
	return resp, nil
}

// encodeFrame encodes one command as a newline-terminated JSON frame.
func encodeFrame(command map[string]any) ([]byte, error) {
	data, err := json.Marshal(command)
	if err != nil {
		return nil, err
	}
	return append(data, '\n'), nil
}

// write sends one encoded frame. ctx must carry a deadline; it is the stall
// deadline and covers waiting for the write slot and the write, not
// encoding. Waiting for the write slot honors ctx, and a request whose
// context has ended is never sent late. Once the frame is being written,
// cancelling ctx only stops the caller waiting: the frame is never
// retracted and keeps the slot until it is written. A frame still unwritten
// when the deadline passes means pi stopped reading, and since part of it
// may be in the pipe, pi is killed rather than fed a corrupt stream.
//
// The stall check is a one-shot timer on that deadline rather than a write
// deadline on the pipe: StdinPipe hides the file, and Windows pipes do not
// support SetWriteDeadline.
func (p *process) write(ctx context.Context, data []byte) error {
	deadline, ok := ctx.Deadline()
	if !ok {
		return errors.New("pi command write has no deadline")
	}
	if p.broken.Load() {
		return errInputStalled
	}
	select {
	case p.writeSlot <- struct{}{}:
	case <-ctx.Done():
		return context.Cause(ctx)
	case <-p.done:
		return p.exitError()
	}
	if p.broken.Load() {
		<-p.writeSlot
		return errInputStalled
	}
	if ctx.Err() != nil {
		<-p.writeSlot
		return context.Cause(ctx)
	}
	// The timer outlives a cancelled caller, so a frame the caller gave up
	// on is still killed at its deadline if pi never reads it.
	stall := time.AfterFunc(time.Until(deadline), func() {
		select {
		case <-p.done:
			// pi already exited; its exit report must not change.
			return
		default:
		}
		p.kill(errInputStalled)
	})
	result := make(chan error, 1)
	go func() {
		_, err := p.stdin.Write(data)
		// Stopped before the slot is released, so a stale timer never
		// fires during the next frame. The slot is released only when
		// Write returns, so a later frame can never interleave with a torn
		// one.
		stall.Stop()
		<-p.writeSlot
		result <- err
	}()
	select {
	case err := <-result:
		return p.writeResult(err)
	case <-ctx.Done():
		select {
		case err := <-result:
			return p.writeResult(err)
		default:
		}
		if errors.Is(ctx.Err(), context.DeadlineExceeded) {
			// The deadline is the stall deadline; killing here makes the
			// error and the exit report agree. The timer's kill is then a
			// no-op.
			p.kill(errInputStalled)
			return errInputStalled
		}
		// The caller gave up; the frame stays in flight behind the slot.
		return context.Cause(ctx)
	case <-p.done:
		return p.exitError()
	}
}

// writeResult reports how a started write ended. A write broken because pi
// was killed for a stall reports the stall, so the caller's error and the
// exit report agree whichever of the stall timer and the caller's deadline
// acted first. A frame written in full stays a success.
func (p *process) writeResult(err error) error {
	if err == nil {
		return nil
	}
	if errors.Is(p.stopCause(), errInputStalled) {
		return errInputStalled
	}
	return fmt.Errorf("write pi command: %w", err)
}

func (p *process) exitError() error {
	if reason := p.stopCause(); reason != nil {
		if tail := p.StderrTail(); tail != "" {
			return fmt.Errorf("%w\n%s", reason, tail)
		}
		return reason
	}
	if p.waitErr == nil {
		if tail := p.StderrTail(); tail != "" {
			return fmt.Errorf("pi exited: %s", tail)
		}
		return errors.New("pi exited")
	}
	msg := fmt.Sprintf("pi exited: %v", p.waitErr)
	if tail := p.StderrTail(); tail != "" {
		msg += "\n" + tail
	}
	return errors.New(msg)
}

// StderrTail returns the last diagnostics, for crash reports. It is not a log.
func (p *process) StderrTail() string {
	p.stderrMu.Lock()
	defer p.stderrMu.Unlock()
	return strings.Join(p.stderrTail, "\n")
}

// close asks pi to shut down through stdin EOF, then kills it after a grace
// period. Closing stdin is pi's orderly shutdown signal.
func (p *process) close() {
	_ = p.stdin.Close()
	select {
	case <-p.done:
		return
	case <-time.After(closeGrace):
	}
	if p.cmd.Process != nil {
		_ = p.cmd.Process.Kill()
	}
	select {
	case <-p.done:
	case <-time.After(2 * time.Second):
	}
}
