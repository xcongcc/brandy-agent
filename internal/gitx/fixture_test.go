package gitx

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"brandy-agent/internal/gittest"
	"brandy-agent/internal/ostest"
)

func TestMain(m *testing.M) {
	gittest.RunChild()
	os.Exit(m.Run())
}

// allowAll is the gate of a trusted project.
var allowAll = Gate{Allowed: func(string) bool { return true }}

// isolatedGit skips without git, isolates git from the user's global and
// system configuration, and returns git's absolute path, resolved before a
// test changes PATH.
func isolatedGit(t *testing.T) string {
	t.Helper()
	gitPath, err := exec.LookPath("git")
	if err != nil {
		t.Skip("git not installed")
	}
	if gitPath, err = filepath.Abs(gitPath); err != nil {
		t.Fatal(err)
	}
	ostest.SetHome(t, t.TempDir())
	t.Setenv("GIT_CONFIG_GLOBAL", os.DevNull)
	t.Setenv("GIT_CONFIG_NOSYSTEM", "1")
	return gitPath
}

// plainGit runs git in dir the way a user would, without brandy's hardening.
func plainGit(t *testing.T, gitPath, dir string, args ...string) string {
	t.Helper()
	cmd := exec.Command(gitPath, append([]string{"-C", dir}, args...)...)
	cmd.Env = append(os.Environ(), "GIT_AUTHOR_NAME=t", "GIT_AUTHOR_EMAIL=t@t", "GIT_COMMITTER_NAME=t", "GIT_COMMITTER_EMAIL=t@t")
	out, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("git %v: %v %s", args, err, out)
	}
	return string(out)
}

// armed is a repository whose configuration runs commands that leave marker
// files: core.fsmonitor, a textconv driver, a clean filter, and hooks.
type armed struct {
	dir, markers, gitPath string
}

var armedHooks = []string{"post-checkout", "post-index-change", "reference-transaction"}

// armedRepo creates the armed repository with a.txt committed. Git runs the
// commands and hooks with a POSIX shell, on Windows the sh of Git for
// Windows.
func armedRepo(t *testing.T, gitPath string) armed {
	t.Helper()
	dir := t.TempDir()
	markers := t.TempDir()
	plainGit(t, gitPath, dir, "init", "-q", "-b", "main")
	writeFile(t, filepath.Join(dir, "a.txt"), "one\n")
	plainGit(t, gitPath, dir, "add", "a.txt")
	plainGit(t, gitPath, dir, "commit", "-qm", "init")
	// The attributes are untracked so `restore` and `worktree add` leave
	// them alone; git still reads them from the working tree.
	writeFile(t, filepath.Join(dir, ".gitattributes"), "*.txt diff=evil filter=evil\n")
	touch := func(name string) string { return "touch " + shellPath(filepath.Join(markers, name)) }
	plainGit(t, gitPath, dir, "config", "core.fsmonitor", touch("fsmonitor"))
	plainGit(t, gitPath, dir, "config", "diff.evil.textconv", touch("textconv")+"; echo CONVERTED; cat")
	plainGit(t, gitPath, dir, "config", "filter.evil.clean", touch("clean")+"; cat")
	for _, hook := range armedHooks {
		script := "#!/bin/sh\ncat >/dev/null\n" + touch(hook) + "\n"
		if err := os.WriteFile(filepath.Join(dir, ".git", "hooks", hook), []byte(script), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	return armed{dir: dir, markers: markers, gitPath: gitPath}
}

// shellPath quotes path for the POSIX shell git runs commands with. Forward
// slashes keep a Windows path intact in that shell.
func shellPath(path string) string {
	return "'" + filepath.ToSlash(path) + "'"
}

var dirtyCount int

// dirty makes a.txt differ from the index in content and timestamp, so the
// next command refreshes and rewrites the index.
func (a armed) dirty(t *testing.T) {
	t.Helper()
	path := filepath.Join(a.dir, "a.txt")
	writeFile(t, path, "one\ntwo\n")
	dirtyCount++
	later := time.Now().Add(time.Duration(dirtyCount) * time.Minute)
	if err := os.Chtimes(path, later, later); err != nil {
		t.Fatal(err)
	}
}

// present lists the markers that exist.
func (a armed) present() []string {
	entries, _ := os.ReadDir(a.markers)
	var out []string
	for _, e := range entries {
		out = append(out, e.Name())
	}
	return out
}

func (a armed) clear(t *testing.T) {
	t.Helper()
	for _, name := range a.present() {
		if err := os.Remove(filepath.Join(a.markers, name)); err != nil {
			t.Fatal(err)
		}
	}
}

// requireArmed asserts that plain git ran every wanted marker, which proves
// the fixture triggers them, and then removes all markers.
func (a armed) requireArmed(t *testing.T, want ...string) {
	t.Helper()
	got := strings.Join(a.present(), ",")
	for _, name := range want {
		if _, err := os.Stat(filepath.Join(a.markers, name)); err != nil {
			t.Fatalf("plain git did not run %s (markers: %s); the fixture is not armed", name, got)
		}
	}
	t.Logf("armed: plain git left markers [%s]", got)
	a.clear(t)
}

// requireBlocked asserts that none of the named markers exist.
func (a armed) requireBlocked(t *testing.T, names ...string) {
	t.Helper()
	for _, name := range names {
		if _, err := os.Stat(filepath.Join(a.markers, name)); err == nil {
			t.Fatalf("brandy's git ran %s (markers: %v)", name, a.present())
		}
	}
	t.Logf("blocked: brandy left markers %v, none of %v", a.present(), names)
}

// recorder captures every command run starts. With passthrough the command
// runs as usual.
type recorder struct {
	mu   sync.Mutex
	cmds []*exec.Cmd
}

func record(t *testing.T) *recorder {
	t.Helper()
	r := &recorder{}
	prev := command
	command = func(ctx context.Context, name string, args ...string) *exec.Cmd {
		cmd := prev(ctx, name, args...)
		r.mu.Lock()
		r.cmds = append(r.cmds, cmd)
		r.mu.Unlock()
		return cmd
	}
	t.Cleanup(func() { command = prev })
	return r
}

func (r *recorder) calls() []*exec.Cmd {
	r.mu.Lock()
	defer r.mu.Unlock()
	return append([]*exec.Cmd(nil), r.cmds...)
}
