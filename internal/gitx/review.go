package gitx

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"unicode"
	"unicode/utf8"
)

// Review mode (ADR-044). Go reads the changes under review with fixed diff
// options, bounds them, and records which lines of which files a finding may
// name; pi only ever sees this text and reads the files itself with its
// read-only tools.

// Review targets.
const (
	// ReviewUncommitted is HEAD to the working tree: staged and unstaged
	// changes, with untracked files as additions.
	ReviewUncommitted = "uncommitted"
	// ReviewStaged is HEAD to the index: what a commit would record.
	ReviewStaged = "staged"
	// ReviewBranch is the merge base of a base revision and HEAD to HEAD:
	// the commits on the current branch, as a pull request shows them.
	ReviewBranch = "branch"
)

// MaxReviewBytes bounds the diff text sent to the model. A longer diff is
// cut after its last complete hunk and the files left out are named.
const MaxReviewBytes = 200 << 10

// maxReviewBase bounds the base revision the user types.
const maxReviewBase = 200

// maxReviewOmitted bounds the omitted paths named to the model and the page;
// the rest are only counted.
const maxReviewOmitted = 100

// maxReviewUntracked bounds the untracked files read for an uncommitted review.
const maxReviewUntracked = 500

// ReviewRange is an inclusive range of 1-based line numbers.
type ReviewRange struct {
	Start int `json:"start"`
	End   int `json:"end"`
}

// ReviewFile is one file shown in a review diff.
type ReviewFile struct {
	// Path is repository-root-relative with forward slashes, as git prints it
	// after b/ (or a/ for a deleted file).
	Path string `json:"path"`
	// Deleted reports a file removed by the change; its ranges are lines of
	// the old version.
	Deleted bool `json:"deleted,omitempty"`
	// Ranges are the lines of the shown hunks, context included, that a
	// finding may name. A binary file or a mode change has none.
	Ranges []ReviewRange `json:"ranges"`
	// Partial reports a file whose later hunks were cut by the size limit.
	Partial bool `json:"partial,omitempty"`
}

// ReviewDiff is a change prepared for review mode.
type ReviewDiff struct {
	Target string `json:"target"`
	// Base is the base revision as the user typed it (branch reviews only).
	Base string `json:"base,omitempty"`
	// BaseCommit is the commit the diff starts from: the merge base for a
	// branch review, HEAD otherwise; empty before the first commit.
	BaseCommit string `json:"baseCommit,omitempty"`
	// Head is the commit HEAD named when the diff was read; empty before the
	// first commit.
	Head string `json:"head,omitempty"`
	// Branch is the current branch, or "HEAD" when detached.
	Branch string `json:"branch,omitempty"`
	// Diff is the patch text for the model, at most MaxReviewBytes.
	Diff  string       `json:"diff"`
	Files []ReviewFile `json:"files"`
	// Omitted names files left out by the size limit, at most
	// maxReviewOmitted; OmittedCount counts all of them.
	Omitted      []string `json:"omitted"`
	OmittedCount int      `json:"omittedCount"`
	// Skipped names untracked files that are not shown whatever the size
	// limit: binary, not a regular file or symbolic link, larger than Diff
	// reads, or unreadable. At most maxReviewOmitted; SkippedCount counts
	// all of them.
	Skipped      []string `json:"skipped"`
	SkippedCount int      `json:"skippedCount"`
	// Truncated reports that the size limit cut the diff: files were omitted
	// or cut short. Skipped files do not set it.
	Truncated bool `json:"truncated"`
}

// ErrNoReviewChanges is returned when the target has nothing to review.
var ErrNoReviewChanges = errors.New("there are no changes to review")

var objectID = regexp.MustCompile(`^(?:[0-9a-f]{40}|[0-9a-f]{64})$`)

// reviewDiffArgs are the fixed options of every review diff. Like
// sideDiffArgs they override diff.noprefix, diff.mnemonicPrefix, color.diff,
// diff.context, diff.interHunkContext, diff.renames, and diff.submodule, so
// the paths and hunks parse the same way in every repository; run adds
// --no-textconv and --no-ext-diff.
var reviewDiffArgs = []string{"--no-color", "--src-prefix=a/", "--dst-prefix=b/",
	"--unified=3", "--inter-hunk-context=0", "--no-renames", "--submodule=short"}

