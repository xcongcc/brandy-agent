// Package gittest puts a fake git first on PATH. The fake is an installation of the
// test binary named git (git.exe on Windows, where PATHEXT would never find a
// shell script): it appends its arguments to a log and then fails, or passes
// the call on to the real git. The importing package's TestMain calls
// RunChild first. Only tests import this package, so it is not linked into
// the app.
package gittest

import (
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"brandy-agent/internal/pitest"
)

const (
	logEnv        = "BRANDY_AGENT_TEST_FAKE_GIT_LOG"
	realEnv       = "BRANDY_AGENT_TEST_FAKE_GIT_REAL"
	completionEnv = "BRANDY_AGENT_TEST_FAKE_GIT_COMPLETION"
)

// OnPath puts the fake git first on PATH for the rest of the test and
// returns its log, which gets one line of space-separated arguments per call
// and does not exist until the first call. With an empty real the fake exits
// 1; otherwise it runs the git at real with the same arguments, input and
// output, and exits with its status. The test cannot run in parallel.
func OnPath(t *testing.T, real string) (log string) {
	t.Helper()
	return onPath(t, real, pitest.Copy)
}

func onPath(t *testing.T, real string, install func(*testing.T, string) string) (log string) {
	t.Helper()
	bin := t.TempDir()
	install(t, filepath.Join(bin, "git"))
	log = filepath.Join(t.TempDir(), "git.log")
	t.Setenv(logEnv, log)
	t.Setenv(realEnv, real)
	t.Setenv("GORACE", os.Getenv("GORACE")+" atexit_sleep_ms=0")
	t.Setenv("PATH", bin+string(os.PathListSeparator)+os.Getenv("PATH"))
	return log
}

// OnPathWithCompletion uses a read-only installation and also returns a
// sidecar for completed real Git runs. No record means completion was not
// observed, not that Git never ran.
func OnPathWithCompletion(t *testing.T, real string) (log, completion string) {
	t.Helper()
	log = onPath(t, real, func(t *testing.T, path string) string {
		installed := pitest.InstallReadOnly(t, path)
		pitest.AssertReadOnlyInstall(t, installed)
		return installed
	})
	completion = log + ".done"
	t.Setenv(completionEnv, completion)
	return log, completion
}

// RunChild plays the fake git and exits when this process is the copy OnPath
// made, and returns at once otherwise.
func RunChild() {
	log := os.Getenv(logEnv)
	if log == "" {
		return
	}
	self, err := os.Executable()
	if err != nil || strings.TrimSuffix(strings.ToLower(filepath.Base(self)), ".exe") != "git" {
		return
	}
	if err := appendLine(log, strings.Join(os.Args[1:], " ")); err != nil {
		fmt.Fprintln(os.Stderr, "fake git:", err)
		os.Exit(1)
	}
	real := os.Getenv(realEnv)
	if real == "" {
		os.Exit(1)
	}
	cmd := exec.Command(real, os.Args[1:]...)
	cmd.Stdin, cmd.Stdout, cmd.Stderr = os.Stdin, os.Stdout, os.Stderr
	completion := os.Getenv(completionEnv)
	var started time.Time
	if completion == log+".done" {
		started = time.Now()
	}
	err = cmd.Run()
	var exit *exec.ExitError
	exited := errors.As(err, &exit)
	if !started.IsZero() {
		elapsed := time.Since(started)
		outcome := "ok"
		if exited {
			outcome = fmt.Sprintf("exit=%d", exit.ExitCode())
		} else if err != nil {
			outcome = fmt.Sprintf("run-error=%T", err)
		}
		// Best effort: never change the forwarded streams or exit status.
		_ = appendLine(completion, fmt.Sprintf("duration=%s outcome=%s", elapsed, outcome))
	}
	if exited {
		os.Exit(exit.ExitCode())
	}
	if err != nil {
		fmt.Fprintln(os.Stderr, "fake git:", err)
		os.Exit(1)
	}
	os.Exit(0)
}

func appendLine(path, line string) error {
	f, err := os.OpenFile(path, os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o600)
	if err != nil {
		return err
	}
	_, err = f.WriteString(line + "\n")
	return errors.Join(err, f.Close())
}
