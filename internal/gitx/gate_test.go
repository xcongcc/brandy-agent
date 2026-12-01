package gitx

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"testing"
)

// fakeGitOnPath puts a git first on PATH that logs its arguments and fails.
// It returns the log path, which exists only if the fake ran.
func fakeGitOnPath(t *testing.T) string {
	t.Helper()
	bin := t.TempDir()
	log := filepath.Join(t.TempDir(), "fake-git.log")
	script := "#!/bin/sh\necho \"$@\" >> '" + log + "'\nexit 1\n"
	if err := os.WriteFile(filepath.Join(bin, "git"), []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", bin+string(os.PathListSeparator)+os.Getenv("PATH"))
	return log
}

func TestUntrustedRunsNoGit(t *testing.T) {
	gitPath := isolatedGit(t)
	repo := armedRepo(t, gitPath)
	sub := filepath.Join(repo.dir, "sub")
	if err := os.Mkdir(sub, 0o755); err != nil {
		t.Fatal(err)
	}
	repo.dirty(t)
	log := fakeGitOnPath(t)
	rec := record(t)
	ctx := context.Background()

	gates := map[string]Gate{
		"denied": {Allowed: func(string) bool { return false }, Inherit: func(string, string) error {
			t.Fatal("Inherit called for an untrusted project")
			return nil
		}},
		"nil": {},
	}
	for name, gate := range gates {
		for _, ws := range []string{repo.dir, sub} {
			svc := New(gate)
			st, err := svc.Status(ctx, ws)
			if err != nil || !st.IsRepo || !st.NeedsTrust || st.Root != repo.dir || st.Files == nil || len(st.Files) != 0 {
				t.Fatalf("%s %s: status = %+v, %v", name, ws, st, err)
			}
			if _, err := svc.Diff(ctx, ws, "a.txt"); !errors.Is(err, ErrUntrusted) {
				t.Fatalf("%s: diff err = %v", name, err)
			}
			if err := svc.Revert(ctx, ws, "a.txt"); !errors.Is(err, ErrUntrusted) {
				t.Fatalf("%s: revert err = %v", name, err)
			}
			if _, err := svc.Worktrees(ctx, ws); !errors.Is(err, ErrUntrusted) {
				t.Fatalf("%s: worktrees err = %v", name, err)
			}
			if _, err := svc.AddWorktree(ctx, ws, filepath.Join(t.TempDir(), "wt"), "x", true); !errors.Is(err, ErrUntrusted) {
				t.Fatalf("%s: add worktree err = %v", name, err)
			}
			if err := svc.RemoveWorktree(ctx, ws, filepath.Join(t.TempDir(), "wt"), true); !errors.Is(err, ErrUntrusted) {
				t.Fatalf("%s: remove worktree err = %v", name, err)
			}
		}
	}
	if calls := rec.calls(); len(calls) != 0 {
		t.Fatalf("git started for an untrusted project: %v", calls[0].Args)
	}
	if data, err := os.ReadFile(log); err == nil {
		t.Fatalf("a git on PATH ran: %s", data)
	}
	if got := repo.present(); len(got) != 0 {
		t.Fatalf("repository commands ran: %v", got)
	}
}

func TestNonRepoRunsNoGit(t *testing.T) {
	dir := t.TempDir()
	rec := record(t)
	ctx := context.Background()
	svc := New(allowAll)
	st, err := svc.Status(ctx, dir)
	if err != nil || st.IsRepo || st.NeedsTrust || st.Error != "not a git repository" || st.Files == nil {
		t.Fatalf("status = %+v, %v", st, err)
	}
	if _, err := svc.Diff(ctx, dir, "a.txt"); err == nil || err.Error() != "not a git repository" {
		t.Fatalf("diff err = %v", err)
	}
	if _, err := svc.Worktrees(ctx, dir); err == nil || err.Error() != "not a git repository" {
		t.Fatalf("worktrees err = %v", err)
	}
	if _, err := svc.AddWorktree(ctx, dir, filepath.Join(t.TempDir(), "wt"), "x", true); err == nil || err.Error() != "not a git repository" {
		t.Fatalf("add worktree err = %v", err)
	}
	if calls := rec.calls(); len(calls) != 0 {
		t.Fatalf("git started outside a repository: %v", calls[0].Args)
	}
}
