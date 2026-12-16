package gitx

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"testing"
)

func reviewFile(t *testing.T, r ReviewDiff, path string) ReviewFile {
	t.Helper()
	for _, f := range r.Files {
		if f.Path == path {
			return f
		}
	}
	t.Fatalf("no file %q in review files %+v", path, r.Files)
	return ReviewFile{}
}

func TestReviewUncommitted(t *testing.T) {
	r := newStagingRepo(t)
	ctx := context.Background()
	writeFile(t, filepath.Join(r.dir, "gone.txt"), "x\ny\n")
	r.git(t, "add", "gone.txt")
	r.git(t, "commit", "-qm", "gone")
	r.git(t, "rm", "-q", "gone.txt")
	// Line 5 staged, line 20 unstaged: both are uncommitted.
	writeFile(t, filepath.Join(r.dir, "a.txt"), numbered(30, map[int]string{5: "five"}))
	r.git(t, "add", "a.txt")
	writeFile(t, filepath.Join(r.dir, "a.txt"), numbered(30, map[int]string{5: "five", 20: "twenty"}))
	writeFile(t, filepath.Join(r.dir, "new file é.txt"), "alpha\nbeta\ngamma")
	writeFile(t, filepath.Join(r.dir, "bin.dat"), "a\x00b")

	got, err := Review(ctx, allowAll, r.dir, ReviewUncommitted, "")
	if err != nil {
		t.Fatal(err)
	}
	head := strings.TrimSpace(r.git(t, "rev-parse", "HEAD"))
	if got.Target != ReviewUncommitted || got.Head != head || got.BaseCommit != head || got.Branch != "main" {
		t.Fatalf("review = %+v", got)
	}
	a := reviewFile(t, got, "a.txt")
	if !slices.Equal(a.Ranges, []ReviewRange{{2, 8}, {17, 23}}) || a.Deleted || a.Partial {
		t.Fatalf("a.txt = %+v", a)
	}
	gone := reviewFile(t, got, "gone.txt")
	if !gone.Deleted || !slices.Equal(gone.Ranges, []ReviewRange{{1, 2}}) {
		t.Fatalf("gone.txt = %+v", gone)
	}
	added := reviewFile(t, got, "new file é.txt")
	if !slices.Equal(added.Ranges, []ReviewRange{{1, 3}}) {
		t.Fatalf("untracked = %+v", added)
	}
	if !strings.Contains(got.Diff, "+five") || !strings.Contains(got.Diff, "+twenty") || !strings.Contains(got.Diff, "+gamma\n\\ No newline at end of file\n") {
		t.Fatalf("diff = %q", got.Diff)
	}
	// A binary untracked file is not rendered and is named as skipped; the
	// size limit cut nothing, so the review is not truncated.
	if got.SkippedCount != 1 || !slices.Equal(got.Skipped, []string{"bin.dat"}) {
		t.Fatalf("skipped = %v (%d)", got.Skipped, got.SkippedCount)
	}
	if got.OmittedCount != 0 || len(got.Omitted) != 0 || got.Truncated {
		t.Fatalf("omitted = %v (%d), truncated %v", got.Omitted, got.OmittedCount, got.Truncated)
	}
}

