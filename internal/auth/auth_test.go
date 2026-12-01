package auth

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"strconv"
	"strings"
	"testing"
	"time"
)

const loginFixturePath = "/brandy-agent-test/login-fixture"

// Platform fixture hooks. auth_windows_test.go sets them.
var (
	// fixtureTree starts the extra processes for a fixture provider other
	// than "test" and prints their ids.
	fixtureTree func(provider string)
	// fixtureRole runs a helper process the tree fixture started.
	fixtureRole func(role string)
)

func TestMain(m *testing.M) {
	if os.Getenv("BRANDY_AGENT_TEST_AUTH_FIXTURE") == "1" {
		runFixture()
	}
	os.Exit(m.Run())
}

func runFixture() {
	if role := os.Getenv("BRANDY_AGENT_TEST_AUTH_ROLE"); role != "" && fixtureRole != nil {
		fixtureRole(role)
		os.Exit(0)
	}
	switch {
	case len(os.Args) == 3 && (os.Args[1] == "-lic" || os.Args[1] == "-lc"):
		fmt.Println("__BRANDY_AGENT_LOGIN_PATH__" + loginFixturePath)
		os.Exit(0)
	case len(os.Args) == 4 && os.Args[1] == "auth" && os.Args[2] == "login":
		if os.Getenv("BRANDY_AGENT_TEST_AUTH_CHECK_PATH") == "1" {
			first, _, _ := strings.Cut(os.Getenv("PATH"), string(os.PathListSeparator))
			if first != loginFixturePath {
				fmt.Fprintln(os.Stderr, "login shell fixture did not prepend PATH")
				os.Exit(1)
			}
		}
		if provider := os.Args[3]; provider != "test" {
			fixtureTree(provider)
		}
		fmt.Println("Login prompt")
		line, err := bufio.NewReader(os.Stdin).ReadString('\n')
		if err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(1)
		}
		fmt.Println("got:" + strings.TrimRight(line, "\r\n"))
		os.Exit(0)
	}
}

// setupFixture makes the test binary act as pi and as the login shell.
func setupFixture(t *testing.T) string {
	t.Helper()
	self, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	t.Setenv("SHELL", self)
	t.Setenv("BRANDY_AGENT_TEST_AUTH_FIXTURE", "1")
	t.Setenv("GORACE", os.Getenv("GORACE")+" atexit_sleep_ms=0")
	return self
}

// writeCmdWrapper writes a pi.cmd-style batch file that runs exe, in a
// directory whose name contains a space.
func writeCmdWrapper(t *testing.T, exe string) string {
	t.Helper()
	dir := filepath.Join(t.TempDir(), "pi shim")
	if err := os.Mkdir(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(dir, "pi.cmd")
	script := "@echo off\r\n\"" + exe + "\" %*\r\nexit /b %ERRORLEVEL%\r\n"
	if err := os.WriteFile(path, []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	return path
}

var (
	cursorForward = regexp.MustCompile(`\x1b\[(\d*)C`)
	escapeSeq     = regexp.MustCompile(`\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-Z\\-_]`)
)

// plainText removes terminal control sequences. ConPTY redraws the screen
// with escape sequences and may move the cursor instead of writing spaces.
func plainText(s string) string {
	s = cursorForward.ReplaceAllStringFunc(s, func(m string) string {
		n, err := strconv.Atoi(cursorForward.FindStringSubmatch(m)[1])
		if err != nil {
			n = 1
		}
		return strings.Repeat(" ", n)
	})
	return strings.ReplaceAll(escapeSeq.ReplaceAllString(s, ""), "\r", "")
}

func TestLoginPtyRoundTrip(t *testing.T) {
	self := setupFixture(t)
	if runtime.GOOS != "windows" {
		// Windows keeps the inherited PATH; elsewhere sign-in must use the
		// login shell's PATH.
		t.Setenv("BRANDY_AGENT_TEST_AUTH_CHECK_PATH", "1")
	}
	type testCase struct {
		name      string
		exe       string
		sendInput bool
	}
	cases := []testCase{
		{name: "round trip", exe: self, sendInput: true},
		{name: "cleanup while waiting for input", exe: self},
	}
	if runtime.GOOS == "windows" {
		wrapper := writeCmdWrapper(t, self)
		cases = append(cases,
			testCase{name: "round trip through pi.cmd", exe: wrapper, sendInput: true},
			testCase{name: "cleanup through pi.cmd", exe: wrapper},
		)
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if runtime.GOOS != "windows" {
				t.Setenv("PATH", "/usr/bin:/bin") // Do not let the host PATH satisfy the fixture assertion.
			}
			testLoginPty(t, tc.exe, tc.sendInput)
		})
	}
}

