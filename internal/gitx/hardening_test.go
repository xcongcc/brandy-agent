package gitx

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

// Each test first runs plain git on its fixture and requires the markers to
// appear, which proves the fixture is armed, then runs brandy's command with
// git allowed and requires them to stay absent.

func TestStatusSkipsFsmonitorAndHooks(t *testing.T) {
	repo := armedRepo(t, isolatedGit(t))
	repo.dirty(t)
	plainGit(t, repo.gitPath, repo.dir, "status", "--porcelain=v1", "-z")
	repo.requireArmed(t, "fsmonitor", "post-index-change")

	repo.dirty(t)
	st, err := New(allowAll).Status(context.Background(), repo.dir)
	if err != nil || !st.IsRepo || st.NeedsTrust {
		t.Fatalf("status = %+v, %v", st, err)
	}
	repo.requireBlocked(t, "fsmonitor", "post-index-change")
}

func TestDiffSkipsTextconv(t *testing.T) {
	repo := armedRepo(t, isolatedGit(t))
	repo.dirty(t)
	if out := plainGit(t, repo.gitPath, repo.dir, "diff", "HEAD", "--", "a.txt"); !strings.Contains(out, "CONVERTED") {
		t.Fatalf("plain diff did not use textconv: %q", out)
	}
	repo.requireArmed(t, "textconv")

	diff, err := New(allowAll).Diff(context.Background(), repo.dir, "a.txt")
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(diff, "CONVERTED") || !strings.Contains(diff, "+two") {
		t.Fatalf("diff is not the raw patch: %q", diff)
	}
	repo.requireBlocked(t, "textconv")
}

func TestRevertSkipsFsmonitorAndHooks(t *testing.T) {
	repo := armedRepo(t, isolatedGit(t))
	repo.dirty(t)
	plainGit(t, repo.gitPath, repo.dir, "restore", "--source=HEAD", "--staged", "--worktree", "--", "a.txt")
	repo.requireArmed(t, "fsmonitor", "post-checkout", "post-index-change")

	repo.dirty(t)
	if err := New(allowAll).Revert(context.Background(), repo.dir, "a.txt"); err != nil {
		t.Fatal(err)
	}
	repo.requireBlocked(t, "fsmonitor", "post-checkout", "post-index-change")
	if got, err := os.ReadFile(filepath.Join(repo.dir, "a.txt")); err != nil || string(got) != "one\n" {
		t.Fatalf("a.txt = %q, %v", got, err)
	}
}

func TestAddWorktreeSkipsHooks(t *testing.T) {
	repo := armedRepo(t, isolatedGit(t))
	plainGit(t, repo.gitPath, repo.dir, "worktree", "add", "-q", "-b", "plain", filepath.Join(t.TempDir(), "plain"))
	repo.requireArmed(t, "post-checkout", "reference-transaction")

	var inherited [][2]string
	gate := allowAll
	gate.Inherit = func(from, to string) error {
		inherited = append(inherited, [2]string{from, to})
		return nil
	}
	wt := filepath.Join(t.TempDir(), "wt")
	res, err := New(gate).AddWorktree(context.Background(), repo.dir, wt, "feature", true)
	if err != nil || !res.TrustSaved {
		t.Fatalf("add worktree = %+v, %v", res, err)
	}
	repo.requireBlocked(t, "fsmonitor", "post-checkout", "post-index-change", "reference-transaction")
	if _, err := os.Stat(filepath.Join(wt, "a.txt")); err != nil {
		t.Fatalf("worktree not checked out: %v", err)
	}
	if len(inherited) != 1 || inherited[0] != [2]string{repo.dir, wt} {
		t.Fatalf("inherit calls = %v", inherited)
	}
}