// An untracked symbolic link is shown as its target text, as git shows a
// link, and never followed: a link to an ignored secret or to the Git
// configuration does not put their content in the review.
func TestReviewUntrackedLinksAreNotFollowed(t *testing.T) {
	if runtime.GOOS == "windows" {
		return
	}
	r := newStagingRepo(t)
	ctx := context.Background()
	writeFile(t, filepath.Join(r.dir, ".gitignore"), ".env\n")
	r.git(t, "add", ".gitignore")
	r.git(t, "commit", "-qm", "ignore")
	writeFile(t, filepath.Join(r.dir, ".env"), "SECRET=hunter2\n")
	r.git(t, "config", "remote.origin.url", "https://user:token-in-url@example.com/r.git")
	for name, target := range map[string]string{"env-link": ".env", "config-link": ".git/config"} {
		if err := os.Symlink(target, filepath.Join(r.dir, name)); err != nil {
			t.Fatal(err)
		}
	}
	// A file under a linked directory is not read either.
	if err := os.Symlink(".git", filepath.Join(r.dir, "gitdir")); err != nil {
		t.Fatal(err)
	}

	got, err := Review(ctx, allowAll, r.dir, ReviewUncommitted, "")
	if err != nil {
		t.Fatal(err)
	}
	for _, secret := range []string{"hunter2", "token-in-url", "[core]"} {
		if strings.Contains(got.Diff, secret) {
			t.Fatalf("diff holds %q:\n%s", secret, got.Diff)
		}
	}
	want := "diff --git a/env-link b/env-link\nnew file mode 120000 (untracked symbolic link)\n" +
		"--- /dev/null\n+++ b/env-link\n@@ -0,0 +1,1 @@\n+.env\n\\ No newline at end of file\n"
	if !strings.Contains(got.Diff, want) {
		t.Fatalf("diff = %q", got.Diff)
	}
	if !slices.Equal(reviewFile(t, got, "env-link").Ranges, []ReviewRange{{1, 1}}) {
		t.Fatalf("env-link = %+v", reviewFile(t, got, "env-link"))
	}
	reviewFile(t, got, "config-link")
	if got.Truncated || got.OmittedCount != 0 {
		t.Fatalf("truncated %v, omitted %v", got.Truncated, got.Omitted)
	}
}

// Once an untracked file does not fit, later ones are listed as omitted
// without being read, even ones that would fit or could not be shown.
func TestReviewUntrackedStopsAtTheLimit(t *testing.T) {
	r := newStagingRepo(t)
	ctx := context.Background()
	line := strings.Repeat("y", 99) + "\n"
	writeFile(t, filepath.Join(r.dir, "a-big.txt"), strings.Repeat(line, MaxReviewBytes*3/4/100))
	writeFile(t, filepath.Join(r.dir, "b-big.txt"), strings.Repeat(line, MaxReviewBytes/2/100))
	writeFile(t, filepath.Join(r.dir, "c-small.txt"), "c\n")
	writeFile(t, filepath.Join(r.dir, "d-bin.dat"), "a\x00b")

	got, err := Review(ctx, allowAll, r.dir, ReviewUncommitted, "")
	if err != nil {
		t.Fatal(err)
	}
	if len(got.Diff) > MaxReviewBytes || len(got.Files) != 1 || got.Files[0].Path != "a-big.txt" {
		t.Fatalf("%d bytes, files %+v", len(got.Diff), got.Files)
	}
	if !slices.Equal(got.Omitted, []string{"b-big.txt", "c-small.txt", "d-bin.dat"}) || got.OmittedCount != 3 || !got.Truncated {
		t.Fatalf("omitted = %v (%d), truncated %v", got.Omitted, got.OmittedCount, got.Truncated)
	}
	if got.SkippedCount != 0 {
		t.Fatalf("skipped = %v", got.Skipped)
	}
}

func TestReviewStagedOnly(t *testing.T) {
	r := newStagingRepo(t)
	ctx := context.Background()
	writeFile(t, filepath.Join(r.dir, "a.txt"), numbered(30, map[int]string{5: "five"}))
	r.git(t, "add", "a.txt")
	writeFile(t, filepath.Join(r.dir, "a.txt"), numbered(30, map[int]string{5: "five", 20: "twenty"}))
	writeFile(t, filepath.Join(r.dir, "untracked.txt"), "u\n")

	got, err := Review(ctx, allowAll, r.dir, ReviewStaged, "")
	if err != nil {
		t.Fatal(err)
	}
	if len(got.Files) != 1 || !slices.Equal(reviewFile(t, got, "a.txt").Ranges, []ReviewRange{{2, 8}}) {
		t.Fatalf("files = %+v", got.Files)
	}
	if strings.Contains(got.Diff, "twenty") || got.Truncated || got.OmittedCount != 0 {
		t.Fatalf("staged review = %+v", got)
	}

	r.git(t, "reset", "-q")
	if _, err := Review(ctx, allowAll, r.dir, ReviewStaged, ""); !errors.Is(err, ErrNoReviewChanges) {
		t.Fatalf("nothing staged: err = %v", err)
	}
}

