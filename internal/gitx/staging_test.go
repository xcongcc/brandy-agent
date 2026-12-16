package gitx

import (
	"context"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"slices"
	"strconv"
	"strings"
	"testing"
)

// stagingRepo is a repository with an identity in its own configuration and
// a.txt committed with lines 1 to 30.
type stagingRepo struct {
	dir, gitPath string
	svc          *Service
}

// numbered returns lines 1 to n, each its number unless edit replaces it.
func numbered(n int, edit map[int]string) string {
	var b strings.Builder
	for i := 1; i <= n; i++ {
		if v, ok := edit[i]; ok {
			b.WriteString(v)
		} else {
			b.WriteString(strconv.Itoa(i))
		}
		b.WriteByte('\n')
	}
	return b.String()
}

// plainCmd is plainGit for a command that is expected to fail.
func plainCmd(gitPath, dir string, args ...string) *exec.Cmd {
	cmd := exec.Command(gitPath, append([]string{"-C", dir}, args...)...)
	cmd.Env = append(os.Environ(), "GIT_AUTHOR_NAME=t", "GIT_AUTHOR_EMAIL=t@t", "GIT_COMMITTER_NAME=t", "GIT_COMMITTER_EMAIL=t@t")
	return cmd
}

func newStagingRepo(t *testing.T) stagingRepo {
	t.Helper()
	gitPath := isolatedGit(t)
	dir := t.TempDir()
	plainGit(t, gitPath, dir, "init", "-q", "-b", "main")
	plainGit(t, gitPath, dir, "config", "user.name", "Repo User")
	plainGit(t, gitPath, dir, "config", "user.email", "repo@example.invalid")
	plainGit(t, gitPath, dir, "config", "core.autocrlf", "false")
	writeFile(t, filepath.Join(dir, "a.txt"), numbered(30, nil))
	plainGit(t, gitPath, dir, "add", "a.txt")
	plainGit(t, gitPath, dir, "commit", "-qm", "init")
	return stagingRepo{dir: dir, gitPath: gitPath, svc: New(allowAll)}
}

func (r stagingRepo) git(t *testing.T, args ...string) string {
	t.Helper()
	return plainGit(t, r.gitPath, r.dir, args...)
}

func (r stagingRepo) write(t *testing.T, name, content string) {
	t.Helper()
	writeFile(t, filepath.Join(r.dir, filepath.FromSlash(name)), content)
}

func (r stagingRepo) read(t *testing.T, name string) string {
	t.Helper()
	data, err := os.ReadFile(filepath.Join(r.dir, filepath.FromSlash(name)))
	if err != nil {
		t.Fatal(err)
	}
	return string(data)
}

// index returns the staged content of name.
func (r stagingRepo) index(t *testing.T, name string) string {
	t.Helper()
	return r.git(t, "show", ":"+name)
}

func (r stagingRepo) hunks(t *testing.T, path string) FileHunks {
	t.Helper()
	h, err := r.svc.Hunks(context.Background(), r.dir, path)
	if err != nil {
		t.Fatal(err)
	}
	return h
}

func ids(hs []Hunk, which ...int) []string {
	var out []string
	for _, i := range which {
		out = append(out, hs[i].ID)
	}
	return out
}