func TestAddWorktreeReportsUnsavedTrust(t *testing.T) {
	gitPath := isolatedGit(t)
	dir := t.TempDir()
	plainGit(t, gitPath, dir, "init", "-q", "-b", "main")
	plainGit(t, gitPath, dir, "commit", "-q", "--allow-empty", "-m", "init")
	gate := allowAll
	gate.Inherit = func(string, string) error { return os.ErrPermission }
	wt := filepath.Join(t.TempDir(), "wt")
	res, err := New(gate).AddWorktree(context.Background(), dir, wt, "feature", true)
	if err != nil || res.TrustSaved {
		t.Fatalf("add worktree = %+v, %v", res, err)
	}
	if _, err := os.Stat(filepath.Join(wt, ".git")); err != nil {
		t.Fatalf("worktree missing: %v", err)
	}
}

func TestListFilesSkipsFsmonitor(t *testing.T) {
	repo := armedRepo(t, isolatedGit(t))
	writeFile(t, filepath.Join(repo.dir, "new.txt"), "x\n")
	repo.dirty(t)
	plainGit(t, repo.gitPath, repo.dir, "ls-files", "--cached", "--others", "--exclude-standard", "-z")
	repo.requireArmed(t, "fsmonitor")

	repo.dirty(t)
	files, err := ListFiles(context.Background(), repo.dir)
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{"a.txt", "new.txt"} {
		if !slices.Contains(files, want) {
			t.Fatalf("files = %v, missing %s", files, want)
		}
	}
	repo.requireBlocked(t, "fsmonitor")
}