func TestReviewBranch(t *testing.T) {
	r := newStagingRepo(t)
	ctx := context.Background()
	r.git(t, "checkout", "-q", "-b", "feature")
	writeFile(t, filepath.Join(r.dir, "a.txt"), numbered(30, map[int]string{10: "ten"}))
	r.git(t, "commit", "-qam", "feature change")
	base := strings.TrimSpace(r.git(t, "rev-parse", "main"))
	// main moves on; the review still starts at the merge base.
	r.git(t, "checkout", "-q", "main")
	writeFile(t, filepath.Join(r.dir, "main.txt"), "m\n")
	r.git(t, "add", "main.txt")
	r.git(t, "commit", "-qm", "main change")
	r.git(t, "checkout", "-q", "feature")
	// Uncommitted work is not part of a branch review.
	writeFile(t, filepath.Join(r.dir, "a.txt"), numbered(30, map[int]string{10: "ten", 25: "dirty"}))

	got, err := Review(ctx, allowAll, r.dir, ReviewBranch, "main")
	if err != nil {
		t.Fatal(err)
	}
	if got.Base != "main" || got.BaseCommit != base || got.Branch != "feature" {
		t.Fatalf("review = %+v", got)
	}
	if len(got.Files) != 1 || !slices.Equal(got.Files[0].Ranges, []ReviewRange{{7, 13}}) {
		t.Fatalf("files = %+v", got.Files)
	}
	if strings.Contains(got.Diff, "dirty") || strings.Contains(got.Diff, "main.txt") {
		t.Fatalf("diff = %q", got.Diff)
	}
	if _, err := Review(ctx, allowAll, r.dir, ReviewBranch, "HEAD~1"); err != nil {
		t.Fatalf("HEAD~1: %v", err)
	}
	if _, err := Review(ctx, allowAll, r.dir, ReviewBranch, "no-such-branch"); err == nil || !strings.Contains(err.Error(), "does not name a commit") {
		t.Fatalf("missing base: err = %v", err)
	}
	if _, err := Review(ctx, allowAll, r.dir, ReviewBranch, "feature"); !errors.Is(err, ErrNoReviewChanges) {
		t.Fatalf("base is HEAD: err = %v", err)
	}
	// A blob is not a commit.
	if _, err := Review(ctx, allowAll, r.dir, ReviewBranch, "HEAD:a.txt"); err == nil {
		t.Fatal("a blob was accepted as the base")
	}
}

// TestReviewBaseRunsNoGit: a base git could read as an option, or one with
// whitespace or control characters, is refused before any git starts.
func TestReviewBaseRunsNoGit(t *testing.T) {
	r := newStagingRepo(t)
	marker := filepath.Join(t.TempDir(), "out")
	rec := record(t)
	ctx := context.Background()
	for _, base := range []string{"", " ", "-", "--output=" + marker, "-p", "--end-of-options", "main x", "main\n", "a\x00b", "a\tb", strings.Repeat("a", maxReviewBase+1), "\xff"} {
		if _, err := Review(ctx, allowAll, r.dir, ReviewBranch, base); err == nil {
			t.Fatalf("base %q accepted", base)
		}
	}
	for _, target := range []string{"", "HEAD", "working", "--cached"} {
		if _, err := Review(ctx, allowAll, r.dir, target, ""); err == nil {
			t.Fatalf("target %q accepted", target)
		}
	}
	if _, err := Review(ctx, allowAll, r.dir, ReviewStaged, "main"); err == nil {
		t.Fatal("a staged review took a base")
	}
	if calls := rec.calls(); len(calls) != 0 {
		t.Fatalf("git started for an invalid request: %v", calls[0].Args)
	}
	if _, err := os.Stat(marker); err == nil {
		t.Fatal("an option in the base reached git")
	}
}

