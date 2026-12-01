package gitx

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

func git(t *testing.T, dir string, args ...string) {
	t.Helper()
	cmd := exec.Command("git", append([]string{"-C", dir}, args...)...)
	cmd.Env = append(os.Environ(), "GIT_LITERAL_PATHSPECS=1", "GIT_AUTHOR_NAME=t", "GIT_AUTHOR_EMAIL=t@t", "GIT_COMMITTER_NAME=t", "GIT_COMMITTER_EMAIL=t@t")
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("git %v: %v %s", args, err, out)
	}
}

func TestStatusAndDiffRealRepo(t *testing.T) {
	if _, err := exec.LookPath("git"); err != nil {
		t.Skip("git not installed")
	}
	dir := t.TempDir()
	git(t, dir, "init", "-q")
	if err := os.WriteFile(filepath.Join(dir, "a.txt"), []byte("one\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	git(t, dir, "add", "a.txt")
	git(t, dir, "commit", "-qm", "init")
	if err := os.WriteFile(filepath.Join(dir, "a.txt"), []byte("one\ntwo\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "new.txt"), []byte("hello\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	st, err := New(allowAll).Status(context.Background(), dir)
	if err != nil {
		t.Fatal(err)
	}
	if !st.IsRepo || len(st.Files) != 2 {
		t.Fatalf("status: %+v", st)
	}
	var modified, untracked bool
	for _, f := range st.Files {
		if f.Path == "a.txt" && f.Status == "M" && f.Additions == 1 {
			modified = true
		}
		if f.Path == "new.txt" && f.Status == "??" && f.Additions == 1 {
			untracked = true
		}
	}
	if !modified || !untracked {
		t.Fatalf("files: %+v", st.Files)
	}
	diff, err := New(allowAll).Diff(context.Background(), dir, "a.txt")
	if err != nil || !strings.Contains(diff, "+two") {
		t.Fatalf("diff: %q %v", diff, err)
	}
	diff, err = New(allowAll).Diff(context.Background(), dir, "new.txt")
	if err != nil || !strings.Contains(diff, "+hello") {
		t.Fatalf("untracked diff: %q %v", diff, err)
	}
}

func TestStatusReportsRenamedFileStats(t *testing.T) {
	if _, err := exec.LookPath("git"); err != nil {
		t.Skip("git not installed")
	}
	dir := t.TempDir()
	git(t, dir, "init", "-q")
	if err := os.WriteFile(filepath.Join(dir, "old.txt"), []byte("one\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	git(t, dir, "add", "old.txt")
	git(t, dir, "commit", "-qm", "init")
	git(t, dir, "mv", "old.txt", "new.txt")
	if err := os.WriteFile(filepath.Join(dir, "new.txt"), []byte("one\ntwo\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	status, err := New(allowAll).Status(context.Background(), dir)
	if err != nil {
		t.Fatal(err)
	}
	var renamed *File
	for i := range status.Files {
		if status.Files[i].Path == "new.txt" {
			renamed = &status.Files[i]
		}
	}
	if renamed == nil || renamed.Status != "R" || renamed.OldPath != "old.txt" {
		t.Fatalf("files = %#v", status.Files)
	}
	if renamed.Additions != 1 {
		t.Fatalf("rename additions = %d, want 1 (files: %#v)", renamed.Additions, status.Files)
	}
}

func TestWorktreeLifecycle(t *testing.T) {
	if _, err := exec.LookPath("git"); err != nil {
		t.Skip("git not installed")
	}
	dir := t.TempDir()
	git(t, dir, "init", "-q", "-b", "main")
	if err := os.WriteFile(filepath.Join(dir, "a.txt"), []byte("one\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	git(t, dir, "add", "a.txt")
	git(t, dir, "commit", "-qm", "init")

	linked := filepath.Join(t.TempDir(), "linked")
	if _, err := New(allowAll).AddWorktree(context.Background(), dir, linked, "feature", true); err != nil {
		t.Fatal(err)
	}
	list, err := New(allowAll).Worktrees(context.Background(), dir)
	if err != nil {
		t.Fatal(err)
	}
	if len(list) != 2 {
		t.Fatalf("worktrees = %#v", list)
	}
	linkedCanonical, err := filepath.EvalSymlinks(linked)
	if err != nil {
		t.Fatal(err)
	}
	found := false
	for _, wt := range list {
		if wt.Path == linkedCanonical && wt.Branch == "feature" {
			found = true
		}
	}
	if !found {
		t.Fatalf("linked worktree missing: %#v", list)
	}
	if err := New(allowAll).RemoveWorktree(context.Background(), dir, linked, true); err != nil {
		t.Fatal(err)
	}
	list, err = New(allowAll).Worktrees(context.Background(), dir)
	if err != nil {
		t.Fatal(err)
	}
	if len(list) != 1 {
		t.Fatalf("after remove = %#v", list)
	}
}

func TestRemoveWorktreeRefusesUncommittedChanges(t *testing.T) {
	if _, err := exec.LookPath("git"); err != nil {
		t.Skip("git not installed")
	}
	dir := t.TempDir()
	git(t, dir, "init", "-q", "-b", "main")
	if err := os.WriteFile(filepath.Join(dir, "a.txt"), []byte("one\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	git(t, dir, "add", "a.txt")
	git(t, dir, "commit", "-qm", "init")

	linked := filepath.Join(t.TempDir(), "dirty")
	if _, err := New(allowAll).AddWorktree(context.Background(), dir, linked, "dirty", true); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(linked, "a.txt"), []byte("changed\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := New(allowAll).RemoveWorktree(context.Background(), dir, linked, false); err == nil {
		t.Fatal("removing a dirty worktree without force must fail")
	}
	if err := New(allowAll).RemoveWorktree(context.Background(), dir, linked, true); err != nil {
		t.Fatal(err)
	}
}

func TestRevertTrackedPath(t *testing.T) {
	if _, err := exec.LookPath("git"); err != nil {
		t.Skip("git not installed")
	}
	dir := t.TempDir()
	git(t, dir, "init", "-q")
	if err := os.WriteFile(filepath.Join(dir, "a.txt"), []byte("one\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	git(t, dir, "add", "a.txt")
	git(t, dir, "commit", "-qm", "init")
	if err := os.WriteFile(filepath.Join(dir, "a.txt"), []byte("changed\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	git(t, dir, "add", "a.txt")
	if err := New(allowAll).Revert(context.Background(), dir, "a.txt"); err != nil {
		t.Fatal(err)
	}
	data, err := os.ReadFile(filepath.Join(dir, "a.txt"))
	if err != nil {
		t.Fatal(err)
	}
	if string(data) != "one\n" {
		t.Fatalf("file = %q", data)
	}
	status, err := New(allowAll).Status(context.Background(), dir)
	if err != nil {
		t.Fatal(err)
	}
	if len(status.Files) != 0 {
		t.Fatalf("status after revert = %#v", status.Files)
	}
}

func gitOut(t *testing.T, dir string, args ...string) string {
	t.Helper()
	cmd := exec.Command("git", append([]string{"-C", dir}, args...)...)
	cmd.Env = append(os.Environ(), "GIT_LITERAL_PATHSPECS=1")
	out, err := cmd.Output()
	if err != nil {
		t.Fatalf("git %v: %v", args, err)
	}
	return string(out)
}

func writeFile(t *testing.T, path, content string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(content), 0o600); err != nil {
		t.Fatal(err)
	}
}

func readFile(t *testing.T, path string) string {
	t.Helper()
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	return string(data)
}

// newRepo commits each file with content "base\n" and returns the repo path.
func newRepo(t *testing.T, files ...string) string {
	t.Helper()
	if _, err := exec.LookPath("git"); err != nil {
		t.Skip("git not installed")
	}
	dir := t.TempDir()
	git(t, dir, "init", "-q")
	for _, f := range files {
		writeFile(t, filepath.Join(dir, f), "base\n")
		git(t, dir, "add", "--", f)
	}
	git(t, dir, "commit", "-qm", "init")
	return dir
}

// repoState captures the index and worktree changes of every path.
func repoState(t *testing.T, dir string) string {
	t.Helper()
	return gitOut(t, dir, "status", "--porcelain=v1", "-z", "--untracked-files=all") +
		"\n--cached--\n" + gitOut(t, dir, "diff", "--cached", "--no-ext-diff") +
		"\n--worktree--\n" + gitOut(t, dir, "diff", "--no-ext-diff")
}

func TestRevertBindsToLiteralFile(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("file names with * are not valid on Windows")
	}
	cases := []struct{ target, sibling string }{
		{"a*", "ab.txt"},
		{"[id].tsx", "i.tsx"},
	}
	for _, tc := range cases {
		t.Run(tc.target, func(t *testing.T) {
			dir := newRepo(t, tc.target, tc.sibling)
			writeFile(t, filepath.Join(dir, tc.target), "target change\n")
			writeFile(t, filepath.Join(dir, tc.sibling), "staged sibling\n")
			git(t, dir, "add", "--", tc.target, tc.sibling)
			writeFile(t, filepath.Join(dir, tc.sibling), "unstaged sibling\n")
			siblingIndex := gitOut(t, dir, "diff", "--cached", "--no-ext-diff", "--", tc.sibling)
			siblingTree := gitOut(t, dir, "diff", "--no-ext-diff", "--", tc.sibling)

			if err := New(allowAll).Revert(context.Background(), dir, tc.target); err != nil {
				t.Fatal(err)
			}
			if got := readFile(t, filepath.Join(dir, tc.target)); got != "base\n" {
				t.Fatalf("target = %q", got)
			}
			if out := gitOut(t, dir, "status", "--porcelain=v1", "-z", "--", tc.target); out != "" {
				t.Fatalf("target still changed: %q", out)
			}
			if got := readFile(t, filepath.Join(dir, tc.sibling)); got != "unstaged sibling\n" {
				t.Fatalf("sibling worktree = %q", got)
			}
			if got := gitOut(t, dir, "diff", "--cached", "--no-ext-diff", "--", tc.sibling); got != siblingIndex || got == "" {
				t.Fatalf("sibling index changed: %q", got)
			}
			if got := gitOut(t, dir, "diff", "--no-ext-diff", "--", tc.sibling); got != siblingTree || got == "" {
				t.Fatalf("sibling worktree diff changed: %q", got)
			}
		})
	}
}

func TestRevertRefusesEntriesWithoutHEADVersion(t *testing.T) {
	dir := newRepo(t, "old.txt", "keep.txt", "sub/x.txt")
	// Added (staged), renamed with an unstaged edit, untracked, and a
	// modified file under a directory that is not itself a file.
	writeFile(t, filepath.Join(dir, "added.txt"), "added\n")
	git(t, dir, "add", "--", "added.txt")
	git(t, dir, "mv", "old.txt", "new.txt")
	writeFile(t, filepath.Join(dir, "new.txt"), "base\nedited\n")
	writeFile(t, filepath.Join(dir, "untracked.txt"), "untracked\n")
	writeFile(t, filepath.Join(dir, "sub/x.txt"), "changed\n")
	before := repoState(t, dir)

	for _, path := range []string{"added.txt", "new.txt", "untracked.txt", "sub", "sub/", "missing.txt"} {
		if err := New(allowAll).Revert(context.Background(), dir, path); err == nil {
			t.Fatalf("Revert(%q) succeeded, want refusal", path)
		}
		if after := repoState(t, dir); after != before {
			t.Fatalf("Revert(%q) changed the repository:\nbefore %q\nafter  %q", path, before, after)
		}
	}
	for path, want := range map[string]string{
		"added.txt":     "added\n",
		"new.txt":       "base\nedited\n",
		"untracked.txt": "untracked\n",
		"sub/x.txt":     "changed\n",
	} {
		if got := readFile(t, filepath.Join(dir, path)); got != want {
			t.Fatalf("%s = %q, want %q", path, got, want)
		}
	}
}

func TestSubdirectoryWorkspaceUsesRepositoryRoot(t *testing.T) {
	dir := newRepo(t, "top.txt", "sub/m.txt", "sub/sub/m.txt")
	git(t, dir, "config", "diff.relative", "true")
	writeFile(t, filepath.Join(dir, "top.txt"), "base\ntop\n")
	writeFile(t, filepath.Join(dir, "sub/m.txt"), "base\none\ntwo\n")
	writeFile(t, filepath.Join(dir, "sub/sub/m.txt"), "base\nnested\n")
	workspace := filepath.Join(dir, "sub")

	st, err := New(allowAll).Status(context.Background(), workspace)
	if err != nil {
		t.Fatal(err)
	}
	want := map[string]int{"top.txt": 1, "sub/m.txt": 2, "sub/sub/m.txt": 1}
	if len(st.Files) != len(want) {
		t.Fatalf("files = %#v", st.Files)
	}
	for _, f := range st.Files {
		if n, ok := want[f.Path]; !ok || f.Status != "M" || f.Additions != n || f.Deletions != 0 {
			t.Fatalf("row %#v, want %d additions", f, want[f.Path])
		}
	}

	diff, err := New(allowAll).Diff(context.Background(), workspace, "sub/m.txt")
	if err != nil || !strings.Contains(diff, "+two") || strings.Contains(diff, "nested") {
		t.Fatalf("diff = %q, %v", diff, err)
	}

	others := func() string {
		return gitOut(t, dir, "diff", "--no-relative", "--no-ext-diff", "--", "top.txt", "sub/sub/m.txt") +
			gitOut(t, dir, "diff", "--cached", "--no-relative", "--no-ext-diff")
	}
	before := others()
	if err := New(allowAll).Revert(context.Background(), workspace, "sub/m.txt"); err != nil {
		t.Fatal(err)
	}
	if got := readFile(t, filepath.Join(dir, "sub/m.txt")); got != "base\n" {
		t.Fatalf("sub/m.txt = %q", got)
	}
	if got := readFile(t, filepath.Join(dir, "sub/sub/m.txt")); got != "base\nnested\n" {
		t.Fatalf("nested same-named file changed: %q", got)
	}
	if after := others(); after != before || !strings.Contains(after, "+top") {
		t.Fatalf("other files changed:\nbefore %q\nafter  %q", before, after)
	}
}