func TestStageHunksChoosesHunks(t *testing.T) {
	r := newStagingRepo(t)
	ctx := context.Background()
	work := numbered(30, map[int]string{3: "three", 25: "twenty-five\nextra"})
	r.write(t, "a.txt", work)

	h := r.hunks(t, "a.txt")
	if h.Unstaged.Whole != "" || len(h.Unstaged.Hunks) != 2 || len(h.Staged.Hunks) != 0 {
		t.Fatalf("hunks = %+v", h)
	}
	if h.Unstaged.Hunks[1].Additions != 2 || h.Unstaged.Hunks[1].Deletions != 1 {
		t.Fatalf("second hunk counts = %+v", h.Unstaged.Hunks[1])
	}
	// The second hunk alone: its new-side numbers must not count the first.
	if err := r.svc.StageHunks(ctx, r.dir, "a.txt", ids(h.Unstaged.Hunks, 1)); err != nil {
		t.Fatal(err)
	}
	if got, want := r.index(t, "a.txt"), numbered(30, map[int]string{25: "twenty-five\nextra"}); got != want {
		t.Fatalf("index = %q, want %q", got, want)
	}
	if r.read(t, "a.txt") != work {
		t.Fatal("staging changed the working tree")
	}

	h = r.hunks(t, "a.txt")
	if len(h.Unstaged.Hunks) != 1 || len(h.Staged.Hunks) != 1 {
		t.Fatalf("after staging: %+v", h)
	}
	if err := r.svc.StageHunks(ctx, r.dir, "a.txt", ids(h.Unstaged.Hunks, 0)); err != nil {
		t.Fatal(err)
	}
	if r.index(t, "a.txt") != work {
		t.Fatal("index does not hold both hunks")
	}

	// Unstage the first staged hunk only: the old-side numbers move.
	h = r.hunks(t, "a.txt")
	if len(h.Staged.Hunks) != 2 || len(h.Unstaged.Hunks) != 0 {
		t.Fatalf("after staging both: %+v", h)
	}
	if err := r.svc.UnstageHunks(ctx, r.dir, "a.txt", ids(h.Staged.Hunks, 1)); err != nil {
		t.Fatal(err)
	}
	if got, want := r.index(t, "a.txt"), numbered(30, map[int]string{3: "three"}); got != want {
		t.Fatalf("index after unstage = %q, want %q", got, want)
	}
	if r.read(t, "a.txt") != work {
		t.Fatal("unstaging changed the working tree")
	}
}

func TestDiscardHunksKeepsIndexAndOtherHunks(t *testing.T) {
	r := newStagingRepo(t)
	ctx := context.Background()
	r.write(t, "a.txt", numbered(30, map[int]string{3: "three"}))
	r.git(t, "add", "a.txt")
	r.write(t, "a.txt", numbered(30, map[int]string{3: "three", 10: "ten", 25: "twenty-five"}))

	h := r.hunks(t, "a.txt")
	if len(h.Unstaged.Hunks) != 2 {
		t.Fatalf("unstaged hunks = %+v", h.Unstaged)
	}
	if err := r.svc.DiscardHunks(ctx, r.dir, "a.txt", ids(h.Unstaged.Hunks, 0)); err != nil {
		t.Fatal(err)
	}
	if got, want := r.read(t, "a.txt"), numbered(30, map[int]string{3: "three", 25: "twenty-five"}); got != want {
		t.Fatalf("worktree = %q, want %q", got, want)
	}
	if got, want := r.index(t, "a.txt"), numbered(30, map[int]string{3: "three"}); got != want {
		t.Fatalf("discard changed the index: %q", got)
	}
}

func TestHunkIDsGoStale(t *testing.T) {
	r := newStagingRepo(t)
	ctx := context.Background()
	r.write(t, "a.txt", numbered(30, map[int]string{3: "three", 25: "twenty-five"}))
	h := r.hunks(t, "a.txt")
	before := r.index(t, "a.txt")

	// Any change to the file, even outside the chosen hunk, makes ids stale.
	r.write(t, "a.txt", numbered(30, map[int]string{3: "three", 25: "twenty-five", 14: "fourteen"}))
	for name, op := range map[string]func(context.Context, string, string, []string) error{
		"stage":   r.svc.StageHunks,
		"discard": r.svc.DiscardHunks,
	} {
		if err := op(ctx, r.dir, "a.txt", ids(h.Unstaged.Hunks, 0)); !errors.Is(err, ErrStale) {
			t.Fatalf("%s with a stale id: %v", name, err)
		}
	}
	if err := r.svc.UnstageHunks(ctx, r.dir, "a.txt", ids(h.Unstaged.Hunks, 0)); !errors.Is(err, ErrStale) {
		t.Fatalf("unstage with an unstaged id: %v", err)
	}
	// A well-formed id that names nothing is stale; anything else is invalid.
	if err := r.svc.StageHunks(ctx, r.dir, "a.txt", []string{strings.Repeat("0", 64)}); !errors.Is(err, ErrStale) {
		t.Fatalf("unknown id: %v", err)
	}
	for _, bad := range [][]string{nil, {"zz"}, {strings.Repeat("A", 64)}, {"--cached"}} {
		if err := r.svc.StageHunks(ctx, r.dir, "a.txt", bad); err == nil || errors.Is(err, ErrStale) {
			t.Fatalf("ids %q: %v", bad, err)
		}
	}
	// A file with no changes left is stale too.
	r.git(t, "checkout", "--", "a.txt")
	if err := r.svc.StageHunks(ctx, r.dir, "a.txt", ids(h.Unstaged.Hunks, 0)); !errors.Is(err, ErrStale) {
		t.Fatalf("clean file: %v", err)
	}
	if r.index(t, "a.txt") != before {
		t.Fatal("a refused call changed the index")
	}
}