// Review reads the changes of target in the repository that holds
// workspace, for a session's review mode. base names the branch or commit a
// branch review starts from; it must be empty for the other targets. git
// runs only when g allows the workspace (ADR-021). Review is a package
// function so that the page cannot call it: a review starts through the
// session (agent.Manager.StartReview), which owns the workspace.
func Review(ctx context.Context, g Gate, workspace, target, base string) (ReviewDiff, error) {
	switch target {
	case ReviewUncommitted, ReviewStaged:
		if base != "" {
			return ReviewDiff{}, errors.New("only a branch review takes a base")
		}
	case ReviewBranch:
		if err := checkReviewBase(base); err != nil {
			return ReviewDiff{}, err
		}
	default:
		return ReviewDiff{}, fmt.Errorf("unknown review target %q", target)
	}
	s := New(g)
	dir, _, err := s.open(workspace)
	if err != nil {
		return ReviewDiff{}, err
	}
	root, err := repoRoot(ctx, dir)
	if err != nil {
		return ReviewDiff{}, errNotRepo
	}
	out := ReviewDiff{Target: target, Files: []ReviewFile{}, Omitted: []string{}, Skipped: []string{}}
	if branch, err := run(ctx, root, "rev-parse", "--abbrev-ref", "HEAD"); err == nil {
		out.Branch = strings.TrimSpace(branch)
	}
	head, err := resolveCommit(ctx, root, "HEAD")
	if err != nil && target != ReviewStaged {
		return ReviewDiff{}, errors.New("the repository has no commits yet; review the staged changes instead")
	}
	out.Head = head
	var revs []string
	switch target {
	case ReviewUncommitted:
		out.BaseCommit = head
		revs = []string{head}
	case ReviewStaged:
		out.BaseCommit = head
		revs = []string{"--cached"}
		if head != "" {
			revs = append(revs, head)
		}
	case ReviewBranch:
		out.Base = base
		baseCommit, err := resolveCommit(ctx, root, base)
		if err != nil {
			return ReviewDiff{}, fmt.Errorf("%q does not name a commit in this repository", base)
		}
		mergeBase, err := run(ctx, root, "merge-base", baseCommit, head)
		mergeBase = strings.TrimSpace(mergeBase)
		if err != nil || !objectID.MatchString(mergeBase) {
			return ReviewDiff{}, fmt.Errorf("%q has no common history with HEAD", base)
		}
		out.BaseCommit = mergeBase
		revs = []string{mergeBase, head}
	}

	nameArgs := append([]string{"diff", "--name-only", "-z", "--no-renames", "--submodule=short"}, revs...)
	names, err := run(ctx, root, append(nameArgs, "--")...)
	if err != nil {
		return ReviewDiff{}, err
	}
	changed := splitZ(names)
	var untracked []string
	if target == ReviewUncommitted {
		list, err := run(ctx, root, "ls-files", "--others", "--exclude-standard", "-z")
		if err != nil {
			return ReviewDiff{}, err
		}
		untracked = splitZ(list)
	}
	if len(changed) == 0 && len(untracked) == 0 {
		return ReviewDiff{}, ErrNoReviewChanges
	}

	text := ""
	capped := false
	if len(changed) > 0 {
		args := append(append(append([]string{"diff"}, reviewDiffArgs...), revs...), "--")
		text, capped, err = runCapped(ctx, root, MaxReviewBytes, args...)
		if err != nil {
			return ReviewDiff{}, err
		}
	}
	known := map[string]bool{}
	for _, p := range changed {
		known[p] = true
	}
	diff, files, cut := parseReviewDiff(text, capped, known)
	shown := map[string]bool{}
	for _, f := range files {
		shown[f.Path] = true
	}
	var b strings.Builder
	b.WriteString(diff)
	var omitted, skipped []string
	for _, p := range changed {
		if !shown[p] {
			omitted = append(omitted, p)
		}
	}
	if len(untracked) > 0 {
		realRoot, err := filepath.EvalSymlinks(root)
		if err != nil {
			return ReviewDiff{}, err
		}
		// Once a file does not fit, the rest are listed without being read.
		full := cut
		for i, p := range untracked {
			if full || i >= maxReviewUntracked {
				omitted = append(omitted, p)
				continue
			}
			section, lines, status := untrackedSection(realRoot, p, MaxReviewBytes-b.Len())
			switch status {
			case untrackedSkipped:
				skipped = append(skipped, p)
				continue
			case untrackedTooLarge:
				omitted = append(omitted, p)
				full = true
				continue
			}
			b.WriteString(section)
			f := ReviewFile{Path: p, Ranges: []ReviewRange{}}
			if lines > 0 {
				f.Ranges = append(f.Ranges, ReviewRange{Start: 1, End: lines})
			}
			files = append(files, f)
		}
	}
	out.Diff = b.String()
	out.Files = files
	out.OmittedCount = len(omitted)
	out.Omitted = append(out.Omitted, listedPaths(omitted)...)
	out.SkippedCount = len(skipped)
	out.Skipped = append(out.Skipped, listedPaths(skipped)...)
	out.Truncated = cut || out.OmittedCount > 0
	if len(out.Files) == 0 {
		return ReviewDiff{}, errors.New("the changes are too large or unreadable to review")
	}
	return out, nil
}

