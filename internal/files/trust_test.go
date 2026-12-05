package files

import (
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"brandy-agent/internal/gittest"
	"brandy-agent/internal/ostest"
)

// gitRepo creates a repository with a committed tracked.txt, an untracked
// new.txt, and an ignored ignored.txt, using git's absolute path resolved
// before the test changes PATH. A directory walk lists ignored.txt; git does
// not.
func gitRepo(t *testing.T) (dir, gitPath string) {
	t.Helper()
	gitPath, err := exec.LookPath("git")
	if err != nil {
		t.Skip("git not installed")
	}
	ostest.SetHome(t, t.TempDir())
	t.Setenv("GIT_CONFIG_GLOBAL", os.DevNull)
	t.Setenv("GIT_CONFIG_NOSYSTEM", "1")
	dir = t.TempDir()
	run := func(args ...string) {
		t.Helper()
		cmd := exec.Command(gitPath, append([]string{"-C", dir}, args...)...)
		cmd.Env = append(os.Environ(), "GIT_AUTHOR_NAME=t", "GIT_AUTHOR_EMAIL=t@t", "GIT_COMMITTER_NAME=t", "GIT_COMMITTER_EMAIL=t@t")
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("git %v: %v %s", args, err, out)
		}
	}
	run("init", "-q")
	writeTestFile(t, filepath.Join(dir, ".gitignore"), "ignored.txt\n")
	writeTestFile(t, filepath.Join(dir, "tracked.txt"), "x\n")
	run("add", ".gitignore", "tracked.txt")
	run("commit", "-qm", "init")
	writeTestFile(t, filepath.Join(dir, "new.txt"), "x\n")
	writeTestFile(t, filepath.Join(dir, "ignored.txt"), "x\n")
	return dir, gitPath
}

func TestMain(m *testing.M) {
	gittest.RunChild()
	os.Exit(m.Run())
}

func logLines(path string) []string {
	data, err := os.ReadFile(path)
	if err != nil {
		return nil
	}
	return strings.Split(strings.TrimSpace(string(data)), "\n")
}

func paths(hits []Hit) []string {
	out := make([]string, len(hits))
	for i, h := range hits {
		out[i] = h.Path
	}
	return out
}

func TestSearchUntrustedWalksWithoutGit(t *testing.T) {
	dir, gitPath := gitRepo(t)
	markers := t.TempDir()
	marker := filepath.Join(markers, "fsmonitor")
	cmd := exec.Command(gitPath, "-C", dir, "config", "core.fsmonitor", "touch '"+filepath.ToSlash(marker)+"'")
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("%v %s", err, out)
	}
	log := gittest.OnPath(t, "")

	for name, allowed := range map[string]func(string) bool{
		"denied": func(string) bool { return false },
		"nil":    nil,
	} {
		svc := New(allowed)
		hits, err := svc.Search(dir, "", 50)
		if err != nil {
			t.Fatal(err)
		}
		if got := paths(hits); !slices.Contains(got, "ignored.txt") || !slices.Contains(got, "tracked.txt") {
			t.Fatalf("%s: search did not walk the folder: %v", name, got)
		}
		list, err := svc.List(dir, 50)
		if err != nil || !slices.Contains(paths(list), "ignored.txt") {
			t.Fatalf("%s: list = %v, %v", name, paths(list), err)
		}
	}
	if lines := logLines(log); lines != nil {
		t.Fatalf("git ran for an untrusted project: %v", lines)
	}
	if _, err := os.Stat(marker); err == nil {
		t.Fatal("core.fsmonitor ran for an untrusted project")
	}
}

func TestGitFixtureWithCompletion(t *testing.T) {
	dir, gitPath := gitRepo(t)
	entry, completion := gittest.OnPathWithCompletion(t, gitPath)
	cmd := exec.Command("git", "ls-files")
	cmd.Dir = dir
	out, err := cmd.Output()
	if err != nil || strings.TrimSpace(string(out)) != ".gitignore\ntracked.txt" {
		t.Fatalf("forwarded git ls-files = %q, %v", out, err)
	}
	if lines := logLines(entry); !slices.Equal(lines, []string{"ls-files"}) {
		t.Fatalf("Git entry = %q", lines)
	}
	if lines := logLines(completion); len(lines) != 1 || !strings.HasPrefix(lines[0], "duration=") || !strings.HasSuffix(lines[0], " outcome=ok") {
		t.Fatalf("Git completion = %q", lines)
	}
}

func TestListCacheKeyedByTrust(t *testing.T) {
	dir, gitPath := gitRepo(t)
	entry, completion := gittest.OnPathWithCompletion(t, gitPath)
	allowed := false
	svc := New(func(string) bool { return allowed })

	describeLog := func(data []byte, err error) string {
		switch {
		case errors.Is(err, os.ErrNotExist):
			return "absent"
		case err != nil:
			return fmt.Sprintf("read error: %v", err)
		default:
			return fmt.Sprintf("%q", data)
		}
	}
	// Snapshot the original call before any assertion can stop the test.
	observe := func(boundary string, started time.Time, hits []Hit, callErr error) ([]string, error) {
		elapsed := time.Since(started)
		argv, entryErr := os.ReadFile(entry)
		done, doneErr := os.ReadFile(completion)
		t.Logf("%s: duration=%s paths=%q err=%v; Git entry=%s; Git completion=%s",
			boundary, elapsed, paths(hits), callErr, describeLog(argv, entryErr), describeLog(done, doneErr))
		if errors.Is(entryErr, os.ErrNotExist) {
			return nil, nil
		}
		if entryErr != nil {
			return nil, entryErr
		}
		return strings.Split(strings.TrimSpace(string(argv)), "\n"), nil
	}

	started := time.Now()
	walked, err := svc.List(dir, 50)
	lines, readErr := observe("denied List", started, walked, err)
	if err != nil || !slices.Contains(paths(walked), "ignored.txt") {
		t.Fatalf("untrusted list = %v, %v", paths(walked), err)
	}
	if readErr != nil || lines != nil {
		t.Fatalf("want no Git entry before trust, got %v, read error: %v", lines, readErr)
	}

	allowed = true
	started = time.Now()
	listed, err := svc.List(dir, 50)
	observe("trusted List", started, listed, err)
	if err != nil {
		t.Fatal(err)
	}
	got := paths(listed)
	if slices.Contains(got, "ignored.txt") || !slices.Contains(got, "new.txt") || !slices.Contains(got, "tracked.txt") {
		t.Fatalf("trusted list did not come from git: %v", got)
	}
	started = time.Now()
	found, err := svc.Search(dir, "new", 10)
	lines, readErr = observe("trusted Search", started, found, err)
	if err != nil {
		t.Fatal(err)
	}
	if readErr != nil || len(lines) != 1 || !strings.Contains(lines[0], "ls-files") {
		t.Fatalf("want one cached git call, got %v, read error: %v", lines, readErr)
	}

	allowed = false
	started = time.Now()
	again, err := svc.List(dir, 50)
	lines, readErr = observe("revoked List", started, again, err)
	if err != nil || !slices.Contains(paths(again), "ignored.txt") {
		t.Fatalf("a git listing must not be served after trust is withdrawn: %v, %v", paths(again), err)
	}
	if readErr != nil || len(lines) != 1 {
		t.Fatalf("want only the prior Git entry after trust is withdrawn, got %v, read error: %v", lines, readErr)
	}
}

func writeTestFile(t *testing.T, path, content string) {
	t.Helper()
	if err := os.WriteFile(path, []byte(content), 0o644); err != nil {
		t.Fatal(err)
	}
}