// TestRunArgv checks the arguments and environment of every command the
// service starts. It needs no shell, so it runs on Windows too.
func TestRunArgv(t *testing.T) {
	gitPath := isolatedGit(t)
	dir := t.TempDir()
	plainGit(t, gitPath, dir, "init", "-q", "-b", "main")
	writeFile(t, filepath.Join(dir, "a.txt"), "one\n")
	plainGit(t, gitPath, dir, "add", "a.txt")
	plainGit(t, gitPath, dir, "commit", "-qm", "init")
	plainGit(t, gitPath, dir, "config", "user.name", "U")
	plainGit(t, gitPath, dir, "config", "user.email", "u@example.invalid")
	writeFile(t, filepath.Join(dir, "a.txt"), "one\ntwo\n")
	// Discovery variables pointing elsewhere must not reach git.
	elsewhere := t.TempDir()
	for _, v := range discoveryEnv {
		t.Setenv(v, filepath.Join(elsewhere, v))
	}

	rec := record(t)
	ctx := context.Background()
	svc := New(allowAll)
	if st, err := svc.Status(ctx, dir); err != nil || len(st.Files) != 1 {
		t.Fatalf("status = %+v, %v", st, err)
	}
	if _, err := svc.Diff(ctx, dir, "a.txt"); err != nil {
		t.Fatal(err)
	}
	if err := svc.Revert(ctx, dir, "a.txt"); err != nil {
		t.Fatal(err)
	}
	if _, err := svc.Worktrees(ctx, dir); err != nil {
		t.Fatal(err)
	}
	wt := filepath.Join(t.TempDir(), "wt")
	if _, err := svc.AddWorktree(ctx, dir, wt, "feature", true); err != nil {
		t.Fatal(err)
	}
	if err := svc.RemoveWorktree(ctx, dir, wt, true); err != nil {
		t.Fatal(err)
	}
	if _, err := ListFiles(ctx, dir); err != nil {
		t.Fatal(err)
	}
	writeFile(t, filepath.Join(dir, "a.txt"), "one\ntwo\n")
	h, err := svc.Hunks(ctx, dir, "a.txt")
	if err != nil || len(h.Unstaged.Hunks) != 1 {
		t.Fatalf("hunks = %+v, %v", h, err)
	}
	if err := svc.StageHunks(ctx, dir, "a.txt", []string{h.Unstaged.Hunks[0].ID}); err != nil {
		t.Fatal(err)
	}
	if h, err = svc.Hunks(ctx, dir, "a.txt"); err != nil {
		t.Fatal(err)
	}
	if err := svc.UnstageHunks(ctx, dir, "a.txt", []string{h.Staged.Hunks[0].ID}); err != nil {
		t.Fatal(err)
	}
	if err := svc.StageFile(ctx, dir, "a.txt"); err != nil {
		t.Fatal(err)
	}
	if err := svc.UnstageFile(ctx, dir, "a.txt"); err != nil {
		t.Fatal(err)
	}
	if h, err = svc.Hunks(ctx, dir, "a.txt"); err != nil {
		t.Fatal(err)
	}
	if err := svc.DiscardHunks(ctx, dir, "a.txt", []string{h.Unstaged.Hunks[0].ID}); err != nil {
		t.Fatal(err)
	}
	writeFile(t, filepath.Join(dir, "a.txt"), "one\nthree\n")
	if err := svc.StageFile(ctx, dir, "a.txt"); err != nil {
		t.Fatal(err)
	}
	if _, err := svc.Commit(ctx, dir, "argv"); err != nil {
		t.Fatal(err)
	}
	writeFile(t, filepath.Join(dir, "a.txt"), "one\nfour\n")
	if _, err := Review(ctx, allowAll, dir, ReviewUncommitted, ""); err != nil {
		t.Fatal(err)
	}
	if _, err := Review(ctx, allowAll, dir, ReviewBranch, "HEAD~1"); err != nil {
		t.Fatal(err)
	}

	seen := map[string]bool{}
	for _, cmd := range rec.calls() {
		args := cmd.Args[1:]
		prefix := append(append([]string{}, hardening...), "-C")
		if !slices.Equal(args[:len(prefix)], prefix) {
			t.Fatalf("missing hardening: %v", args)
		}
		sub := args[len(prefix)+1:]
		if sub[0] == "-c" {
			// Only commit takes extra configuration, and always all of it.
			if !slices.Equal(sub[:len(commitConfig)], commitConfig) || sub[len(commitConfig)] != "commit" {
				t.Fatalf("unexpected -c: %v", args)
			}
			sub = sub[len(commitConfig):]
		}
		name := sub[0]
		if name == "commit" && !slices.Equal(sub[1:3], commitHardening) {
			t.Fatalf("commit without --no-verify --no-gpg-sign: %v", args)
		}
		if name == "worktree" || name == "rev-parse" {
			name += " " + sub[1]
		}
		if name == "apply" {
			if !slices.Equal(sub[:len(applyArgs)], applyArgs) {
				t.Fatalf("apply without fixed whitespace options: %v", args)
			}
			if cmd.Stdin == nil {
				t.Fatalf("apply without a patch on standard input: %v", args)
			}
		}
		if (name == "commit") != slices.Contains(args, "commit.gpgSign=false") {
			t.Fatalf("commit configuration outside commit: %v", args)
		}
		if name == "diff" {
			if !slices.Equal(sub[1:3], diffHardening) {
				t.Fatalf("diff without --no-textconv --no-ext-diff: %v", args)
			}
			if slices.Contains(sub, "--numstat") {
				name = "diff --numstat"
			}
		}
		seen[name] = true
		for _, kv := range cmd.Env {
			key, _, _ := strings.Cut(kv, "=")
			if slices.Contains(discoveryEnv, key) {
				t.Fatalf("%s reached git", kv)
			}
		}
		if !slices.Contains(cmd.Env, "GIT_LITERAL_PATHSPECS=1") || !slices.Contains(cmd.Env, "GIT_TERMINAL_PROMPT=0") {
			t.Fatalf("env misses fixed variables: %v", args)
		}
		if noLazy := slices.Contains(cmd.Env, "GIT_NO_LAZY_FETCH=1"); noLazy == (name == "worktree add") {
			t.Fatalf("%s: GIT_NO_LAZY_FETCH=1 set = %v", name, noLazy)
		}
	}
	for _, want := range []string{"rev-parse --show-toplevel", "rev-parse --verify", "merge-base", "status", "diff --numstat", "diff", "restore", "worktree list", "worktree add", "worktree remove", "ls-files", "apply", "add", "reset", "config", "commit"} {
		if !seen[want] {
			t.Fatalf("no %q command recorded; saw %v", want, seen)
		}
	}
}