// checkReviewBase refuses a base revision that git could read as an option
// or that holds characters no ref name has. What remains is resolved with
// rev-parse --verify after --end-of-options and used only as the object id
// git returns.
func checkReviewBase(base string) error {
	if strings.TrimSpace(base) == "" {
		return errors.New("enter a branch or commit to compare with")
	}
	if len(base) > maxReviewBase || !utf8.ValidString(base) {
		return errors.New("the base is not a valid branch or commit name")
	}
	if strings.HasPrefix(base, "-") {
		return errors.New("the base must not start with -")
	}
	for _, r := range base {
		if unicode.IsSpace(r) || unicode.IsControl(r) {
			return errors.New("the base is not a valid branch or commit name")
		}
	}
	return nil
}

// resolveCommit returns the full object id of the commit rev names.
func resolveCommit(ctx context.Context, root, rev string) (string, error) {
	out, err := run(ctx, root, "rev-parse", "--verify", "--quiet", "--end-of-options", rev+"^{commit}")
	if err != nil {
		return "", err
	}
	id := strings.TrimSpace(out)
	if !objectID.MatchString(id) {
		return "", errors.New("not a commit")
	}
	return id, nil
}

func splitZ(out string) []string {
	var list []string
	for _, p := range strings.Split(out, "\x00") {
		if p != "" {
			list = append(list, p)
		}
	}
	return list
}

// parseReviewDiff splits git's multi-file diff into files and returns the
// text to show, its files with their line ranges, and whether anything was
// cut. When capped, git's output was cut at MaxReviewBytes: the incomplete
// last line and hunk are dropped and the file is marked partial. A file
// section whose path is not in known, or that does not parse, is shown
// without ranges, so no finding can name it.
func parseReviewDiff(out string, capped bool, known map[string]bool) (string, []ReviewFile, bool) {
	files := []ReviewFile{}
	if out == "" {
		return "", files, capped
	}
	if capped {
		if i := strings.LastIndexByte(out, '\n'); i >= 0 {
			out = out[:i+1]
		} else {
			out = ""
		}
	}
	lines := strings.Split(strings.TrimSuffix(out, "\n"), "\n")
	var starts []int
	for i, line := range lines {
		if strings.HasPrefix(line, "diff --git ") {
			starts = append(starts, i)
		}
	}
	if len(starts) == 0 {
		return "", files, true
	}
	var b strings.Builder
	cut := false
	for n, start := range starts {
		end := len(lines)
		if n+1 < len(starts) {
			end = starts[n+1]
		}
		last := n == len(starts)-1
		section := lines[start:end]
		f, keep, partial, ok := parseReviewSection(section, capped && last)
		if !ok {
			cut = true
			break
		}
		for _, line := range section[:keep] {
			b.WriteString(line)
			b.WriteByte('\n')
		}
		if partial {
			cut = true
			f.Partial = true
		}
		if !known[f.Path] {
			f.Ranges = []ReviewRange{}
		}
		if f.Path != "" {
			files = append(files, f)
		}
	}
	return b.String(), files, cut || capped
}

