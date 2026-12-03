//go:build windows

package auth

import (
	"context"
	"debug/pe"
	"encoding/binary"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync/atomic"
	"syscall"
	"testing"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
)

func init() {
	fixtureTree = startFixtureTree
	fixtureRole = runFixtureRole
}

// Environment of the tree fixtures. The parent test sets them before its
// parallel subtests start.
const (
	// guiStandinEnv names a copy of the test binary marked as a GUI
	// application, the stand-in for a browser.
	guiStandinEnv = "BRANDY_AGENT_TEST_AUTH_GUI"
	// lateEventPrefixEnv is the prefix of the named event a late child sets
	// once it runs; the provider "late.<n>" appends n.
	lateEventPrefixEnv = "BRANDY_AGENT_TEST_AUTH_LATE_PREFIX"
	// lateEventEnv is the full event name, passed to the late child.
	lateEventEnv = "BRANDY_AGENT_TEST_AUTH_LATE_EVENT"
)

// ignoreCloseEvent makes CTRL_CLOSE_EVENT block: Go maps it to SIGTERM and,
// while SIGTERM is handled, blocks the console control handler until
// Windows ends the process.
func ignoreCloseEvent() chan os.Signal {
	ch := make(chan os.Signal, 1)
	signal.Notify(ch, syscall.SIGTERM)
	return ch
}

func fail(err error) {
	fmt.Fprintln(os.Stderr, err)
	os.Exit(1)
}

// startFixtureTree runs for the providers other than "test" and prints the
// process ids. Every provider except "stubborn-root" starts a GUI stand-in
// for a browser, which must outlive the login.
//
//   - "tree" also starts a console helper without a console
//     (DETACHED_PROCESS), like a node helper spawned with detached: true.
//   - "stubborn" starts a console-attached child that ignores the close
//     event and makes the fixture ignore it too.
//   - "stubborn-root" only makes the fixture ignore the close event.
//   - "detached" starts the console helper without a console.
//   - "late.<n>" makes the fixture ignore the close event and starts a
//     child that ignores it too, suspended: it has not connected to the
//     console yet. The fixture resumes it when its own close event arrives,
//     after conhost took the list of processes to close. The child sets the
//     event named by lateEventPrefixEnv plus n once it runs.
func startFixtureTree(provider string) {
	kind, n, _ := strings.Cut(provider, ".")
	self, err := os.Executable()
	if err != nil {
		fail(err)
	}
	start := func(exe, role string, flags uint32) int {
		cmd := exec.Command(exe)
		cmd.Env = append(os.Environ(), "BRANDY_AGENT_TEST_AUTH_ROLE="+role)
		cmd.SysProcAttr = &syscall.SysProcAttr{CreationFlags: flags}
		if err := cmd.Start(); err != nil {
			fail(err)
		}
		pid := cmd.Process.Pid
		_ = cmd.Process.Release()
		return pid
	}
	var pids struct{ child, gui, detached, late int }
	if kind != "stubborn-root" {
		pids.gui = start(os.Getenv(guiStandinEnv), "standin", 0)
	}
	switch kind {
	case "tree", "detached":
		pids.detached = start(self, "standin", windows.DETACHED_PROCESS)
	case "stubborn":
		ignoreCloseEvent()
		pids.child = start(self, "stubborn-child", 0)
	case "stubborn-root":
		ignoreCloseEvent()
	case "late":
		closing := ignoreCloseEvent()
		pid, thread := startSuspended(self, os.Getenv(lateEventPrefixEnv)+n)
		pids.late = pid
		go func() {
			<-closing
			_, _ = windows.ResumeThread(thread)
		}()
	}
	fmt.Printf("PIDS:fixture=%d,child=%d,gui=%d,detached=%d,late=%d\n", os.Getpid(), pids.child, pids.gui, pids.detached, pids.late)
}

