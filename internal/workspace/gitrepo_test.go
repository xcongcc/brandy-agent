package workspace

import (
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	"brandy-agent/internal/ostest"
)

// makeGitDir creates a minimal valid Git directory at dir with the given HEAD.
func makeGitDir(t *testing.T, dir, head string) {
	t.Helper()
	for _, sub := range []string{"objects", "refs/heads"} {
		if err := os.MkdirAll(filepath.Join(dir, sub), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	writeFile(t, filepath.Join(dir, "HEAD"), head)
}

func writeFile(t *testing.T, path, content string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(content), 0o644); err != nil {
		t.Fatal(err)
	}
}

func mkdir(t *testing.T, path string) string {
	t.Helper()
	if err := os.MkdirAll(path, 0o755); err != nil {
		t.Fatal(err)
	}
	return path
}

func wantRepo(t *testing.T, dir string, want GitRepo) {
	t.Helper()
	got, ok := FindGitRepo(dir)
	if !ok {
		t.Fatalf("FindGitRepo(%q) found nothing, want %+v", dir, want)
	}
	if got != want {
		t.Fatalf("FindGitRepo(%q) = %+v, want %+v", dir, got, want)
	}
}

func wantNone(t *testing.T, dir string) {
	t.Helper()
	if got, ok := FindGitRepo(dir); ok {
		t.Fatalf("FindGitRepo(%q) = %+v, want none", dir, got)
	}
}

func TestFindGitRepo(t *testing.T) {
	const head = "ref: refs/heads/main\n"

	t.Run("git directory and nested subfolder", func(t *testing.T) {
		root := t.TempDir()
		makeGitDir(t, filepath.Join(root, ".git"), head)
		want := GitRepo{Root: root, GitDir: filepath.Join(root, ".git"), CommonDir: filepath.Join(root, ".git")}
		wantRepo(t, root, want)
		wantRepo(t, mkdir(t, filepath.Join(root, "a", "b")), want)
	})

	t.Run("linked worktree with commondir", func(t *testing.T) {
		main := t.TempDir()
		common := filepath.Join(main, ".git")
		makeGitDir(t, common, head)
		gitDir := filepath.Join(common, "worktrees", "wt")
		writeFile(t, filepath.Join(gitDir, "HEAD"), "ref: refs/heads/feature\n")
		writeFile(t, filepath.Join(gitDir, "commondir"), "../..\n")
		wt := t.TempDir()
		writeFile(t, filepath.Join(wt, ".git"), "gitdir: "+gitDir+"\n")
		wantRepo(t, wt, GitRepo{Root: wt, GitDir: gitDir, CommonDir: common})
	})

	t.Run("submodule-style relative gitdir without commondir", func(t *testing.T) {
		super := t.TempDir()
		modDir := filepath.Join(super, ".git", "modules", "sub")
		makeGitDir(t, modDir, head)
		sub := mkdir(t, filepath.Join(super, "sub"))
		writeFile(t, filepath.Join(sub, ".git"), "gitdir: ../.git/modules/sub\n")
		wantRepo(t, sub, GitRepo{Root: sub, GitDir: modDir, CommonDir: modDir})
	})

	t.Run("bare repository", func(t *testing.T) {
		bare := t.TempDir()
		makeGitDir(t, bare, head)
		wantRepo(t, bare, GitRepo{Root: bare, GitDir: bare, CommonDir: bare, Bare: true})
	})

	t.Run("no repository", func(t *testing.T) {
		wantNone(t, t.TempDir())
	})

	t.Run("malformed .git file stops the search", func(t *testing.T) {
		outer := t.TempDir()
		makeGitDir(t, filepath.Join(outer, ".git"), head)
		proj := mkdir(t, filepath.Join(outer, "proj"))
		writeFile(t, filepath.Join(proj, ".git"), "not a gitdir line\n")
		wantNone(t, proj)
	})

	t.Run("gitdir pointing at nothing stops the search", func(t *testing.T) {
		outer := t.TempDir()
		makeGitDir(t, filepath.Join(outer, ".git"), head)
		proj := mkdir(t, filepath.Join(outer, "proj"))
		writeFile(t, filepath.Join(proj, ".git"), "gitdir: missing\n")
		wantNone(t, proj)
	})

	t.Run("gitdir pointing at an empty directory stops the search", func(t *testing.T) {
		outer := t.TempDir()
		makeGitDir(t, filepath.Join(outer, ".git"), head)
		proj := mkdir(t, filepath.Join(outer, "proj"))
		mkdir(t, filepath.Join(outer, "empty"))
		writeFile(t, filepath.Join(proj, ".git"), "gitdir: ../empty\n")
		wantNone(t, proj)
	})

	t.Run("decoy .git directory with only HEAD resolves to the outer repository", func(t *testing.T) {
		outer := t.TempDir()
		makeGitDir(t, filepath.Join(outer, ".git"), head)
		proj := mkdir(t, filepath.Join(outer, "proj"))
		writeFile(t, filepath.Join(proj, ".git", "HEAD"), head)
		wantRepo(t, proj, GitRepo{Root: outer, GitDir: filepath.Join(outer, ".git"), CommonDir: filepath.Join(outer, ".git")})
	})

	t.Run("garbage HEAD resolves to the outer repository", func(t *testing.T) {
		outer := t.TempDir()
		makeGitDir(t, filepath.Join(outer, ".git"), head)
		proj := mkdir(t, filepath.Join(outer, "proj"))
		makeGitDir(t, filepath.Join(proj, ".git"), "garbage\n")
		wantRepo(t, proj, GitRepo{Root: outer, GitDir: filepath.Join(outer, ".git"), CommonDir: filepath.Join(outer, ".git")})
	})

	t.Run("objects that is a plain file resolves to the outer repository", func(t *testing.T) {
		if runtime.GOOS == "windows" {
			t.Skip("Windows checks only that objects exists")
		}
		outer := t.TempDir()
		makeGitDir(t, filepath.Join(outer, ".git"), head)
		proj := mkdir(t, filepath.Join(outer, "proj"))
		decoy := filepath.Join(proj, ".git")
		writeFile(t, filepath.Join(decoy, "HEAD"), head)
		mkdir(t, filepath.Join(decoy, "refs"))
		writeFile(t, filepath.Join(decoy, "objects"), "")
		wantRepo(t, proj, GitRepo{Root: outer, GitDir: filepath.Join(outer, ".git"), CommonDir: filepath.Join(outer, ".git")})
	})
}

func TestFindGitRepoHead(t *testing.T) {
	cases := []struct {
		name, head string
		valid      bool
	}{
		{"unborn branch", "ref: refs/heads/main\n", true},
		{"ref with tab", "ref:\trefs/heads/main\n", true},
		{"reftable stub", "ref: refs/heads/.invalid\n", true},
		{"detached sha1", strings.Repeat("a", 40) + "\n", true},
		{"detached sha256", strings.Repeat("b", 64) + "\n", true},
		{"short hex", "abcdef1\n", false},
		{"ref outside refs", "ref: HEAD\n", false},
		{"empty", "", false},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			root := t.TempDir()
			makeGitDir(t, filepath.Join(root, ".git"), tc.head)
			_, ok := FindGitRepo(root)
			if ok != tc.valid {
				t.Fatalf("HEAD %q: found=%v, want %v", tc.head, ok, tc.valid)
			}
		})
	}

	t.Run("dangling symlinked HEAD", func(t *testing.T) {
		root := t.TempDir()
		gitDir := filepath.Join(root, ".git")
		makeGitDir(t, gitDir, "")
		if err := os.Remove(filepath.Join(gitDir, "HEAD")); err != nil {
			t.Fatal(err)
		}
		if err := os.Symlink("refs/heads/missing", filepath.Join(gitDir, "HEAD")); err != nil {
			t.Skipf("symlinks unavailable: %v", err)
		}
		if _, ok := FindGitRepo(root); !ok {
			t.Fatal("a symlinked HEAD into refs/ is valid even when its target is missing")
		}
	})
}