// parseReviewSection reads one file's section. It returns the file, how many
// of its lines to show, whether later hunks were dropped, and false when an
// incomplete section must be dropped entirely. lastCapped is set for the last
// section of capped output, which may end inside a hunk.
func parseReviewSection(section []string, lastCapped bool) (ReviewFile, int, bool, bool) {
	f := ReviewFile{Ranges: []ReviewRange{}}
	i := 0
	var oldPath, newPath string
	for ; i < len(section) && !strings.HasPrefix(section[i], "@@"); i++ {
		line := section[i]
		switch {
		case strings.HasPrefix(line, "--- "):
			oldPath = diffPath(line[4:], "a/")
		case strings.HasPrefix(line, "+++ "):
			newPath = diffPath(line[4:], "b/")
		case strings.HasPrefix(line, "deleted file mode "):
			f.Deleted = true
		}
	}
	header := i
	switch {
	case f.Deleted && oldPath != "":
		f.Path = oldPath
	case newPath != "":
		f.Path = newPath
	default:
		// A binary file or a mode change has no ---/+++ lines.
		f.Path = diffGitPath(section[0])
	}
	if header == len(section) {
		// No hunks: a binary file, a mode change, or an empty file. In capped
		// output the header itself may be incomplete.
		if lastCapped {
			return f, 0, false, false
		}
		return f, len(section), false, true
	}
	if f.Path == "" {
		return f, len(section), false, true
	}
	keep := header
	for i < len(section) {
		h, next, ok := parseHunk(section, i)
		if !ok {
			if lastCapped {
				if keep == header {
					return f, 0, false, false
				}
				return f, keep, true, true
			}
			f.Ranges = []ReviewRange{}
			return f, len(section), false, true
		}
		f.Ranges = append(f.Ranges, hunkRange(h, f.Deleted))
		keep = next
		i = next
	}
	// Capped output may have ended right after a hunk; later hunks of the
	// same file may be missing.
	return f, keep, lastCapped, true
}

// hunkRange is the lines of a hunk a finding may name: new-side lines, or
// old-side lines for a deleted file. A hunk that only removes lines names
// the line before the removal (or line 1).
func hunkRange(h rawHunk, deleted bool) ReviewRange {
	start, count := h.newStart, h.newCount
	if deleted {
		start, count = h.oldStart, h.oldCount
	}
	if start < 1 {
		start = 1
	}
	if count < 1 {
		return ReviewRange{Start: start, End: start}
	}
	return ReviewRange{Start: start, End: start + count - 1}
}

// diffPath returns the path of a ---/+++ line without its prefix, or "" for
// /dev/null. git quotes a path with special characters C-style.
func diffPath(raw, prefix string) string {
	raw = strings.TrimSuffix(raw, "\t")
	if strings.HasPrefix(raw, `"`) {
		unq, err := strconv.Unquote(raw)
		if err != nil {
			return ""
		}
		raw = unq
	}
	if raw == "/dev/null" || !strings.HasPrefix(raw, prefix) {
		return ""
	}
	return raw[len(prefix):]
}