func TestHunksRejectsBadPaths(t *testing.T) {
	r := newStagingRepo(t)
	ctx := context.Background()
	bad := []string{"", "../x", "/etc/passwd", `\\server\share`, "a\x00b"}
	if runtime.GOOS == "windows" {
		bad = append(bad, "C:/x", `C:\x`)
	}
	for _, p := range bad {
		if _, err := r.svc.Hunks(ctx, r.dir, p); err == nil {
			t.Fatalf("Hunks(%q) accepted", p)
		}
		if err := r.svc.StageFile(ctx, r.dir, p); err == nil {
			t.Fatalf("StageFile(%q) accepted", p)
		}
	}
	// Literal pathspecs: a glob names only itself.
	r.write(t, "a.txt", "changed\n")
	if err := r.svc.StageFile(ctx, r.dir, "*.txt"); err == nil {
		t.Fatal("StageFile(*.txt) accepted")
	}
	if strings.TrimSpace(r.git(t, "diff", "--cached", "--name-only")) != "" {
		t.Fatal("a glob staged files")
	}
}

func TestWholeFileSides(t *testing.T) {
	r := newStagingRepo(t)
	ctx := context.Background()

	// Untracked, then staged as new, then unstaged again.
	r.write(t, "new.txt", "hello\n")
	h := r.hunks(t, "new.txt")
	if h.Unstaged.Whole != WholeUntracked || !strings.Contains(h.Unstaged.Patch, "+hello") {
		t.Fatalf("untracked = %+v", h)
	}
	if err := r.svc.StageHunks(ctx, r.dir, "new.txt", []string{strings.Repeat("0", 64)}); err == nil || errors.Is(err, ErrStale) {
		t.Fatalf("hunk staging of an untracked file: %v", err)
	}
	if err := r.svc.StageFile(ctx, r.dir, "new.txt"); err != nil {
		t.Fatal(err)
	}
	if h = r.hunks(t, "new.txt"); h.Staged.Whole != WholeNew || !strings.Contains(h.Staged.Patch, "+hello") {
		t.Fatalf("staged new file = %+v", h)
	}
	if err := r.svc.UnstageFile(ctx, r.dir, "new.txt"); err != nil {
		t.Fatal(err)
	}
	if h = r.hunks(t, "new.txt"); h.Unstaged.Whole != WholeUntracked {
		t.Fatalf("after unstage = %+v", h)
	}

	// An untracked folder is staged as Status reports it.
	r.write(t, "dir/one.txt", "1\n")
	r.write(t, "dir/two.txt", "2\n")
	if err := r.svc.StageFile(ctx, r.dir, "dir/"); err != nil {
		t.Fatal(err)
	}
	if got := r.git(t, "diff", "--cached", "--name-only"); !strings.Contains(got, "dir/one.txt") || !strings.Contains(got, "dir/two.txt") {
		t.Fatalf("staged = %q", got)
	}

	// Binary.
	writeFile(t, filepath.Join(r.dir, "bin.dat"), "a\x00b")
	r.git(t, "add", "bin.dat")
	r.git(t, "commit", "-qm", "bin")
	writeFile(t, filepath.Join(r.dir, "bin.dat"), "a\x00c")
	if h = r.hunks(t, "bin.dat"); h.Unstaged.Whole != WholeBinary || h.Unstaged.Patch != "" {
		t.Fatalf("binary = %+v", h)
	}
	if err := r.svc.StageFile(ctx, r.dir, "bin.dat"); err != nil {
		t.Fatal(err)
	}
	if h = r.hunks(t, "bin.dat"); h.Staged.Whole != WholeBinary {
		t.Fatalf("staged binary = %+v", h)
	}

	// Deleted in the working tree.
	if err := os.Remove(filepath.Join(r.dir, "a.txt")); err != nil {
		t.Fatal(err)
	}
	if h = r.hunks(t, "a.txt"); h.Unstaged.Whole != WholeDeleted {
		t.Fatalf("deleted = %+v", h)
	}
	if err := r.svc.StageFile(ctx, r.dir, "a.txt"); err != nil {
		t.Fatal(err)
	}
	if got := r.git(t, "status", "--porcelain=v1"); !strings.Contains(got, "D  a.txt") {
		t.Fatalf("deletion not staged: %q", got)
	}
}

