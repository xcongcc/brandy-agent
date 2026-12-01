//go:build windows

package auth

import (
	"errors"
	"fmt"
	"io"
	"sync"
	"syscall"

	"github.com/charmbracelet/x/conpty"
	"golang.org/x/sys/windows"
)

// pseudoConsoleAvailable reports whether kernel32 exports
// CreatePseudoConsole (Windows 10 1809 and later). Supported checks it
// before conpty.New, whose lazy procedure lookup panics when it is missing.
var pseudoConsoleAvailable = sync.OnceValue(func() bool {
	return windows.NewLazySystemDLL("kernel32.dll").NewProc("CreatePseudoConsole").Find() == nil
})

// conptyTerminal is a login process attached to a ConPTY pseudoconsole.
//
// Output is read from a duplicate of the pseudoconsole's output read handle,
// because conpty.Close closes the original. The reader goroutine owns the
// duplicate and closes it only after ReadFile reports the end of the output,
// which happens once conhost exits after Close (P-074).
type conptyTerminal struct {
	cpty *conpty.ConPty
	out  windows.Handle

	// mu serializes Write and Resize with the start of Close, so Close never
	// releases the input handle under an in-flight write.
	mu        sync.Mutex
	closed    bool
	closeOnce sync.Once
	closeErr  error

	// procMu guards proc. Wait closes proc after the process exited; Kill
	// is a no-op from then on.
	procMu     sync.Mutex
	proc       windows.Handle
	procClosed bool
}

func startPlatformTerminal(path string, args, env []string) (terminal, error) {
	// The dialog resizes the terminal right after it opens.
	cpty, err := conpty.New(80, 24, 0)
	if err != nil {
		return nil, err
	}
	self := windows.CurrentProcess()
	var out windows.Handle
	if err := windows.DuplicateHandle(self, windows.Handle(cpty.OutPipeReadFd()), self, &out, 0, false, windows.DUPLICATE_SAME_ACCESS); err != nil {
		_ = cpty.Close()
		return nil, fmt.Errorf("duplicate pseudoconsole output: %w", err)
	}
	_, proc, err := cpty.Spawn(path, args, &syscall.ProcAttr{Env: env})
	if err != nil {
		_ = cpty.Close()
		_ = windows.CloseHandle(out)
		return nil, err
	}
	return &conptyTerminal{cpty: cpty, out: out, proc: windows.Handle(proc)}, nil
}

var errTerminalClosed = errors.New("login terminal is closed")

func (t *conptyTerminal) Read(p []byte) (int, error) {
	var n uint32
	err := windows.ReadFile(t.out, p, &n, nil)
	if errors.Is(err, windows.ERROR_BROKEN_PIPE) {
		err = io.EOF
	}
	return int(n), err
}

func (t *conptyTerminal) CloseRead() error { return windows.CloseHandle(t.out) }

func (t *conptyTerminal) Write(p []byte) (int, error) {
	t.mu.Lock()
	defer t.mu.Unlock()
	if t.closed {
		return 0, errTerminalClosed
	}
	return t.cpty.Write(p)
}

func (t *conptyTerminal) Resize(cols, rows int) error {
	t.mu.Lock()
	defer t.mu.Unlock()
	if t.closed {
		return errTerminalClosed
	}
	return t.cpty.Resize(cols, rows)
}

// Close marks the terminal closed under mu, which waits for an in-flight
// Write or Resize, then closes the pseudoconsole outside mu. conhost sends
// CTRL_CLOSE_EVENT to the attached processes; before Windows 11 24H2,
// ClosePseudoConsole blocks until conhost exits, which needs the reader to
// keep draining the output.
func (t *conptyTerminal) Close() error {
	t.closeOnce.Do(func() {
		t.mu.Lock()
		t.closed = true
		t.mu.Unlock()
		t.closeErr = t.cpty.Close()
	})
	return t.closeErr
}

// Wait waits on the process handle that Spawn returned. cmd.Wait cannot be
// used because the process was not started by os/exec.
func (t *conptyTerminal) Wait() (int, error) {
	var code uint32
	_, err := windows.WaitForSingleObject(t.proc, windows.INFINITE)
	if err == nil {
		err = windows.GetExitCodeProcess(t.proc, &code)
	}
	t.procMu.Lock()
	_ = windows.CloseHandle(t.proc)
	t.procClosed = true
	t.procMu.Unlock()
	if err != nil {
		return -1, fmt.Errorf("wait for pi auth: %w", err)
	}
	if code != 0 {
		return int(code), fmt.Errorf("exit status %d", code)
	}
	return 0, nil
}

// killedExitCode is the exit code Kill gives the login process, so its exit
// report shows that the fallback ended it.
const killedExitCode = 0x7F_FF

// Kill ends only the login process itself. Processes it started are ended
// by Close: conhost closes every process attached to the pseudoconsole.
func (t *conptyTerminal) Kill() error {
	t.procMu.Lock()
	defer t.procMu.Unlock()
	if t.procClosed {
		return nil
	}
	return windows.TerminateProcess(t.proc, killedExitCode)
}

func (t *conptyTerminal) CloseBeforeDrain() bool { return true }