// TestReviewBaseIsVerified: the base reaches git only as the operand of
// rev-parse --verify after --end-of-options, and later commands use the
// object id it returned.
func TestReviewBaseIsVerified(t *testing.T) {
	r := newStagingRepo(t)
	r.git(t, "checkout", "-q", "-b", "feature")
	writeFile(t, filepath.Join(r.dir, "a.txt"), numbered(30, map[int]string{10: "ten"}))
	r.git(t, "commit", "-qam", "feature change")
	rec := record(t)
	if _, err := Review(context.Background(), allowAll, r.dir, ReviewBranch, "main"); err != nil {
		t.Fatal(err)
	}
	verified := false
	for _, cmd := range rec.calls() {
		for i, arg := range cmd.Args {
			if !strings.HasPrefix(arg, "main") {
				continue
			}
			if arg != "main^{commit}" || i < 3 || !slices.Equal(cmd.Args[i-3:i], []string{"--verify", "--quiet", "--end-of-options"}) {
				t.Fatalf("the base reached git outside rev-parse --verify: %v", cmd.Args)
			}
			verified = true
		}
	}
	if !verified {
		t.Fatal("the base was not verified")
	}
}

func TestReviewUnbornHead(t *testing.T) {
	gitPath := isolatedGit(t)
	dir := t.TempDir()
	plainGit(t, gitPath, dir, "init", "-q", "-b", "main")
	writeFile(t, filepath.Join(dir, "a.txt"), "one\ntwo\n")
	plainGit(t, gitPath, dir, "add", "a.txt")
	ctx := context.Background()
	got, err := Review(ctx, allowAll, dir, ReviewStaged, "")
	if err != nil || got.Head != "" || !slices.Equal(reviewFile(t, got, "a.txt").Ranges, []ReviewRange{{1, 2}}) {
		t.Fatalf("staged before the first commit = %+v, %v", got, err)
	}
	for _, target := range []string{ReviewUncommitted, ReviewBranch} {
		base := ""
		if target == ReviewBranch {
			base = "main"
		}
		if _, err := Review(ctx, allowAll, dir, target, base); err == nil || !strings.Contains(err.Error(), "no commits yet") {
			t.Fatalf("%s before the first commit: err = %v", target, err)
		}
	}
}