func TestRenameUnstagesBothPaths(t *testing.T) {
	r := newStagingRepo(t)
	ctx := context.Background()
	r.git(t, "mv", "a.txt", "b.txt")
	h := r.hunks(t, "b.txt")
	if h.Staged.Whole != WholeRenamed {
		t.Fatalf("rename = %+v", h)
	}
	if err := r.svc.UnstageHunks(ctx, r.dir, "b.txt", []string{strings.Repeat("0", 64)}); err == nil || errors.Is(err, ErrStale) {
		t.Fatalf("hunk unstage of a rename: %v", err)
	}
	if err := r.svc.UnstageFile(ctx, r.dir, "b.txt"); err != nil {
		t.Fatal(err)
	}
	got := r.git(t, "status", "--porcelain=v1")
	if !strings.Contains(got, " D a.txt") || !strings.Contains(got, "?? b.txt") {
		t.Fatalf("status after unstaging the rename = %q", got)
	}
}

func TestModeChangeIsLeftOut(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("no executable bit on Windows")
	}
	r := newStagingRepo(t)
	ctx := context.Background()
	r.git(t, "config", "core.fileMode", "true")
	r.write(t, "a.txt", numbered(30, map[int]string{3: "three"}))
	if err := os.Chmod(filepath.Join(r.dir, "a.txt"), 0o755); err != nil {
		t.Fatal(err)
	}
	h := r.hunks(t, "a.txt")
	if !h.Unstaged.ModeChange || len(h.Unstaged.Hunks) != 1 {
		t.Fatalf("mode change = %+v", h.Unstaged)
	}
	if err := r.svc.StageHunks(ctx, r.dir, "a.txt", ids(h.Unstaged.Hunks, 0)); err != nil {
		t.Fatal(err)
	}
	if got := r.git(t, "ls-files", "-s", "a.txt"); !strings.HasPrefix(got, "100644 ") {
		t.Fatalf("hunk staging changed the mode: %q", got)
	}
	if r.index(t, "a.txt") != numbered(30, map[int]string{3: "three"}) {
		t.Fatal("hunk not staged")
	}
}

func TestSubmoduleAndSymlinkAreWhole(t *testing.T) {
	r := newStagingRepo(t)
	sub := filepath.Join(r.dir, "sub")
	if err := os.Mkdir(sub, 0o755); err != nil {
		t.Fatal(err)
	}
	plainGit(t, r.gitPath, sub, "init", "-q", "-b", "main")
	plainGit(t, r.gitPath, sub, "commit", "-q", "--allow-empty", "-m", "one")
	r.git(t, "add", "sub")
	r.git(t, "commit", "-qm", "gitlink")
	plainGit(t, r.gitPath, sub, "commit", "-q", "--allow-empty", "-m", "two")
	if h := r.hunks(t, "sub"); h.Unstaged.Whole != WholeSubmodule {
		t.Fatalf("submodule = %+v", h)
	}
	if runtime.GOOS == "windows" {
		return
	}
	if err := os.Symlink("a.txt", filepath.Join(r.dir, "link")); err != nil {
		t.Fatal(err)
	}
	r.git(t, "add", "link")
	r.git(t, "commit", "-qm", "link")
	if err := os.Remove(filepath.Join(r.dir, "link")); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink("other", filepath.Join(r.dir, "link")); err != nil {
		t.Fatal(err)
	}
	if h := r.hunks(t, "link"); h.Unstaged.Whole != WholeSymlink {
		t.Fatalf("symlink = %+v", h)
	}
}

