package files

import (
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"testing"

	"brandy-agent/internal/ostest"
)

// gitRepo creates a repository with a committed tracked.txt, an untracked
// new.txt, and an ignored ignored.txt, using git's absolute path resolved
// before the test changes PATH. A directory walk lists ignored.txt; git does
// not.
func gitRepo(t *testing.T) (dir, gitPath string) {
	t.Helper()
	if runtime.GOOS == "windows" {
		t.Skip("the fixtures use shell scripts")
	}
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

// gitOnPath puts a git first on PATH that appends its arguments to the
// returned log and then runs body.
func gitOnPath(t *testing.T, body string) string {
	t.Helper()
	bin := t.TempDir()
	log := filepath.Join(t.TempDir(), "git.log")
	script := "#!/bin/sh\necho \"$@\" >> '" + log + "'\n" + body + "\n"
	if err := os.WriteFile(filepath.Join(bin, "git"), []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", bin+string(os.PathListSeparator)+os.Getenv("PATH"))
	return log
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
	cmd := exec.Command(gitPath, "-C", dir, "config", "core.fsmonitor", "touch '"+marker+"'")
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("%v %s", err, out)
	}
	log := gitOnPath(t, "exit 1")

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

func TestListCacheKeyedByTrust(t *testing.T) {
	dir, gitPath := gitRepo(t)
	log := gitOnPath(t, "exec '"+gitPath+"' \"$@\"")
	allowed := false
	svc := New(func(string) bool { return allowed })

	walked, err := svc.List(dir, 50)
	if err != nil || !slices.Contains(paths(walked), "ignored.txt") {
		t.Fatalf("untrusted list = %v, %v", paths(walked), err)
	}
	if lines := logLines(log); lines != nil {
		t.Fatalf("git ran before trust: %v", lines)
	}

	allowed = true
	listed, err := svc.List(dir, 50)
	if err != nil {
		t.Fatal(err)
	}
	got := paths(listed)
	if slices.Contains(got, "ignored.txt") || !slices.Contains(got, "new.txt") || !slices.Contains(got, "tracked.txt") {
		t.Fatalf("trusted list did not come from git: %v", got)
	}
	if _, err := svc.Search(dir, "new", 10); err != nil {
		t.Fatal(err)
	}
	if lines := logLines(log); len(lines) != 1 || !strings.Contains(lines[0], "ls-files") {
		t.Fatalf("want one cached git call, got %v", lines)
	}

	allowed = false
	again, err := svc.List(dir, 50)
	if err != nil || !slices.Contains(paths(again), "ignored.txt") {
		t.Fatalf("a git listing must not be served after trust is withdrawn: %v, %v", paths(again), err)
	}
	if lines := logLines(log); len(lines) != 1 {
		t.Fatalf("git ran after trust was withdrawn: %v", lines)
	}
}

func writeTestFile(t *testing.T, path, content string) {
	t.Helper()
	if err := os.WriteFile(path, []byte(content), 0o644); err != nil {
		t.Fatal(err)
	}
}
