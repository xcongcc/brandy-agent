package gitx

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"brandy-agent/internal/gittest"
)

func TestUntrustedRunsNoGit(t *testing.T) {
	gitPath := isolatedGit(t)
	repo := armedRepo(t, gitPath)
	sub := filepath.Join(repo.dir, "sub")
	if err := os.Mkdir(sub, 0o755); err != nil {
		t.Fatal(err)
	}
	repo.dirty(t)
	log := gittest.OnPath(t, "")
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
			if _, err := svc.Hunks(ctx, ws, "a.txt"); !errors.Is(err, ErrUntrusted) {
				t.Fatalf("%s: hunks err = %v", name, err)
			}
			id := []string{strings.Repeat("0", 64)}
			for op, f := range map[string]func(context.Context, string, string, []string) error{
				"stage hunks": svc.StageHunks, "unstage hunks": svc.UnstageHunks, "discard hunks": svc.DiscardHunks,
			} {
				if err := f(ctx, ws, "a.txt", id); !errors.Is(err, ErrUntrusted) {
					t.Fatalf("%s: %s err = %v", name, op, err)
				}
			}
			if err := svc.StageFile(ctx, ws, "a.txt"); !errors.Is(err, ErrUntrusted) {
				t.Fatalf("%s: stage file err = %v", name, err)
			}
			if err := svc.UnstageFile(ctx, ws, "a.txt"); !errors.Is(err, ErrUntrusted) {
				t.Fatalf("%s: unstage file err = %v", name, err)
			}
			if _, err := svc.Commit(ctx, ws, "message"); !errors.Is(err, ErrUntrusted) {
				t.Fatalf("%s: commit err = %v", name, err)
			}
			for _, target := range []string{ReviewUncommitted, ReviewStaged, ReviewBranch} {
				base := ""
				if target == ReviewBranch {
					base = "main"
				}
				if _, err := Review(ctx, gate, ws, target, base); !errors.Is(err, ErrUntrusted) {
					t.Fatalf("%s: review %s err = %v", name, target, err)
				}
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
	if _, err := svc.Hunks(ctx, dir, "a.txt"); err == nil || err.Error() != "not a git repository" {
		t.Fatalf("hunks err = %v", err)
	}
	if _, err := svc.Commit(ctx, dir, "m"); err == nil || err.Error() != "not a git repository" {
		t.Fatalf("commit err = %v", err)
	}
	if _, err := Review(ctx, allowAll, dir, ReviewUncommitted, ""); err == nil || err.Error() != "not a git repository" {
		t.Fatalf("review err = %v", err)
	}
	if calls := rec.calls(); len(calls) != 0 {
		t.Fatalf("git started outside a repository: %v", calls[0].Args)
	}
}