func TestConflictRefusesStagingAndCommit(t *testing.T) {
	r := newStagingRepo(t)
	ctx := context.Background()
	r.git(t, "checkout", "-q", "-b", "other")
	r.write(t, "a.txt", numbered(30, map[int]string{3: "theirs"}))
	r.git(t, "commit", "-qam", "theirs")
	r.git(t, "checkout", "-q", "main")
	r.write(t, "a.txt", numbered(30, map[int]string{3: "ours"}))
	r.git(t, "commit", "-qam", "ours")
	cmd := plainCmd(r.gitPath, r.dir, "merge", "other")
	_ = cmd.Run() // conflicts
	h := r.hunks(t, "a.txt")
	if h.Unstaged.Whole != WholeConflict || h.Staged.Whole != WholeConflict {
		t.Fatalf("conflict = %+v", h)
	}
	if err := r.svc.StageFile(ctx, r.dir, "a.txt"); err == nil {
		t.Fatal("StageFile of a conflict")
	}
	if err := r.svc.StageHunks(ctx, r.dir, "a.txt", []string{strings.Repeat("0", 64)}); err == nil || errors.Is(err, ErrStale) {
		t.Fatalf("StageHunks of a conflict: %v", err)
	}
	if _, err := r.svc.Commit(ctx, r.dir, "merge"); err == nil || !strings.Contains(err.Error(), "merge is in progress") {
		t.Fatalf("commit during a merge: %v", err)
	}
}

func TestNoNewlineAndCRLF(t *testing.T) {
	r := newStagingRepo(t)
	ctx := context.Background()

	// No newline at the end, before and after.
	r.write(t, "eof.txt", "1\n2\n3\n4\n5\n6\n7\n8\n9\nlast")
	r.git(t, "add", "eof.txt")
	r.git(t, "commit", "-qm", "eof")
	r.write(t, "eof.txt", "one\n2\n3\n4\n5\n6\n7\n8\n9\nLAST")
	h := r.hunks(t, "eof.txt")
	if len(h.Unstaged.Hunks) != 2 || !slices.Contains(h.Unstaged.Hunks[1].Lines, `\ No newline at end of file`) {
		t.Fatalf("eof hunks = %+v", h.Unstaged.Hunks)
	}
	if err := r.svc.StageHunks(ctx, r.dir, "eof.txt", ids(h.Unstaged.Hunks, 1)); err != nil {
		t.Fatal(err)
	}
	if got := r.index(t, "eof.txt"); got != "1\n2\n3\n4\n5\n6\n7\n8\n9\nLAST" {
		t.Fatalf("eof index = %q", got)
	}

	// CRLF stored in the repository.
	crlf := strings.ReplaceAll(numbered(20, nil), "\n", "\r\n")
	r.write(t, "crlf.txt", crlf)
	r.git(t, "add", "crlf.txt")
	r.git(t, "commit", "-qm", "crlf")
	edited := strings.ReplaceAll(numbered(20, map[int]string{2: "two", 18: "eighteen"}), "\n", "\r\n")
	r.write(t, "crlf.txt", edited)
	h = r.hunks(t, "crlf.txt")
	if len(h.Unstaged.Hunks) != 2 {
		t.Fatalf("crlf hunks = %+v", h.Unstaged.Hunks)
	}
	if err := r.svc.StageHunks(ctx, r.dir, "crlf.txt", ids(h.Unstaged.Hunks, 0)); err != nil {
		t.Fatal(err)
	}
	if got, want := r.index(t, "crlf.txt"), strings.ReplaceAll(numbered(20, map[int]string{2: "two"}), "\n", "\r\n"); got != want {
		t.Fatalf("crlf index = %q", got)
	}
	h = r.hunks(t, "crlf.txt")
	if err := r.svc.DiscardHunks(ctx, r.dir, "crlf.txt", ids(h.Unstaged.Hunks, 0)); err != nil {
		t.Fatal(err)
	}
	if got, want := r.read(t, "crlf.txt"), strings.ReplaceAll(numbered(20, map[int]string{2: "two"}), "\n", "\r\n"); got != want {
		t.Fatalf("crlf worktree = %q", got)
	}

	// core.autocrlf: the index holds LF, the working tree CRLF.
	r.git(t, "config", "core.autocrlf", "true")
	r.write(t, "auto.txt", numbered(20, nil))
	r.git(t, "add", "auto.txt")
	r.git(t, "commit", "-qm", "auto")
	r.write(t, "auto.txt", strings.ReplaceAll(numbered(20, map[int]string{2: "two", 18: "eighteen"}), "\n", "\r\n"))
	h = r.hunks(t, "auto.txt")
	if len(h.Unstaged.Hunks) != 2 {
		t.Fatalf("autocrlf hunks = %+v", h.Unstaged.Hunks)
	}
	if err := r.svc.DiscardHunks(ctx, r.dir, "auto.txt", ids(h.Unstaged.Hunks, 1)); err != nil {
		t.Fatal(err)
	}
	if got, want := r.read(t, "auto.txt"), strings.ReplaceAll(numbered(20, map[int]string{2: "two"}), "\n", "\r\n"); got != want {
		t.Fatalf("autocrlf worktree = %q", got)
	}
	h = r.hunks(t, "auto.txt")
	if err := r.svc.StageHunks(ctx, r.dir, "auto.txt", ids(h.Unstaged.Hunks, 0)); err != nil {
		t.Fatal(err)
	}
	if got := r.index(t, "auto.txt"); got != numbered(20, map[int]string{2: "two"}) {
		t.Fatalf("autocrlf index = %q", got)
	}
}

