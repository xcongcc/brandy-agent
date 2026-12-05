package piinfo

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"brandy-agent/internal/pitest"
	"brandy-agent/internal/probetest"
)

func TestMain(m *testing.M) {
	probetest.RunChild()
	if version := os.Getenv("BRANDY_AGENT_TEST_PI_VERSION"); version != "" && len(os.Args) == 2 && os.Args[1] == "--version" {
		fmt.Println(version)
		os.Exit(0)
	}
	os.Exit(m.Run())
}

func useVersionFixture(t *testing.T, version string) string {
	t.Helper()
	self, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	t.Setenv("BRANDY_AGENT_TEST_PI_VERSION", version)
	t.Setenv("GORACE", os.Getenv("GORACE")+" atexit_sleep_ms=0")
	return self
}

func TestParseVersion(t *testing.T) {
	cases := []struct {
		in   string
		want string
		ok   bool
	}{
		{"1.6.0", "1.6.0", true},
		{"pi 1.6.0\n", "1.6.0", true},
		{"v1.10.3-beta.1", "1.10.3", true},
		{"nope", "", false},
	}
	for _, c := range cases {
		v, ok := ParseVersion(c.in)
		if ok != c.ok {
			t.Fatalf("%q: ok=%v want %v", c.in, ok, c.ok)
		}
		if ok && v.String() != c.want {
			t.Fatalf("%q: got %s want %s", c.in, v, c.want)
		}
	}
}

func TestCompatibleBoundaries(t *testing.T) {
	cases := map[string]bool{
		"1.5.9": false,
		"1.6.0": true,
		"1.9.2": true,
		"2.0.0": false,
		"0.9.0": false,
	}
	for raw, want := range cases {
		v, ok := ParseVersion(raw)
		if !ok {
			t.Fatalf("parse %s", raw)
		}
		if got := Compatible(v); got != want {
			t.Fatalf("%s: got %v want %v", raw, got, want)
		}
	}
}

func TestDiscoverExplicitExecutable(t *testing.T) {
	path := useVersionFixture(t, "1.6.0")
	st := Discover(context.Background(), path)
	if !st.Found || !st.Compatible || st.Version != "1.6.0" || st.Source != "settings" {
		t.Fatalf("unexpected status: %+v", st)
	}
}

func TestDiscoverRejectsUnsupported(t *testing.T) {
	path := useVersionFixture(t, "2.1.0")
	st := Discover(context.Background(), path)
	if !st.Found || st.Compatible || st.Error == "" {
		t.Fatalf("unexpected status: %+v", st)
	}
}

func TestDiscoverExplicitDoesNotFallBack(t *testing.T) {
	t.Setenv("BRANDY_AGENT_PI", useVersionFixture(t, "1.6.0"))
	missing := filepath.Join(t.TempDir(), "missing-pi")
	st := Discover(context.Background(), missing)
	if st.Found {
		t.Fatalf("explicit path fell back to another pi: %+v", st)
	}
	if !strings.Contains(st.Error, missing) {
		t.Fatalf("error %q does not name the configured path", st.Error)
	}
}

// TestDiscoverFindsBunInstall installs pi as Bun does into a custom
// BUN_INSTALL: bin/pi, or bin/pi.exe on Windows.
func TestDiscoverFindsBunInstall(t *testing.T) {
	useVersionFixture(t, "1.7.0")
	bun := t.TempDir()
	if err := os.Mkdir(filepath.Join(bun, "bin"), 0o755); err != nil {
		t.Fatal(err)
	}
	path := pitest.InstallReadOnly(t, filepath.Join(bun, "bin", "pi"))
	pitest.AssertReadOnlyInstall(t, path)
	t.Setenv("BUN_INSTALL", bun)
	t.Setenv("BRANDY_AGENT_PI", "")
	t.Setenv("PATH", t.TempDir())
	st := Discover(context.Background(), "")
	if !st.Found || !st.Compatible || st.Path != path || st.Version != "1.7.0" || st.Source != "common" {
		t.Fatalf("unexpected status: %+v", st)
	}
}

func TestCheckReturnsWhenBackgroundChildHoldsOutput(t *testing.T) {
	type result struct {
		st  Status
		err error
	}
	r := probetest.HeldOutput(t, "1.6.3\n", func(pi string) func() result {
		return func() result {
			st, err := check(context.Background(), pi, "settings")
			return result{st, err}
		}
	})
	if r.err != nil || !r.st.Compatible || r.st.Version != "1.6.3" {
		t.Fatalf("check = %+v, %v", r.st, r.err)
	}
}