// startSuspended starts the late child with CREATE_SUSPENDED and returns its
// id and main thread. os/exec cannot resume a suspended process.
func startSuspended(self, event string) (int, windows.Handle) {
	os.Setenv("BRANDY_AGENT_TEST_AUTH_ROLE", "late-child")
	os.Setenv(lateEventEnv, event)
	defer os.Unsetenv("BRANDY_AGENT_TEST_AUTH_ROLE")
	defer os.Unsetenv(lateEventEnv)
	app, err := windows.UTF16PtrFromString(self)
	if err != nil {
		fail(err)
	}
	cmdLine, err := windows.UTF16PtrFromString(windows.EscapeArg(self))
	if err != nil {
		fail(err)
	}
	si := windows.StartupInfo{Cb: uint32(unsafe.Sizeof(windows.StartupInfo{}))}
	var pi windows.ProcessInformation
	if err := windows.CreateProcess(app, cmdLine, nil, nil, false, windows.CREATE_SUSPENDED, nil, nil, &si, &pi); err != nil {
		fail(err)
	}
	_ = windows.CloseHandle(pi.Process)
	return int(pi.ProcessId), pi.Thread
}

func runFixtureRole(role string) {
	switch role {
	case "stubborn-child":
		ignoreCloseEvent()
	case "late-child":
		ignoreCloseEvent()
		name, err := windows.UTF16PtrFromString(os.Getenv(lateEventEnv))
		if err != nil {
			fail(err)
		}
		ev, err := windows.OpenEvent(windows.EVENT_MODIFY_STATE, false, name)
		if err != nil {
			fail(err)
		}
		_ = windows.SetEvent(ev)
		_ = windows.CloseHandle(ev)
	}
	time.Sleep(10 * time.Minute)
}

var pidsLine = regexp.MustCompile(`PIDS:fixture=(\d+),child=(\d+),gui=(\d+),detached=(\d+),late=(\d+)`)

// openProcess opens pid for waiting and ending it. Opening it while it is
// known to run keeps a later check from seeing a reused id. pid 0 returns 0.
func openProcess(t *testing.T, pid int) windows.Handle {
	t.Helper()
	if pid == 0 {
		return 0
	}
	h, err := windows.OpenProcess(windows.SYNCHRONIZE|windows.PROCESS_TERMINATE|windows.PROCESS_QUERY_LIMITED_INFORMATION, false, uint32(pid))
	if err != nil {
		t.Fatalf("open process %d: %v", pid, err)
	}
	t.Cleanup(func() {
		_ = windows.TerminateProcess(h, 1)
		_ = windows.CloseHandle(h)
	})
	return h
}

// exitsWithin reports whether the process ends within d.
func exitsWithin(h windows.Handle, d time.Duration) bool {
	ev, err := windows.WaitForSingleObject(h, uint32(d/time.Millisecond))
	return err == nil && ev == windows.WAIT_OBJECT_0
}

// writeGUIStandin copies the test binary and marks the copy as a GUI
// application: the PE optional header's Subsystem field, at the same offset
// in PE32 and PE32+, becomes IMAGE_SUBSYSTEM_WINDOWS_GUI.
func writeGUIStandin(t *testing.T, self string) string {
	t.Helper()
	b, err := os.ReadFile(self)
	if err != nil {
		t.Fatal(err)
	}
	peOffset := int(binary.LittleEndian.Uint32(b[0x3c:]))
	// Signature (4 bytes), file header (20 bytes), then Subsystem at 68.
	binary.LittleEndian.PutUint16(b[peOffset+4+20+68:], pe.IMAGE_SUBSYSTEM_WINDOWS_GUI)
	path := filepath.Join(t.TempDir(), "gui-standin.exe")
	if err := os.WriteFile(path, b, 0o755); err != nil {
		t.Fatal(err)
	}
	return path
}

// lateEvents numbers the late children's events across -count runs.
var lateEvents atomic.Int64

// setupTreeFixture sets up the fixture environment for the process tree
// tests. Call it before starting parallel subtests.
func setupTreeFixture(t *testing.T) (self, wrapper string) {
	t.Helper()
	self = setupFixture(t)
	t.Setenv(guiStandinEnv, writeGUIStandin(t, self))
	t.Setenv(lateEventPrefixEnv, fmt.Sprintf(`Local\brandy-auth-late-%d-`, os.Getpid()))
	return self, writeCmdWrapper(t, self)
}

// treeProcs are the processes a tree fixture started, opened while they run.
type treeProcs struct {
	fixture, child, gui, detached, late windows.Handle
	// lateEvent is set once the late child runs.
	lateEvent windows.Handle
}

