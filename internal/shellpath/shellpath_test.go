package shellpath

import (
	"fmt"
	"os"
	"runtime"
	"sync"
	"testing"

	"brandy-agent/internal/probetest"
)

func TestMain(m *testing.M) {
	probetest.RunChild()
	if path := os.Getenv("BRANDY_AGENT_TEST_LOGIN_PATH"); path != "" && len(os.Args) == 3 && (os.Args[1] == "-lic" || os.Args[1] == "-lc") {
		fmt.Println(marker + path)
		os.Exit(0)
	}
	os.Exit(m.Run())
}

func TestParseTakesLastMarker(t *testing.T) {
	out := []byte("profile banner\n" + marker + "/before\n" + marker + "/one:/two\n")
	if got := parse(out); got != "/one:/two" {
		t.Fatalf("parse = %q", got)
	}
	if got := parse([]byte("no marker /bin")); got != "" {
		t.Fatalf("parse without marker = %q", got)
	}
}

func TestMergeDeduplicates(t *testing.T) {
	var got, want string
	if runtime.GOOS == "windows" {
		got = merge(`C:\a;C:\b`, `C:\b;C:\c`)
		want = `C:\a;C:\b;C:\c`
	} else {
		got = merge("/a:/b", "/b:/c")
		want = "/a:/b:/c"
	}
	if got != want {
		t.Fatalf("merge = %q want %q", got, want)
	}
}

func TestLoginReadsFakeShell(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("shell script fixture")
	}
	useLoginShellFixture(t, "/fake/bin:/usr/bin")
	if got := Login(); got != "/fake/bin:/usr/bin" {
		t.Fatalf("Login = %q", got)
	}
}

func TestApplyPrependsLoginPath(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("login shell resolution is POSIX only")
	}
	useLoginShellFixture(t, "/login/bin")
	t.Setenv("PATH", "/usr/bin:/bin")
	if got := Apply(); got != "/login/bin:/usr/bin:/bin" {
		t.Fatalf("Apply = %q", got)
	}
	if got := os.Getenv("PATH"); got != "/login/bin:/usr/bin:/bin" {
		t.Fatalf("process PATH = %q", got)
	}
}

func useLoginShellFixture(t *testing.T, loginPath string) {
	t.Helper()
	self, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	t.Setenv("SHELL", self)
	t.Setenv("BRANDY_AGENT_TEST_LOGIN_PATH", loginPath)
	// The race runtime's exit sleep would count against the child's probe deadline.
	t.Setenv("GORACE", os.Getenv("GORACE")+" atexit_sleep_ms=0")
	resetForTest()
	t.Cleanup(resetForTest)
}

func resetForTest() {
	once = sync.Once{}
	loginPath = ""
}

func TestReadReturnsWhenBackgroundChildHoldsStdout(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("shell script fixture")
	}
	got := probetest.HeldOutput(t, "\n"+marker+"/helper/bin\n", func(shell string) func() string {
		t.Setenv("SHELL", shell)
		return func() string { return read([]string{"-lic"}) }
	})
	if got != "/helper/bin" {
		t.Fatalf("read = %q", got)
	}
}