// TestFindGitRepoMatchesGit checks the fixtures git itself creates.
func TestFindGitRepoMatchesGit(t *testing.T) {
	gitPath, err := exec.LookPath("git")
	if err != nil {
		t.Skip("git not installed")
	}
	ostest.SetHome(t, t.TempDir())
	t.Setenv("GIT_CONFIG_GLOBAL", os.DevNull)
	t.Setenv("GIT_CONFIG_NOSYSTEM", "1")
	run := func(dir string, args ...string) {
		t.Helper()
		cmd := exec.Command(gitPath, append([]string{"-C", dir}, args...)...)
		cmd.Env = append(os.Environ(), "GIT_AUTHOR_NAME=t", "GIT_AUTHOR_EMAIL=t@t", "GIT_COMMITTER_NAME=t", "GIT_COMMITTER_EMAIL=t@t")
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("git %v: %v %s", args, err, out)
		}
	}
	root := Canonical(t.TempDir())
	run(root, "init", "-q")
	run(root, "commit", "-q", "--allow-empty", "-m", "init")
	wantRepo(t, root, GitRepo{Root: root, GitDir: filepath.Join(root, ".git"), CommonDir: filepath.Join(root, ".git")})

	wt := filepath.Join(Canonical(t.TempDir()), "wt")
	run(root, "worktree", "add", "-q", "-b", "feature", wt)
	got, ok := FindGitRepo(wt)
	if !ok || got.Root != wt || got.CommonDir != filepath.Join(root, ".git") || got.GitDir == got.CommonDir {
		t.Fatalf("linked worktree: %+v %v", got, ok)
	}

	bare := filepath.Join(Canonical(t.TempDir()), "bare.git")
	run(root, "init", "-q", "--bare", bare)
	wantRepo(t, bare, GitRepo{Root: bare, GitDir: bare, CommonDir: bare, Bare: true})

	// Layouts where trimming or size limits matter. Each is checked against
	// what git itself resolves from the same folder.
	gitDirOf := func(dir string) (string, bool) {
		cmd := exec.Command(gitPath, "-C", dir, "rev-parse", "--absolute-git-dir")
		out, err := cmd.Output()
		if err != nil {
			return "", false
		}
		// Git for Windows prints the path with forward slashes.
		return filepath.FromSlash(strings.TrimRight(string(out), "\n")), true
	}
	agree := func(t *testing.T, name, dir string, wantFound bool) {
		t.Helper()
		gitDir, gitOK := gitDirOf(dir)
		if gitOK != wantFound {
			t.Fatalf("%s: git found=%v (%q), the fixture expects %v", name, gitOK, gitDir, wantFound)
		}
		got, ok := FindGitRepo(dir)
		if ok != gitOK || (ok && got.GitDir != gitDir) {
			t.Fatalf("%s: FindGitRepo = %+v %v, git = %q %v", name, got, ok, gitDir, gitOK)
		}
	}
	outer := Canonical(t.TempDir())
	run(outer, "init", "-q")

	vt := filepath.Join(outer, "vt")
	makeGitDir(t, filepath.Join(vt, ".git"), "ref:\vrefs/heads/main\n")
	agree(t, "HEAD with a vertical tab", vt, true)
	if got, _ := FindGitRepo(vt); got.Root != outer {
		t.Fatalf("HEAD with a vertical tab must resolve to the outer repository: %+v", got)
	}

	t.Run("gitdir with trailing space and tab", func(t *testing.T) {
		if runtime.GOOS == "windows" {
			t.Skip("Windows file names cannot hold a tab or end with a space")
		}
		spaced := filepath.Join(outer, "spaced")
		makeGitDir(t, filepath.Join(outer, "mod \t"), "ref: refs/heads/main\n")
		writeFile(t, filepath.Join(spaced, ".git"), "gitdir: ../mod \t\n")
		agree(t, "gitdir with trailing space and tab", spaced, true)
	})

	linked := filepath.Join(outer, "linked")
	wtDir := filepath.Join(outer, ".git", "worktrees", "linked")
	writeFile(t, filepath.Join(wtDir, "HEAD"), "ref: refs/heads/main\n")
	writeFile(t, filepath.Join(wtDir, "commondir"), "../.. \n")
	writeFile(t, filepath.Join(linked, ".git"), "gitdir: "+wtDir+"\n")
	agree(t, "commondir with a trailing space", linked, false)

	big := filepath.Join(outer, "big")
	modDir := filepath.Join(outer, "bigmod")
	makeGitDir(t, modDir, "ref: refs/heads/main\n")
	writeFile(t, filepath.Join(big, ".git"), "gitdir: "+modDir+strings.Repeat("\n", 1<<20))
	agree(t, "oversized .git file", big, false)
}