func TestReviewTruncates(t *testing.T) {
	r := newStagingRepo(t)
	ctx := context.Background()
	// The diff of big.txt alone is larger than the limit; small.txt sorts
	// after it.
	line := strings.Repeat("x", 99) + "\n"
	writeFile(t, filepath.Join(r.dir, "big.txt"), "")
	writeFile(t, filepath.Join(r.dir, "small.txt"), "s\n")
	r.git(t, "add", ".")
	r.git(t, "commit", "-qm", "files")
	// The committed big.txt; the working tree then changes every 15th line,
	// so the diff has hundreds of hunks.
	var edited strings.Builder
	n := 0
	for edited.Len() < 4*MaxReviewBytes {
		n++
		if n%20 == 0 {
			edited.WriteString("changed\n")
		} else {
			edited.WriteString(line)
		}
	}
	writeFile(t, filepath.Join(r.dir, "big.txt"), edited.String())
	r.git(t, "add", "big.txt")
	r.git(t, "commit", "-qm", "base")
	var edited2 strings.Builder
	for i, l := range strings.SplitAfter(edited.String(), "\n") {
		if i%15 == 5 {
			edited2.WriteString("edit\n")
		} else {
			edited2.WriteString(l)
		}
	}
	writeFile(t, filepath.Join(r.dir, "big.txt"), edited2.String())
	writeFile(t, filepath.Join(r.dir, "small.txt"), "t\n")

	got, err := Review(ctx, allowAll, r.dir, ReviewUncommitted, "")
	if err != nil {
		t.Fatal(err)
	}
	if len(got.Diff) > MaxReviewBytes || !got.Truncated {
		t.Fatalf("diff %d bytes, truncated %v", len(got.Diff), got.Truncated)
	}
	f := reviewFile(t, got, "big.txt")
	if !f.Partial || len(f.Ranges) == 0 {
		t.Fatalf("big.txt = partial %v, %d ranges", f.Partial, len(f.Ranges))
	}
	if !slices.Equal(got.Omitted, []string{"small.txt"}) || got.OmittedCount != 1 {
		t.Fatalf("omitted = %v (%d)", got.Omitted, got.OmittedCount)
	}
	// The shown text ends with the last complete hunk: every hunk header in
	// it has a range, and the text parses again to the same ranges.
	if c := strings.Count(got.Diff, "\n@@ "); c != len(f.Ranges) {
		t.Fatalf("%d hunk headers, %d ranges", c, len(f.Ranges))
	}
	_, again, _ := parseReviewDiff(got.Diff, false, map[string]bool{"big.txt": true})
	if len(again) != 1 || !slices.Equal(again[0].Ranges, f.Ranges) {
		t.Fatalf("the shown diff does not parse to its ranges: %+v", again)
	}
}

func TestParseReviewDiffQuotedPaths(t *testing.T) {
	diff := "diff --git \"a/sp ace\\303\\251.txt\" \"b/sp ace\\303\\251.txt\"\n" +
		"index 1..2 100644\n" +
		"--- \"a/sp ace\\303\\251.txt\"\n" +
		"+++ \"b/sp ace\\303\\251.txt\"\n" +
		"@@ -1 +1,2 @@\n-a\n+b\n+c\n" +
		"diff --git a/bin b/bin\nindex 1..2 100644\nBinary files a/bin and b/bin differ\n" +
		"diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -1,2 +1,2 @@\n-a\n"
	text, files, cut := parseReviewDiff(diff, false, map[string]bool{"sp aceé.txt": true, "bin": true, "x": true})
	if cut || text != diff {
		t.Fatalf("cut %v, text %q", cut, text)
	}
	if len(files) != 3 || files[0].Path != "sp aceé.txt" || !slices.Equal(files[0].Ranges, []ReviewRange{{1, 2}}) {
		t.Fatalf("files = %+v", files)
	}
	// A binary file and a hunk that does not parse are shown without ranges.
	if files[1].Path != "bin" || len(files[1].Ranges) != 0 || files[2].Path != "x" || len(files[2].Ranges) != 0 {
		t.Fatalf("files = %+v", files)
	}
	// A path git did not list as changed gets no ranges.
	_, files, _ = parseReviewDiff(diff, false, map[string]bool{})
	if len(files[0].Ranges) != 0 {
		t.Fatalf("unknown path has ranges: %+v", files[0])
	}
}

func TestReviewNoChanges(t *testing.T) {
	r := newStagingRepo(t)
	if _, err := Review(context.Background(), allowAll, r.dir, ReviewUncommitted, ""); !errors.Is(err, ErrNoReviewChanges) {
		t.Fatalf("err = %v", err)
	}
}

func TestReviewSkipsTextconv(t *testing.T) {
	repo := armedRepo(t, isolatedGit(t))
	repo.dirty(t)
	repo.clear(t)
	got, err := Review(context.Background(), allowAll, repo.dir, ReviewUncommitted, "")
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(got.Diff, "CONVERTED") || !strings.Contains(got.Diff, "+two") {
		t.Fatalf("diff is not the raw patch: %q", got.Diff)
	}
	repo.requireBlocked(t, "textconv", "fsmonitor", "post-index-change")
}