// startTree starts a login with a tree fixture provider and waits for its
// prompt and process ids.
func startTree(t *testing.T, exe, kind string) (*lifecycle, treeProcs) {
	t.Helper()
	var procs treeProcs
	provider := kind
	if kind == "late" {
		n := lateEvents.Add(1)
		provider = fmt.Sprintf("late.%d", n)
		name, err := windows.UTF16PtrFromString(os.Getenv(lateEventPrefixEnv) + strconv.FormatInt(n, 10))
		if err != nil {
			t.Fatal(err)
		}
		procs.lateEvent, err = windows.CreateEvent(nil, 1, 0, name)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = windows.CloseHandle(procs.lateEvent) })
	}
	l := newManager(t)
	l.m.exec = func(context.Context) (string, error) { return exe, nil }
	info, err := l.m.Start(t.Context(), provider, false)
	if err != nil {
		t.Fatal(err)
	}
	l.info = info

	var out strings.Builder
	deadline := time.Now().Add(30 * time.Second)
	for !strings.Contains(plainText(out.String()), "Login prompt") {
		e := l.next(time.Until(deadline))
		if e.exit != nil {
			t.Fatalf("login exited early: %+v; output %q", *e.exit, out.String())
		}
		out.WriteString(e.data)
	}
	m := pidsLine.FindStringSubmatch(plainText(out.String()))
	if m == nil {
		t.Fatalf("no process ids in %q", out.String())
	}
	pid := func(i int) int {
		n, _ := strconv.Atoi(m[i])
		return n
	}
	procs.fixture = openProcess(t, pid(1))
	procs.child = openProcess(t, pid(2))
	procs.gui = openProcess(t, pid(3))
	procs.detached = openProcess(t, pid(4))
	procs.late = openProcess(t, pid(5))
	return l, procs
}

func TestConptyProcessTree(t *testing.T) {
	self, wrapper := setupTreeFixture(t)
	// Cancel and shutdown: closing the pseudoconsole, the kill fallback for
	// the login process, and the closing drain, plus slack for CI.
	limit := closeKillLimit + closingDrainLimit + 10*time.Second
	for _, tc := range []struct {
		name string
		exe  string
		kind string
		end  string
	}{
		{name: "normal exit", exe: self, kind: "tree", end: "input"},
		{name: "normal exit through pi.cmd", exe: wrapper, kind: "tree", end: "input"},
		{name: "cancel", exe: self, kind: "stubborn", end: "cancel"},
		{name: "cancel through pi.cmd", exe: wrapper, kind: "stubborn", end: "cancel"},
		{name: "shutdown", exe: self, kind: "stubborn", end: "shutdown"},
		{name: "shutdown through pi.cmd", exe: wrapper, kind: "stubborn", end: "shutdown"},
		{name: "cancel detached", exe: self, kind: "detached", end: "cancel"},
		{name: "shutdown detached through pi.cmd", exe: wrapper, kind: "detached", end: "shutdown"},
		{name: "cancel late", exe: self, kind: "late", end: "cancel"},
		{name: "cancel late through pi.cmd", exe: wrapper, kind: "late", end: "cancel"},
		{name: "shutdown late through pi.cmd", exe: wrapper, kind: "late", end: "shutdown"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			l, procs := startTree(t, tc.exe, tc.kind)

			begin := time.Now()
			switch tc.end {
			case "input":
				if err := l.m.Write(l.info.ID, "hello\r"); err != nil {
					t.Fatal(err)
				}
				out, exit := l.untilExit(30 * time.Second)
				if exit.Code != 0 || exit.Err != "" {
					t.Fatalf("exit = %+v; output %q", exit, out)
				}
				if !strings.Contains(plainText(out), "got:hello") {
					t.Fatalf("missing echo before exit: %q", out)
				}
				if !exitsWithin(procs.fixture, limit) {
					t.Error("the fixture is still running")
				}
				// A normal exit ends nothing: pi owns what it leaves behind.
				if exitsWithin(procs.detached, 0) {
					t.Error("the console helper without a console was ended")
				}
			case "cancel":
				if err := l.m.Cancel(l.info.ID); err != nil {
					t.Fatal(err)
				}
				_, exit := l.untilExit(limit)
				t.Logf("cancel reported exit %+v after %v", exit, time.Since(begin))
			case "shutdown":
				l.m.shutdown()
				if elapsed := time.Since(begin); elapsed > limit {
					t.Fatalf("shutdown took %v, want at most %v", elapsed, limit)
				}
				_, exit := l.untilExit(time.Second)
				t.Logf("shutdown reported exit %+v after %v", exit, time.Since(begin))
			}
			if tc.end != "input" {
				// Every console process of the login has ended by the time
				// the exit is reported.
				for _, p := range []struct {
					name string
					h    windows.Handle
				}{
					{"the fixture", procs.fixture},
					{"the console-attached child", procs.child},
					{"the console helper without a console", procs.detached},
					{"the late console child", procs.late},
				} {
					if p.h != 0 && !exitsWithin(p.h, 0) {
						t.Errorf("%s is still running after the exit was reported", p.name)
					}
				}
			}
			if procs.late != 0 {
				// The late child either connected to the closing console and
				// ran, or failed to start. Waiting on the process as well
				// returns at once when it has ended.
				_, _ = windows.WaitForMultipleObjects([]windows.Handle{procs.lateEvent, procs.late}, false, 5000)
				t.Logf("late child ran: %v", exitsWithin(procs.lateEvent, 0))
			}
			if exitsWithin(procs.gui, 0) {
				t.Error("the GUI stand-in for the browser was ended")
			}
		})
	}
}