// diffGitPath returns the path of a "diff --git a/<p> b/<p>" line. Without
// renames both paths are the same, which is how the line is split; a line
// that does not have that form returns "".
func diffGitPath(line string) string {
	rest := strings.TrimPrefix(line, "diff --git ")
	if strings.HasPrefix(rest, `"`) {
		// Both paths are quoted: "a/<p>" "b/<p>".
		half := (len(rest) - 1) / 2
		if len(rest)%2 == 0 || rest[half] != ' ' {
			return ""
		}
		a, b := diffPath(rest[:half], "a/"), diffPath(rest[half+1:], "b/")
		if a == "" || a != b {
			return ""
		}
		return a
	}
	if (len(rest)-1)%2 != 0 {
		return ""
	}
	half := (len(rest) - 1) / 2
	if rest[half] != ' ' {
		return ""
	}
	a, b := diffPath(rest[:half], "a/"), diffPath(rest[half+1:], "b/")
	if a == "" || a != b {
		return ""
	}
	return a
}

// untrackedSection results.
const (
	untrackedShown = iota
	untrackedSkipped
	untrackedTooLarge
)

// listedPaths returns at most maxReviewOmitted of paths in the form the
// bridge accepts (no trailing slash, no control characters, valid UTF-8);
// others are only counted.
func listedPaths(paths []string) []string {
	out := []string{}
	for _, p := range paths {
		if len(out) == maxReviewOmitted {
			break
		}
		p = strings.TrimSuffix(p, "/")
		if p == "" || !printablePath(p) {
			continue
		}
		out = append(out, p)
	}
	return out
}

// printablePath reports a valid UTF-8 path without control characters.
func printablePath(p string) bool {
	if !utf8.ValidString(p) {
		return false
	}
	for _, r := range p {
		if unicode.IsControl(r) {
			return false
		}
	}
	return true
}

// untrackedSection renders an untracked file as an addition, as git would
// show it after `git add`, if it fits in room bytes. A symbolic link is
// shown as its target text (mode 120000) and never followed, so a link to an
// ignored or Git-internal file cannot put that file's content in the review.
// A file under a linked directory, a binary file, anything that is not a
// regular file or link, and a file over maxReadBytes are skipped. A file
// that does not fit is reported without being read.
func untrackedSection(realRoot, path string, room int) (string, int, int) {
	if strings.HasSuffix(path, "/") || !printablePath(path) {
		return "", 0, untrackedSkipped
	}
	full := filepath.Join(realRoot, filepath.FromSlash(path))
	if parent, err := filepath.EvalSymlinks(filepath.Dir(full)); err != nil || parent != filepath.Dir(full) {
		return "", 0, untrackedSkipped
	}
	info, err := os.Lstat(full)
	if err != nil {
		return "", 0, untrackedSkipped
	}
	header := fmt.Sprintf("diff --git a/%s b/%s\n", path, path)
	var data []byte
	switch {
	case info.Mode()&os.ModeSymlink != 0:
		target, err := os.Readlink(full)
		if err != nil || target == "" || !printablePath(target) {
			return "", 0, untrackedSkipped
		}
		header += "new file mode 120000 (untracked symbolic link)\n"
		data = []byte(target)
	case info.Mode().IsRegular():
		if info.Size() > maxReadBytes {
			return "", 0, untrackedSkipped
		}
		if int64(len(header))+info.Size() > int64(room) {
			return "", 0, untrackedTooLarge
		}
		data, err = readSmallRegular(realRoot, path, maxReadBytes)
		if err != nil || bytes.IndexByte(data, 0) >= 0 {
			return "", 0, untrackedSkipped
		}
		header += "new file (untracked)\n"
	default:
		return "", 0, untrackedSkipped
	}
	var b strings.Builder
	b.WriteString(header)
	fmt.Fprintf(&b, "--- /dev/null\n+++ b/%s\n", path)
	lines := 0
	if len(data) > 0 {
		text := strings.TrimSuffix(string(data), "\n")
		split := strings.Split(text, "\n")
		lines = len(split)
		fmt.Fprintf(&b, "@@ -0,0 +1,%d @@\n", lines)
		for _, line := range split {
			b.WriteByte('+')
			b.WriteString(line)
			b.WriteByte('\n')
		}
		if !strings.HasSuffix(string(data), "\n") {
			b.WriteString("\\ No newline at end of file\n")
		}
	}
	if b.Len() > room {
		return "", 0, untrackedTooLarge
	}
	return b.String(), lines, untrackedShown
}