// TestStagingIgnoresDiffAndApplyConfig sets the configuration that changes
// git's patch format or what apply accepts; staging must still work.
func TestStagingIgnoresDiffAndApplyConfig(t *testing.T) {
	r := newStagingRepo(t)
	ctx := context.Background()
	for _, kv := range [][2]string{
		{"diff.noprefix", "true"},
		{"diff.mnemonicPrefix", "true"},
		{"color.ui", "always"},
		{"color.diff", "always"},
		{"diff.context", "0"},
		{"diff.interHunkContext", "10"},
		{"diff.suppressBlankEmpty", "true"},
		{"apply.whitespace", "error"},
		{"apply.ignoreWhitespace", "change"},
		{"core.quotePath", "true"},
	} {
		r.git(t, "config", kv[0], kv[1])
	}
	base := numbered(30, map[int]string{2: "", 28: ""})
	r.write(t, "é.txt", base)
	r.git(t, "add", "é.txt")
	r.git(t, "commit", "-qm", "base")
	// Trailing whitespace, which apply.whitespace=error refuses.
	work := numbered(30, map[int]string{2: "", 4: "four  ", 26: "twenty-six", 28: ""})
	r.write(t, "é.txt", work)
	h := r.hunks(t, "é.txt")
	if len(h.Unstaged.Hunks) != 2 || strings.Contains(strings.Join(h.Unstaged.Hunks[0].Lines, ""), "\x1b") {
		t.Fatalf("hunks = %+v", h.Unstaged)
	}
	if err := r.svc.StageHunks(ctx, r.dir, "é.txt", ids(h.Unstaged.Hunks, 0)); err != nil {
		t.Fatal(err)
	}
	if got, want := r.index(t, "é.txt"), numbered(30, map[int]string{2: "", 4: "four  ", 28: ""}); got != want {
		t.Fatalf("index = %q, want %q", got, want)
	}
}

// clearIdentityEnv removes the identity variables a surrounding git (a
// pre-commit hook running the tests) exports, which override configuration.
func clearIdentityEnv(t *testing.T) {
	t.Helper()
	for _, v := range []string{"GIT_AUTHOR_NAME", "GIT_AUTHOR_EMAIL", "GIT_AUTHOR_DATE", "GIT_COMMITTER_NAME", "GIT_COMMITTER_EMAIL", "GIT_COMMITTER_DATE", "EMAIL"} {
		t.Setenv(v, "")
		os.Unsetenv(v)
	}
}