func testLoginPty(t *testing.T, exe string, sendInput bool) {
	t.Helper()
	type event struct {
		id   string
		data string
		exit *Exit
	}
	events := make(chan event, 1)
	exited := make(chan struct{})
	ctx := t.Context()
	publish := func(e event) {
		select {
		case events <- e:
		case <-ctx.Done():
		}
	}
	m := New(func(context.Context) (string, error) { return exe, nil }, func(o Output) { publish(event{id: o.ID, data: o.Data}) }, func(e Exit) {
		publish(event{id: e.ID, exit: &e})
		close(exited)
	})
	info, err := m.Start(t.Context(), "test", false)
	if err != nil {
		t.Fatal(err)
	}
	// Covers the closing drain and the kill fallback on Windows.
	maxWait := 5 * time.Second
	if runtime.GOOS == "windows" {
		maxWait = closeKillLimit + closingDrainLimit + 5*time.Second
	}
	t.Cleanup(func() {
		done := make(chan struct{})
		go func() {
			m.shutdown()
			close(done)
		}()
		select {
		case <-done:
		case <-time.After(maxWait):
			t.Error("shutdown did not return")
		}
		select {
		case <-exited:
		case <-time.After(maxWait):
			t.Error("login process did not stop during cleanup")
		}
	})

	var out strings.Builder
	next := func(deadline <-chan time.Time, phase string) event {
		t.Helper()
		select {
		case e := <-events:
			if e.id != info.ID {
				t.Fatalf("event belongs to login %q, want %q", e.id, info.ID)
			}
			out.WriteString(e.data)
			return e
		case <-deadline:
			t.Fatalf("timed out waiting for %s; output: %q", phase, out.String())
			return event{}
		}
	}
	promptDeadline := time.NewTimer(maxWait)
	defer promptDeadline.Stop()
	for !strings.Contains(plainText(out.String()), "Login prompt") {
		if e := next(promptDeadline.C, "login prompt"); e.exit != nil {
			t.Fatalf("login exited before the prompt: %+v; output: %q", *e.exit, out.String())
		}
	}
	if !sendInput {
		return // The fixture is blocked on stdin until cleanup stops it.
	}
	input := "hello\n"
	if runtime.GOOS == "windows" {
		input = "hello\r" // The Enter key in a console.
	}
	if err := m.Write(info.ID, input); err != nil {
		t.Fatal(err)
	}
	exitDeadline := time.NewTimer(maxWait)
	defer exitDeadline.Stop()
	for {
		e := next(exitDeadline.C, "login exit")
		if e.exit == nil {
			continue
		}
		if e.exit.Code != 0 || e.exit.Err != "" {
			t.Fatalf("login exit: %+v; output: %q", *e.exit, out.String())
		}
		if !strings.Contains(plainText(out.String()), "got:hello") {
			t.Fatalf("missing echo before exit: %q", out.String())
		}
		return
	}
}

func TestSupportedFollowsPlatform(t *testing.T) {
	for _, tc := range []struct {
		goos   string
		conpty bool
		want   bool
	}{
		{goos: "windows", conpty: true, want: true},
		{goos: "windows", conpty: false, want: false},
		{goos: "darwin", want: true},
		{goos: "linux", want: true},
	} {
		t.Run(fmt.Sprintf("%s conpty=%v", tc.goos, tc.conpty), func(t *testing.T) {
			prevGOOS, prevConpty := goos, pseudoConsoleAvailable
			goos, pseudoConsoleAvailable = tc.goos, func() bool { return tc.conpty }
			t.Cleanup(func() { goos, pseudoConsoleAvailable = prevGOOS, prevConpty })
			if got := Supported(); got != tc.want {
				t.Fatalf("Supported() = %v, want %v", got, tc.want)
			}
		})
	}
}

func TestStartRejectsWindowsWithoutConpty(t *testing.T) {
	prevGOOS, prevConpty := goos, pseudoConsoleAvailable
	goos, pseudoConsoleAvailable = "windows", func() bool { return false }
	t.Cleanup(func() { goos, pseudoConsoleAvailable = prevGOOS, prevConpty })
	called := false
	m := New(func(context.Context) (string, error) {
		called = true
		return "pi", nil
	}, func(Output) { t.Error("unexpected output") }, func(Exit) { t.Error("unexpected exit") })
	info, err := m.Start(t.Context(), "anthropic", false)
	if !errors.Is(err, ErrUnsupported) {
		t.Fatalf("Start error = %v, want ErrUnsupported", err)
	}
	if info != (Info{}) {
		t.Fatalf("Start info = %+v, want zero", info)
	}
	if called {
		t.Fatal("Start resolved pi without ConPTY")
	}
}
