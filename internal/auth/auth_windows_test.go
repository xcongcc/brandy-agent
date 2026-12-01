//go:build windows

package auth

import (
	"context"
	"fmt"
	"os"
	"os/exec"
	"os/signal"
	"regexp"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"

	"golang.org/x/sys/windows"
)

func init() {
	fixtureTree = startFixtureTree
	fixtureRole = runFixtureRole
}

// ignoreCloseEvent makes CTRL_CLOSE_EVENT block: Go maps it to SIGTERM and,
// while SIGTERM is handled, blocks the console control handler until
// Windows ends the process.
func ignoreCloseEvent() {
	signal.Notify(make(chan os.Signal, 1), syscall.SIGTERM)
}

// startFixtureTree runs for the "tree" and "stubborn" providers. It starts a
// detached stand-in for a browser, which must outlive the login, and for
// "stubborn" a console-attached child that ignores the close event, and makes
// the fixture itself ignore it too. It prints the process ids.
func startFixtureTree(provider string) {
	stubborn := provider == "stubborn"
	if stubborn || provider == "stubborn-root" {
		ignoreCloseEvent()
	}
	self, err := os.Executable()
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
	start := func(role string, flags uint32) int {
		cmd := exec.Command(self)
		cmd.Env = append(os.Environ(), "BRANDY_AGENT_TEST_AUTH_ROLE="+role)
		cmd.SysProcAttr = &syscall.SysProcAttr{CreationFlags: flags}
		if err := cmd.Start(); err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(1)
		}
		pid := cmd.Process.Pid
		_ = cmd.Process.Release()
		return pid
	}
	detached, child := 0, 0
	if provider != "stubborn-root" {
		detached = start("standin", windows.DETACHED_PROCESS)
	}
	if stubborn {
		child = start("stubborn-child", 0)
	}
	fmt.Printf("PIDS:fixture=%d,child=%d,detached=%d\n", os.Getpid(), child, detached)
}

func runFixtureRole(role string) {
	if role == "stubborn-child" {
		ignoreCloseEvent()
	}
	time.Sleep(10 * time.Minute)
}

var pidsLine = regexp.MustCompile(`PIDS:fixture=(\d+),child=(\d+),detached=(\d+)`)

type fixturePIDs struct{ fixture, child, detached int }

// openProcess opens pid for waiting and ending it. Opening it while it is
// known to run keeps a later check from seeing a reused id.
func openProcess(t *testing.T, pid int) windows.Handle {
	t.Helper()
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

func TestConptyProcessTree(t *testing.T) {
	self := setupFixture(t)
	wrapper := writeCmdWrapper(t, self)
	// Cancel and shutdown: closing the pseudoconsole, the kill fallback for
	// the login process, and the closing drain, plus slack for CI.
	limit := closeKillLimit + closingDrainLimit + 10*time.Second
	for _, tc := range []struct {
		name     string
		exe      string
		provider string
		end      string
	}{
		{name: "normal exit", exe: self, provider: "tree", end: "input"},
		{name: "normal exit through pi.cmd", exe: wrapper, provider: "tree", end: "input"},
		{name: "cancel", exe: self, provider: "stubborn", end: "cancel"},
		{name: "cancel through pi.cmd", exe: wrapper, provider: "stubborn", end: "cancel"},
		{name: "shutdown", exe: self, provider: "stubborn", end: "shutdown"},
		{name: "shutdown through pi.cmd", exe: wrapper, provider: "stubborn", end: "shutdown"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			l := newManager(t)
			l.m.exec = func(context.Context) (string, error) { return tc.exe, nil }
			info, err := l.m.Start(t.Context(), tc.provider, false)
			if err != nil {
				t.Fatal(err)
			}
			l.info = info

			var out strings.Builder
			var pids fixturePIDs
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
			pids.fixture, _ = strconv.Atoi(m[1])
			pids.child, _ = strconv.Atoi(m[2])
			pids.detached, _ = strconv.Atoi(m[3])
			fixture := openProcess(t, pids.fixture)
			detached := openProcess(t, pids.detached)
			var child windows.Handle
			if pids.child != 0 {
				child = openProcess(t, pids.child)
			}

			begin := time.Now()
			switch tc.end {
			case "input":
				if err := l.m.Write(info.ID, "hello\r"); err != nil {
					t.Fatal(err)
				}
				rest, exit := l.untilExit(30 * time.Second)
				out.WriteString(rest)
				if exit.Code != 0 || exit.Err != "" {
					t.Fatalf("exit = %+v; output %q", exit, out.String())
				}
				if !strings.Contains(plainText(out.String()), "got:hello") {
					t.Fatalf("missing echo before exit: %q", out.String())
				}
			case "cancel":
				if err := l.m.Cancel(info.ID); err != nil {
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
			if !exitsWithin(fixture, limit) {
				t.Fatal("the fixture is still running")
			}
			if child != 0 && !exitsWithin(child, limit) {
				t.Fatal("the console-attached child is still running")
			}
			if exitsWithin(detached, 0) {
				t.Fatal("the detached stand-in for the browser was ended")
			}
		})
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