func TestCommitRecordsTheIndex(t *testing.T) {
	clearIdentityEnv(t)
	r := newStagingRepo(t)
	ctx := context.Background()
	if _, err := r.svc.Commit(ctx, r.dir, "  \n "); err == nil {
		t.Fatal("empty message accepted")
	}
	r.write(t, "a.txt", numbered(30, map[int]string{3: "three", 25: "twenty-five"}))
	if _, err := r.svc.Commit(ctx, r.dir, "nothing"); err == nil || err.Error() != "nothing is staged" {
		t.Fatalf("commit with nothing staged: %v", err)
	}
	h := r.hunks(t, "a.txt")
	if err := r.svc.StageHunks(ctx, r.dir, "a.txt", ids(h.Unstaged.Hunks, 0)); err != nil {
		t.Fatal(err)
	}
	msg := "fix: stage part\n\n# kept, not a comment\nbody line"
	res, err := r.svc.Commit(ctx, r.dir, "\n"+msg+"\n\n")
	if err != nil {
		t.Fatal(err)
	}
	if res.Subject != "fix: stage part" || res.Hash == "" || !strings.HasPrefix(r.git(t, "rev-parse", "HEAD"), res.Hash) {
		t.Fatalf("result = %+v", res)
	}
	if got := r.git(t, "log", "-1", "--format=%B"); strings.TrimRight(got, "\n") != msg {
		t.Fatalf("message = %q", got)
	}
	if got := r.git(t, "log", "-1", "--format=%an <%ae>|%cn <%ce>"); got != "Repo User <repo@example.invalid>|Repo User <repo@example.invalid>\n" {
		t.Fatalf("identity = %q", got)
	}
	if got := r.git(t, "show", "HEAD:a.txt"); got != numbered(30, map[int]string{3: "three"}) {
		t.Fatalf("committed = %q", got)
	}
	if got := r.git(t, "status", "--porcelain=v1"); got != " M a.txt\n" {
		t.Fatalf("status after commit = %q", got)
	}
}

func TestCommitWithoutHEAD(t *testing.T) {
	gitPath := isolatedGit(t)
	dir := t.TempDir()
	plainGit(t, gitPath, dir, "init", "-q", "-b", "main")
	plainGit(t, gitPath, dir, "config", "user.name", "U")
	plainGit(t, gitPath, dir, "config", "user.email", "u@example.invalid")
	r := stagingRepo{dir: dir, gitPath: gitPath, svc: New(allowAll)}
	ctx := context.Background()
	r.write(t, "f.txt", "a\n")
	if err := r.svc.StageFile(ctx, dir, "f.txt"); err != nil {
		t.Fatal(err)
	}
	r.write(t, "f.txt", "a\nb\n")
	h := r.hunks(t, "f.txt")
	if h.Staged.Whole != WholeNew || len(h.Unstaged.Hunks) != 1 {
		t.Fatalf("unborn hunks = %+v", h)
	}
	// Unstaging on an unborn branch drops the entry, even when the index
	// differs from the working tree.
	if err := r.svc.UnstageFile(ctx, dir, "f.txt"); err != nil {
		t.Fatal(err)
	}
	if got := r.git(t, "status", "--porcelain=v1"); got != "?? f.txt\n" {
		t.Fatalf("status = %q", got)
	}
	if err := r.svc.StageFile(ctx, dir, "f.txt"); err != nil {
		t.Fatal(err)
	}
	if _, err := r.svc.Commit(ctx, dir, "root"); err != nil {
		t.Fatal(err)
	}
	if got := r.git(t, "rev-list", "--count", "HEAD"); got != "1\n" {
		t.Fatalf("commits = %q", got)
	}
}

func TestCommitNeedsIdentity(t *testing.T) {
	r := newStagingRepo(t)
	r.git(t, "config", "--unset", "user.name")
	r.git(t, "config", "--unset", "user.email")
	r.git(t, "config", "user.useConfigOnly", "true")
	clearIdentityEnv(t)
	r.write(t, "a.txt", "x\n")
	r.git(t, "add", "a.txt")
	if _, err := r.svc.Commit(context.Background(), r.dir, "m"); err == nil || !strings.Contains(err.Error(), "user.name and user.email") {
		t.Fatalf("commit without identity: %v", err)
	}
}

