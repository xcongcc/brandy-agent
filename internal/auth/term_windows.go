//go:build windows

package auth

import (
	"debug/pe"
	"errors"
	"fmt"
	"io"
	"os"
	"sync"
	"time"
	"unsafe"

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
//
// The login process starts inside job, so every process it starts belongs
// to the job too, attached to the pseudoconsole or not (P-089).
type conptyTerminal struct {
	cpty *conpty.ConPty
	out  windows.Handle
	// job is released by finish, which the wait goroutine calls once.
	job windows.Handle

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
	job, err := newLoginJob()
	if err != nil {
		_ = cpty.Close()
		_ = windows.CloseHandle(out)
		return nil, err
	}
	proc, err := spawnInJob(cpty, job, path, args, env)
	if err != nil {
		_ = cpty.Close()
		_ = windows.CloseHandle(out)
		_ = windows.CloseHandle(job)
		return nil, err
	}
	return &conptyTerminal{cpty: cpty, out: out, job: job, proc: proc}, nil
}

// newLoginJob creates the job object for one login. Its only limit allows a
// process to leave it with CREATE_BREAKAWAY_FROM_JOB. It does not end its
// processes when its handle closes: a browser sign-in opened stays open.
func newLoginJob() (windows.Handle, error) {
	job, err := windows.CreateJobObject(nil, nil)
	if err != nil {
		return 0, fmt.Errorf("create login job: %w", err)
	}
	info := windows.JOBOBJECT_EXTENDED_LIMIT_INFORMATION{
		BasicLimitInformation: windows.JOBOBJECT_BASIC_LIMIT_INFORMATION{
			LimitFlags: windows.JOB_OBJECT_LIMIT_BREAKAWAY_OK,
		},
	}
	if _, err := windows.SetInformationJobObject(job, windows.JobObjectExtendedLimitInformation, uintptr(unsafe.Pointer(&info)), uint32(unsafe.Sizeof(info))); err != nil {
		_ = windows.CloseHandle(job)
		return 0, fmt.Errorf("set login job limits: %w", err)
	}
	return job, nil
}

// procThreadAttributeJobList is PROC_THREAD_ATTRIBUTE_JOB_LIST (Windows 10
// and later), which x/sys does not export.
const procThreadAttributeJobList = 0x0002000D

// spawnInJob starts path attached to the pseudoconsole and inside job. Both
// are set at creation, so the process never runs outside the job. It returns
// the process handle; the thread handle is closed.
func spawnInJob(cpty *conpty.ConPty, job windows.Handle, path string, args, env []string) (windows.Handle, error) {
	attrs, err := windows.NewProcThreadAttributeList(2)
	if err != nil {
		return 0, err
	}
	defer attrs.Delete()
	// The pseudoconsole attribute takes the HPCON value itself.
	hpc := cpty.Fd()
	if err := attrs.Update(windows.PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE, *(*unsafe.Pointer)(unsafe.Pointer(&hpc)), unsafe.Sizeof(hpc)); err != nil {
		return 0, fmt.Errorf("set pseudoconsole attribute: %w", err)
	}
	jobs := []windows.Handle{job}
	if err := attrs.Update(procThreadAttributeJobList, unsafe.Pointer(&jobs[0]), unsafe.Sizeof(jobs[0])); err != nil {
		return 0, fmt.Errorf("set job attribute: %w", err)
	}

	app, err := windows.UTF16PtrFromString(path)
	if err != nil {
		return 0, err
	}
	cmdLine, err := windows.UTF16PtrFromString(windows.ComposeCommandLine(args))
	if err != nil {
		return 0, err
	}
	block, err := environmentBlock(env, os.Getenv("SYSTEMROOT"))
	if err != nil {
		return 0, err
	}
	si := new(windows.StartupInfoEx)
	si.Cb = uint32(unsafe.Sizeof(*si))
	si.Flags = windows.STARTF_USESTDHANDLES
	si.ProcThreadAttributeList = attrs.List()
	var pi windows.ProcessInformation
	flags := uint32(windows.CREATE_UNICODE_ENVIRONMENT | windows.EXTENDED_STARTUPINFO_PRESENT)
	if err := windows.CreateProcess(app, cmdLine, nil, nil, false, flags, &block[0], nil, &si.StartupInfo, &pi); err != nil {
		return 0, fmt.Errorf("create process: %w", err)
	}
	_ = windows.CloseHandle(pi.Thread)
	return pi.Process, nil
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

// Wait waits on the process handle that CreateProcess returned. cmd.Wait
// cannot be used because the process was not started by os/exec.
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

// killedExitCode is the exit code Kill and the job sweep give the processes
// they end, so the exit report shows that brandy ended them.
const killedExitCode = 0x7F_FF

// Kill ends only the login process itself. The rest of the login's console
// processes are ended by finish after Cancel or shutdown.
func (t *conptyTerminal) Kill() error {
	t.procMu.Lock()
	defer t.procMu.Unlock()
	if t.procClosed {
		return nil
	}
	return windows.TerminateProcess(t.proc, killedExitCode)
}

func (t *conptyTerminal) CloseBeforeDrain() bool { return true }

// finish releases the login's job. With endTree it first ends the console
// processes still in the job; GUI processes such as a browser stay (P-089).
func (t *conptyTerminal) finish(endTree bool) error {
	var err error
	if endTree {
		err = endConsoleProcesses(t.job, time.Now().Add(endTreeLimit))
	}
	return errors.Join(err, windows.CloseHandle(t.job))
}

// endTreePasses bounds how often the sweep lists the job again because the
// previous pass ended a process that may have started another one.
const endTreePasses = 8

// endConsoleProcesses ends the console processes in job and waits until
// they have exited or deadline passes.
func endConsoleProcesses(job windows.Handle, deadline time.Time) error {
	for range endTreePasses {
		ended, err := endConsolePass(job, deadline)
		if err != nil || ended == 0 {
			return err
		}
	}
	return fmt.Errorf("end login processes: console processes were still starting after %d passes", endTreePasses)
}

// endConsolePass terminates the console processes in job once, waits for
// them, and reports how many it ended.
func endConsolePass(job windows.Handle, deadline time.Time) (int, error) {
	pids, err := jobProcessIDs(job)
	if err != nil {
		return 0, fmt.Errorf("list login processes: %w", err)
	}
	var errs []error
	var waits []windows.Handle
	defer func() {
		for _, h := range waits {
			_ = windows.CloseHandle(h)
		}
	}()
	ended := 0
	for _, pid := range pids {
		h, err := windows.OpenProcess(windows.PROCESS_TERMINATE|windows.SYNCHRONIZE|windows.PROCESS_QUERY_LIMITED_INFORMATION, false, uint32(pid))
		if errors.Is(err, windows.ERROR_INVALID_PARAMETER) {
			continue // It exited after the list was taken.
		}
		if err != nil {
			errs = append(errs, fmt.Errorf("open login process %d: %w", pid, err))
			continue
		}
		// The id may belong to a new process once the listed one exited.
		if in, err := isProcessInJob(h, job); err != nil || !in {
			if err != nil {
				errs = append(errs, fmt.Errorf("check login process %d: %w", pid, err))
			}
			_ = windows.CloseHandle(h)
			continue
		}
		// An image that cannot be read is ended: the job holds only
		// processes the login started.
		if sub, err := processSubsystem(h); err == nil && sub == pe.IMAGE_SUBSYSTEM_WINDOWS_GUI {
			_ = windows.CloseHandle(h)
			continue
		}
		waits = append(waits, h)
		if err := windows.TerminateProcess(h, killedExitCode); err != nil {
			// A process that has already exited refuses termination;
			// the wait below tells the two cases apart.
			continue
		}
		ended++
	}
	for _, h := range waits {
		ms := max(time.Until(deadline), 0) / time.Millisecond
		if ev, err := windows.WaitForSingleObject(h, uint32(ms)); err != nil || ev != windows.WAIT_OBJECT_0 {
			var pid uint32
			pid, _ = windows.GetProcessId(h)
			errs = append(errs, fmt.Errorf("login process %d did not end", pid))
		}
	}
	return ended, errors.Join(errs...)
}

// jobProcessIDs lists the processes in job (JOBOBJECT_BASIC_PROCESS_ID_LIST:
// two DWORD counts, then ULONG_PTR ids).
func jobProcessIDs(job windows.Handle) ([]uintptr, error) {
	header := 8 / int(unsafe.Sizeof(uintptr(0)))
	n := 32
	for {
		buf := make([]uintptr, header+n)
		err := windows.QueryInformationJobObject(job, windows.JobObjectBasicProcessIdList, uintptr(unsafe.Pointer(&buf[0])), uint32(len(buf)*int(unsafe.Sizeof(buf[0]))), nil)
		counts := (*[2]uint32)(unsafe.Pointer(&buf[0]))
		if errors.Is(err, windows.ERROR_MORE_DATA) {
			n = int(counts[0]) + 16
			continue
		}
		if err != nil {
			return nil, err
		}
		return buf[header : header+int(counts[1])], nil
	}
}

var procIsProcessInJob = windows.NewLazySystemDLL("kernel32.dll").NewProc("IsProcessInJob")

func isProcessInJob(h, job windows.Handle) (bool, error) {
	var in int32
	r, _, err := procIsProcessInJob.Call(uintptr(h), uintptr(job), uintptr(unsafe.Pointer(&in)))
	if r == 0 {
		return false, err
	}
	return in != 0, nil
}

// processSubsystem reads the PE subsystem of the process's image. Tests
// replace it.
var processSubsystem = func(h windows.Handle) (uint16, error) {
	buf := make([]uint16, windows.MAX_LONG_PATH)
	n := uint32(len(buf))
	if err := windows.QueryFullProcessImageName(h, 0, &buf[0], &n); err != nil {
		return 0, err
	}
	f, err := pe.Open(windows.UTF16ToString(buf[:n]))
	if err != nil {
		return 0, err
	}
	defer f.Close()
	switch oh := f.OptionalHeader.(type) {
	case *pe.OptionalHeader32:
		return oh.Subsystem, nil
	case *pe.OptionalHeader64:
		return oh.Subsystem, nil
	}
	return 0, errors.New("the image has no optional header")
}