// TestCancelEndsProcessWhoseImageCannotBeRead checks that the sweep ends a
// process in the login's job whose image it cannot read, even a GUI one:
// the job holds only processes the login started. It is not parallel
// because it replaces processSubsystem.
func TestCancelEndsProcessWhoseImageCannotBeRead(t *testing.T) {
	self, _ := setupTreeFixture(t)
	prev := processSubsystem
	processSubsystem = func(windows.Handle) (uint16, error) { return 0, errors.New("injected: image not readable") }
	t.Cleanup(func() { processSubsystem = prev })

	l, procs := startTree(t, self, "tree")
	if err := l.m.Cancel(l.info.ID); err != nil {
		t.Fatal(err)
	}
	_, exit := l.untilExit(closeKillLimit + closingDrainLimit + 10*time.Second)
	t.Logf("cancel reported exit %+v", exit)
	if !exitsWithin(procs.gui, 0) {
		t.Error("the GUI stand-in with an unreadable image is still running")
	}
	if !exitsWithin(procs.detached, 0) {
		t.Error("the console helper without a console is still running")
	}
}

// TestCancelFallbackEndsStubbornLogin shortens closeKillLimit so the
// TerminateProcess fallback, not conhost, ends a login process that ignores
// the close event. It is not parallel because it changes closeKillLimit.
func TestCancelFallbackEndsStubbornLogin(t *testing.T) {
	self := setupFixture(t)
	prev := closeKillLimit
	closeKillLimit = time.Second
	t.Cleanup(func() { closeKillLimit = prev })

	l := newManager(t)
	l.m.exec = func(context.Context) (string, error) { return self, nil }
	info, err := l.m.Start(t.Context(), "stubborn-root", false)
	if err != nil {
		t.Fatal(err)
	}
	var out strings.Builder
	deadline := time.Now().Add(30 * time.Second)
	for !strings.Contains(plainText(out.String()), "Login prompt") {
		e := l.next(time.Until(deadline))
		if e.exit != nil {
			t.Fatalf("login exited early: %+v; output %q", *e.exit, out.String())
		}
		out.WriteString(e.data)
	}
	m := pidsLine.FindStringSubmatch(plainText(out.String()))
	if m == nil {
		t.Fatalf("no process ids in %q", out.String())
	}
	pid, _ := strconv.Atoi(m[1])
	fixture := openProcess(t, pid)

	begin := time.Now()
	if err := l.m.Cancel(info.ID); err != nil {
		t.Fatal(err)
	}
	_, exit := l.untilExit(closeKillLimit + closingDrainLimit + 5*time.Second)
	elapsed := time.Since(begin)
	t.Logf("cancel reported exit %+v after %v", exit, elapsed)
	if exit.Code != killedExitCode || exit.Err != fmt.Sprintf("exit status %d", killedExitCode) {
		t.Fatalf("exit = %+v, want the fallback's code %d", exit, killedExitCode)
	}
	if elapsed < closeKillLimit || elapsed > closeKillLimit+5*time.Second {
		t.Fatalf("exit reported after %v, want shortly after the %v kill limit", elapsed, closeKillLimit)
	}
	if !exitsWithin(fixture, 0) {
		t.Fatal("the fixture is still running")
	}
}