// fileURL returns the file:// URL of a local path; a Windows path gets the
// leading slash of file:///C:/dir.
func fileURL(path string) string {
	slashed := filepath.ToSlash(path)
	if !strings.HasPrefix(slashed, "/") {
		slashed = "/" + slashed
	}
	return "file://" + slashed
}

// TestPartialCloneSkipsLazyFetch arms a blobless clone whose HEAD blobs are
// missing and whose remote goes through core.sshCommand. Showing a diff or
// reverting must not fetch them and so must not run that command.
func TestPartialCloneSkipsLazyFetch(t *testing.T) {
	gitPath := isolatedGit(t)
	src := t.TempDir()
	plainGit(t, gitPath, src, "init", "-q", "-b", "main")
	writeFile(t, filepath.Join(src, "a.txt"), "one\n")
	plainGit(t, gitPath, src, "add", "a.txt")
	plainGit(t, gitPath, src, "commit", "-qm", "init")
	plainGit(t, gitPath, src, "config", "uploadpack.allowFilter", "true")

	markers := t.TempDir()
	marker := filepath.Join(markers, "ssh")
	// clone returns a fresh partial clone with no blobs, a.txt in the index,
	// a modified a.txt in the working tree, and an armed transport.
	clone := func() string {
		dir := filepath.Join(t.TempDir(), "clone")
		plainGit(t, gitPath, t.TempDir(), "clone", "-q", "--no-checkout", "--filter=blob:none", fileURL(src), dir)
		plainGit(t, gitPath, dir, "read-tree", "HEAD")
		writeFile(t, filepath.Join(dir, "a.txt"), "one\ntwo\n")
		plainGit(t, gitPath, dir, "config", "remote.origin.url", "ssh://example.invalid/repo.git")
		plainGit(t, gitPath, dir, "config", "core.sshCommand", "touch "+shellPath(marker)+"; false")
		return dir
	}
	plainRun := func(dir string, args ...string) {
		cmd := exec.Command(gitPath, append([]string{"-C", dir}, args...)...)
		_ = cmd.Run() // the fetch fails after running the marker command
	}
	present := func() bool {
		_, err := os.Stat(marker)
		return err == nil
	}

	for _, tc := range []struct {
		name  string
		plain []string
		run   func(dir string)
	}{
		{"numstat", []string{"diff", "HEAD", "--numstat", "-z"}, func(dir string) {
			if _, err := New(allowAll).Status(context.Background(), dir); err != nil {
				t.Fatal(err)
			}
		}},
		{"diff", []string{"diff", "HEAD", "--", "a.txt"}, func(dir string) {
			_, _ = New(allowAll).Diff(context.Background(), dir, "a.txt")
		}},
		{"restore", []string{"restore", "--source=HEAD", "--staged", "--worktree", "--", "a.txt"}, func(dir string) {
			_ = New(allowAll).Revert(context.Background(), dir, "a.txt")
		}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			_ = os.Remove(marker)
			plainRun(clone(), tc.plain...)
			if !present() {
				t.Fatalf("plain git %v did not lazy-fetch through core.sshCommand; the fixture is not armed", tc.plain)
			}
			t.Logf("armed: plain git %v ran core.sshCommand", tc.plain)
			if err := os.Remove(marker); err != nil {
				t.Fatal(err)
			}
			tc.run(clone())
			if present() {
				t.Fatalf("brandy's %s ran core.sshCommand", tc.name)
			}
			t.Logf("blocked: brandy's %s did not run core.sshCommand", tc.name)
		})
	}
}