// TestCommitSkipsHooksAndSigning arms every commit hook and a signing
// program. Plain git runs them; brandy's commit runs none, and refuses a
// configuration that asks for a signature instead of committing unsigned.
func TestCommitSkipsHooksAndSigning(t *testing.T) {
	repo := armedRepo(t, isolatedGit(t))
	r := stagingRepo{dir: repo.dir, gitPath: repo.gitPath, svc: New(allowAll)}
	r.git(t, "config", "user.name", "U")
	r.git(t, "config", "user.email", "u@example.invalid")
	hooks := []string{"pre-commit", "prepare-commit-msg", "commit-msg", "post-commit"}
	touch := func(name string) string { return "touch " + shellPath(filepath.Join(repo.markers, name)) }
	for _, hook := range hooks {
		script := "#!/bin/sh\n" + touch(hook) + "\n"
		if err := os.WriteFile(filepath.Join(repo.dir, ".git", "hooks", hook), []byte(script), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	signer := filepath.Join(t.TempDir(), "sign.sh")
	if err := os.WriteFile(signer, []byte("#!/bin/sh\n"+touch("gpg")+"\nexit 1\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	r.git(t, "config", "gpg.program", filepath.ToSlash(signer))

	repo.dirty(t)
	r.git(t, "add", "a.txt")
	_ = plainCmd(repo.gitPath, repo.dir, "commit", "-S", "-qm", "plain").Run() // the signer fails
	r.git(t, "commit", "-qm", "plain")
	repo.requireArmed(t, append(hooks, "gpg", "post-index-change")...)

	r.write(t, "a.txt", "three\n")
	r.git(t, "add", "a.txt")
	repo.clear(t)
	r.git(t, "config", "commit.gpgSign", "true")
	if _, err := r.svc.Commit(context.Background(), repo.dir, "signed"); err == nil || !strings.Contains(err.Error(), "commit.gpgSign") {
		t.Fatalf("commit with commit.gpgSign: %v", err)
	}
	r.git(t, "config", "commit.gpgSign", "false")
	if _, err := r.svc.Commit(context.Background(), repo.dir, "brandy"); err != nil {
		t.Fatal(err)
	}
	repo.requireBlocked(t, append(hooks, "gpg", "fsmonitor", "post-index-change")...)
	if got := r.git(t, "log", "-1", "--format=%s %G?"); got != "brandy N\n" {
		t.Fatalf("head = %q", got)
	}
}

// TestStagingSkipsFsmonitorAndHooks runs the index and working-tree writes
// in the armed repository.
func TestStagingSkipsFsmonitorAndHooks(t *testing.T) {
	repo := armedRepo(t, isolatedGit(t))
	r := stagingRepo{dir: repo.dir, gitPath: repo.gitPath, svc: New(allowAll)}
	ctx := context.Background()
	repo.dirty(t)
	r.git(t, "add", "a.txt")
	repo.requireArmed(t, "fsmonitor", "post-index-change")
	r.git(t, "reset", "-q")
	repo.clear(t)

	repo.dirty(t)
	h := r.hunks(t, "a.txt")
	if len(h.Unstaged.Hunks) != 1 {
		t.Fatalf("hunks = %+v", h)
	}
	if err := r.svc.StageHunks(ctx, repo.dir, "a.txt", ids(h.Unstaged.Hunks, 0)); err != nil {
		t.Fatal(err)
	}
	h = r.hunks(t, "a.txt")
	if err := r.svc.UnstageHunks(ctx, repo.dir, "a.txt", ids(h.Staged.Hunks, 0)); err != nil {
		t.Fatal(err)
	}
	if err := r.svc.StageFile(ctx, repo.dir, "a.txt"); err != nil {
		t.Fatal(err)
	}
	if err := r.svc.UnstageFile(ctx, repo.dir, "a.txt"); err != nil {
		t.Fatal(err)
	}
	h = r.hunks(t, "a.txt")
	if err := r.svc.DiscardHunks(ctx, repo.dir, "a.txt", ids(h.Unstaged.Hunks, 0)); err != nil {
		t.Fatal(err)
	}
	repo.requireBlocked(t, "fsmonitor", "post-index-change", "textconv")
}
