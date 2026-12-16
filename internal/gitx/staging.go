package gitx

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
)

// Staging and commit (ADR-042). The page names hunks by id: a hash of the
// file's current diff header, which holds both full blob ids, and of the hunk
// text. Every write reads the diff again, finds each id in it, and builds the
// patch from git's own output, so the page never supplies patch text and a
// file that changed since it was shown is refused as stale.

// Reasons a side of a file is staged, unstaged, or discarded only as a
// whole file. The page maps each to its own text.
const (
	WholeUntracked = "untracked" // not in the index yet
	WholeConflict  = "conflict"  // unmerged index entries
	WholeBinary    = "binary"    // no text hunks
	WholeNew       = "new"       // created on this side (also an intent-to-add file)
	WholeDeleted   = "deleted"   // deleted on this side
	WholeRenamed   = "renamed"   // renamed or copied in the index
	WholeSubmodule = "submodule" // a gitlink
	WholeSymlink   = "symlink"   // a symbolic link
	WholeLarge     = "large"     // diff larger than maxReadBytes
	WholeOther     = "other"     // a diff brandy does not parse
)

// Hunk is one hunk of a file's diff.
type Hunk struct {
	// ID names the hunk in StageHunks, UnstageHunks, and DiscardHunks.
	ID string `json:"id"`
	// Header is the "@@ -a,b +c,d @@ context" line.
	Header string `json:"header"`
	// Lines are the hunk's lines after the header, each with its leading
	// " ", "+", "-", or "\".
	Lines     []string `json:"lines"`
	Additions int      `json:"additions"`
	Deletions int      `json:"deletions"`
}

// HunkSide is one side of a file: the unstaged changes (index to working
// tree) or the staged ones (HEAD to index).
type HunkSide struct {
	Hunks []Hunk `json:"hunks"`
	// Whole names why this side can be changed only as a whole file; empty
	// when its hunks can be chosen.
	Whole string `json:"whole,omitempty"`
	// Patch is the side's diff for display when Whole is set and the diff is
	// text that is not too large.
	Patch string `json:"patch,omitempty"`
	// ModeChange reports a file mode change, which hunk staging leaves out.
	ModeChange bool `json:"modeChange,omitempty"`
}

// FileHunks is a file's unstaged and staged hunks.
type FileHunks struct {
	Path     string   `json:"path"`
	Unstaged HunkSide `json:"unstaged"`
	Staged   HunkSide `json:"staged"`
}

// CommitResult names the commit Commit created.
type CommitResult struct {
	Hash    string `json:"hash"`
	Subject string `json:"subject"`
}

// ErrStale is returned when a hunk id is not in the file's current diff.
var ErrStale = errors.New("the file changed since its changes were shown; review them again")

// maxHunkIDs bounds the ids one call accepts.
const maxHunkIDs = 10000

// maxCommitMessage bounds a commit message in bytes.
const maxCommitMessage = 64 << 10

var hunkIDPattern = regexp.MustCompile(`^[0-9a-f]{64}$`)

var hunkHeaderPattern = regexp.MustCompile(`^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@`)

// sideDiffArgs returns the diff of one side of path. The fixed prefixes,
// format, and context override diff.noprefix, diff.mnemonicPrefix,
// color.diff, diff.context, diff.interHunkContext, diff.renames, and
// diff.submodule, so the output is a patch git apply takes.
func sideDiffArgs(staged bool, path string) []string {
	args := []string{"diff"}
	if staged {
		args = append(args, "--cached")
	}
	return append(args, "--no-color", "--full-index", "--src-prefix=a/", "--dst-prefix=b/",
		"--unified=3", "--inter-hunk-context=0", "--no-renames", "--submodule=short", "--", path)
}

// applyArgs are the options of every git apply. Whitespace handling is fixed
// so apply.whitespace and apply.ignoreWhitespace cannot change or refuse
// the lines brandy took from git's own diff.
var applyArgs = []string{"apply", "--whitespace=nowarn", "--no-ignore-whitespace"}

type rawHunk struct {
	header                                 string
	oldStart, oldCount, newStart, newCount int
	lines                                  []string
	adds, dels                             int
}

// fileDiff is one file's diff as git printed it.
type fileDiff struct {
	header []string
	hunks  []rawHunk
	whole  string
	mode   bool
}

// parseFileDiff parses the diff of one path. Anything it does not recognise
// makes the file whole rather than guessing at its structure.
func parseFileDiff(out string) fileDiff {
	if out == "" {
		return fileDiff{}
	}
	lines := strings.Split(strings.TrimSuffix(out, "\n"), "\n")
	if !strings.HasPrefix(lines[0], "diff --git ") {
		return fileDiff{whole: WholeOther}
	}
	var fd fileDiff
	i := 0
	for ; i < len(lines) && !strings.HasPrefix(lines[i], "@@"); i++ {
		line := lines[i]
		fd.header = append(fd.header, line)
		switch {
		case i == 0:
		case strings.HasPrefix(line, "old mode "), strings.HasPrefix(line, "new mode "):
			fd.mode = true
			if strings.HasSuffix(line, " 160000") {
				fd.whole = firstWhole(fd.whole, WholeSubmodule)
			} else if strings.HasSuffix(line, " 120000") {
				fd.whole = firstWhole(fd.whole, WholeSymlink)
			}
		case strings.HasPrefix(line, "new file mode "):
			fd.whole = firstWhole(fd.whole, WholeNew)
		case strings.HasPrefix(line, "deleted file mode "):
			fd.whole = firstWhole(fd.whole, WholeDeleted)
		case strings.HasPrefix(line, "index "):
			if strings.HasSuffix(line, " 160000") {
				fd.whole = firstWhole(fd.whole, WholeSubmodule)
			} else if strings.HasSuffix(line, " 120000") {
				fd.whole = firstWhole(fd.whole, WholeSymlink)
			}
		case strings.HasPrefix(line, "--- "), strings.HasPrefix(line, "+++ "):
		case strings.HasPrefix(line, "Binary files "), line == "GIT binary patch":
			fd.whole = firstWhole(fd.whole, WholeBinary)
		case strings.HasPrefix(line, "similarity index "), strings.HasPrefix(line, "dissimilarity index "),
			strings.HasPrefix(line, "rename from "), strings.HasPrefix(line, "rename to "),
			strings.HasPrefix(line, "copy from "), strings.HasPrefix(line, "copy to "):
			fd.whole = firstWhole(fd.whole, WholeRenamed)
		default:
			fd.whole = firstWhole(fd.whole, WholeOther)
		}
	}
	if fd.whole != "" {
		return fd
	}
	for i < len(lines) {
		h, next, ok := parseHunk(lines, i)
		if !ok {
			return fileDiff{header: fd.header, whole: WholeOther}
		}
		fd.hunks = append(fd.hunks, h)
		i = next
	}
	if len(fd.hunks) == 0 {
		// A header with no hunks is a mode-only change or an empty file.
		fd.whole = WholeOther
	}
	return fd
}

func firstWhole(cur, next string) string {
	if cur != "" {
		return cur
	}
	return next
}

// parseHunk reads the hunk whose header is lines[i]. Its line counts must
// match the header exactly.
func parseHunk(lines []string, i int) (rawHunk, int, bool) {
	m := hunkHeaderPattern.FindStringSubmatch(lines[i])
	if m == nil {
		return rawHunk{}, 0, false
	}
	num := func(s string, def int) (int, bool) {
		if s == "" {
			return def, true
		}
		n, err := strconv.Atoi(s)
		return n, err == nil
	}
	h := rawHunk{header: lines[i]}
	var ok1, ok2, ok3, ok4 bool
	h.oldStart, ok1 = num(m[1], 0)
	h.oldCount, ok2 = num(m[2], 1)
	h.newStart, ok3 = num(m[3], 0)
	h.newCount, ok4 = num(m[4], 1)
	if !ok1 || !ok2 || !ok3 || !ok4 {
		return rawHunk{}, 0, false
	}
	old, nw := 0, 0
	i++
	for ; i < len(lines); i++ {
		line := lines[i]
		kind := byte(' ')
		if line != "" {
			// diff.suppressBlankEmpty prints an empty context line bare.
			kind = line[0]
		}
		switch kind {
		case ' ':
			old++
			nw++
		case '-':
			old++
			h.dels++
		case '+':
			nw++
			h.adds++
		case '\\':
			// "\ No newline at end of file" belongs to the line before it.
			if len(h.lines) == 0 {
				return rawHunk{}, 0, false
			}
		default:
			if strings.HasPrefix(line, "@@") && old == h.oldCount && nw == h.newCount {
				return h, i, true
			}
			return rawHunk{}, 0, false
		}
		if old > h.oldCount || nw > h.newCount {
			return rawHunk{}, 0, false
		}
		h.lines = append(h.lines, line)
	}
	if old != h.oldCount || nw != h.newCount {
		return rawHunk{}, 0, false
	}
	return h, i, true
}

// hunkID hashes the side, the file's diff header (with both full blob ids),
// and the hunk, so any change to the file makes every old id stale.
func hunkID(staged bool, header []string, h rawHunk) string {
	sum := sha256.New()
	if staged {
		sum.Write([]byte("staged\x00"))
	} else {
		sum.Write([]byte("unstaged\x00"))
	}
	for _, line := range header {
		sum.Write([]byte(line))
		sum.Write([]byte{'\n'})
	}
	sum.Write([]byte{0})
	sum.Write([]byte(h.header))
	for _, line := range h.lines {
		sum.Write([]byte{'\n'})
		sum.Write([]byte(line))
	}
	return hex.EncodeToString(sum.Sum(nil))
}

// buildPatch returns the patch of the chosen hunks, in file order. Mode lines
// are left out, so hunk staging never changes a file's mode. A forward patch
// applies to the old side: the old line numbers stay and the new ones move by
// the hunks left out. A patch applied in reverse applies to the new side, so
// the new numbers stay and the old ones move.
func buildPatch(fd fileDiff, chosen map[int]bool, reverse bool) []byte {
	var b strings.Builder
	for _, line := range fd.header {
		if strings.HasPrefix(line, "old mode ") || strings.HasPrefix(line, "new mode ") {
			continue
		}
		b.WriteString(line)
		b.WriteByte('\n')
	}
	shift := 0
	for i, h := range fd.hunks {
		if !chosen[i] {
			shift += h.newCount - h.oldCount
			continue
		}
		oldStart, newStart := h.oldStart, h.newStart
		if reverse {
			oldStart += shift
		} else {
			newStart -= shift
		}
		rest := hunkHeaderPattern.ReplaceAllString(h.header, "")
		fmt.Fprintf(&b, "@@ -%d,%d +%d,%d @@%s\n", oldStart, h.oldCount, newStart, h.newCount, rest)
		for _, line := range h.lines {
			b.WriteString(line)
			b.WriteByte('\n')
		}
	}
	return []byte(b.String())
}

// target resolves workspace and returns the repository root and the status
// record of path, which must name exactly one changed entry.
func (s *Service) target(ctx context.Context, workspace, path string) (string, File, error) {
	// Status paths are relative with forward slashes on every system; a
	// leading slash or backslash or a volume name is refused even where
	// filepath does not call it absolute.
	if !safeRel(path) || strings.ContainsRune(path, 0) || strings.HasPrefix(path, "/") ||
		strings.HasPrefix(path, `\`) || filepath.VolumeName(path) != "" {
		return "", File{}, errors.New("invalid path")
	}
	dir, _, err := s.open(workspace)
	if err != nil {
		return "", File{}, err
	}
	root, err := repoRoot(ctx, dir)
	if err != nil {
		return "", File{}, errNotRepo
	}
	// The whole status, not one pathspec: a staged rename is reported only
	// when both of its paths are in view.
	out, err := run(ctx, root, "status", "--porcelain=v1", "-z")
	if err != nil {
		return "", File{}, err
	}
	var found []File
	for _, rec := range parseStatus(out) {
		if rec.Path == path {
			found = append(found, rec)
		}
	}
	if len(found) != 1 {
		return root, File{}, errNoChange
	}
	return root, found[0], nil
}

var errNoChange = errors.New("path does not name exactly one changed file")

// Hunks returns the unstaged and staged hunks of one changed path, as Status
// reports it. A path with no changes returns empty sides.
func (s *Service) Hunks(ctx context.Context, workspace, path string) (FileHunks, error) {
	res := FileHunks{Path: path, Unstaged: HunkSide{Hunks: []Hunk{}}, Staged: HunkSide{Hunks: []Hunk{}}}
	root, rec, err := s.target(ctx, workspace, path)
	if errors.Is(err, errNoChange) {
		return res, nil
	}
	if err != nil {
		return FileHunks{}, err
	}
	switch rec.Status {
	case "U":
		res.Unstaged.Whole, res.Staged.Whole = WholeConflict, WholeConflict
		return res, nil
	case "??":
		res.Unstaged.Whole = WholeUntracked
		if !strings.HasSuffix(path, "/") {
			res.Unstaged.Patch = untrackedPatch(root, path)
		}
		return res, nil
	}
	for _, staged := range []bool{false, true} {
		side := &res.Unstaged
		if staged {
			side = &res.Staged
		}
		if staged && rec.Status == "R" || staged && rec.Status == "C" {
			side.Whole = WholeRenamed
		}
		out, err := run(ctx, root, sideDiffArgs(staged, path)...)
		if err != nil {
			return FileHunks{}, err
		}
		if len(out) > maxReadBytes {
			side.Whole = WholeLarge
			continue
		}
		fd := parseFileDiff(out)
		side.ModeChange = fd.mode
		if side.Whole == "" {
			side.Whole = fd.whole
		}
		if side.Whole != "" {
			if side.Whole != WholeBinary {
				side.Patch = out
			}
			continue
		}
		for _, h := range fd.hunks {
			side.Hunks = append(side.Hunks, Hunk{
				ID:        hunkID(staged, fd.header, h),
				Header:    h.header,
				Lines:     h.lines,
				Additions: h.adds,
				Deletions: h.dels,
			})
		}
	}
	return res, nil
}

// StageHunks adds the chosen unstaged hunks of path to the index.
func (s *Service) StageHunks(ctx context.Context, workspace, path string, ids []string) error {
	return s.applyHunks(ctx, workspace, path, ids, false, "--cached")
}

// UnstageHunks removes the chosen staged hunks of path from the index. The
// working tree keeps them.
func (s *Service) UnstageHunks(ctx context.Context, workspace, path string, ids []string) error {
	return s.applyHunks(ctx, workspace, path, ids, true, "--cached", "--reverse")
}

// DiscardHunks reverses the chosen unstaged hunks of path in the working
// tree. The index is not touched, so staged changes stay. The page asks for
// confirmation first: brandy keeps no copy of what is discarded.
func (s *Service) DiscardHunks(ctx context.Context, workspace, path string, ids []string) error {
	return s.applyHunks(ctx, workspace, path, ids, false, "--reverse")
}

// applyHunks rebuilds the patch of ids from the current diff of one side and
// applies it with git apply and opts. git apply is atomic: all the hunks
// apply or none.
func (s *Service) applyHunks(ctx context.Context, workspace, path string, ids []string, staged bool, opts ...string) error {
	if len(ids) == 0 {
		return errors.New("no hunks chosen")
	}
	if len(ids) > maxHunkIDs {
		return errors.New("too many hunks")
	}
	for _, id := range ids {
		if !hunkIDPattern.MatchString(id) {
			return errors.New("invalid hunk id")
		}
	}
	root, rec, err := s.target(ctx, workspace, path)
	if errors.Is(err, errNoChange) {
		return ErrStale
	}
	if err != nil {
		return err
	}
	switch {
	case rec.Status == "U":
		return wholeError(WholeConflict)
	case rec.Status == "??":
		return wholeError(WholeUntracked)
	case staged && (rec.Status == "R" || rec.Status == "C"):
		return wholeError(WholeRenamed)
	}
	out, err := run(ctx, root, sideDiffArgs(staged, path)...)
	if err != nil {
		return err
	}
	if len(out) > maxReadBytes {
		return wholeError(WholeLarge)
	}
	fd := parseFileDiff(out)
	if fd.whole != "" {
		return wholeError(fd.whole)
	}
	index := map[string]int{}
	for i, h := range fd.hunks {
		index[hunkID(staged, fd.header, h)] = i
	}
	chosen := map[int]bool{}
	for _, id := range ids {
		i, ok := index[id]
		if !ok {
			return ErrStale
		}
		chosen[i] = true
	}
	reverse := len(opts) > 0 && opts[len(opts)-1] == "--reverse"
	args := append(append([]string{}, applyArgs...), opts...)
	_, err = runInput(ctx, root, buildPatch(fd, chosen, reverse), args...)
	return err
}

// wholeError explains a refused hunk operation.
func wholeError(reason string) error {
	switch reason {
	case WholeConflict:
		return errors.New("the file has merge conflicts; resolve them outside brandy first")
	case WholeUntracked:
		return errors.New("the file is untracked; stage the whole file")
	case WholeBinary:
		return errors.New("binary files are staged as a whole file")
	case WholeNew:
		return errors.New("new files are staged as a whole file")
	case WholeDeleted:
		return errors.New("deleted files are staged as a whole file")
	case WholeRenamed:
		return errors.New("renamed files are unstaged as a whole file")
	case WholeSubmodule:
		return errors.New("submodules are staged as a whole")
	case WholeSymlink:
		return errors.New("symbolic links are staged as a whole")
	case WholeLarge:
		return errors.New("the diff is too large to stage by hunk; stage the whole file")
	}
	return errors.New("brandy cannot stage this diff by hunk; stage the whole file")
}

// StageFile stages every change of one path as Status reports it: an edit,
// a deletion, a new file, or an untracked folder ("dir/").
func (s *Service) StageFile(ctx context.Context, workspace, path string) error {
	root, rec, err := s.target(ctx, workspace, path)
	if err != nil {
		return err
	}
	if rec.Status == "U" {
		return wholeError(WholeConflict)
	}
	if strings.HasSuffix(path, "/") && rec.Status != "??" {
		return errNoChange
	}
	_, err = run(ctx, root, "add", "--", path)
	return err
}

// UnstageFile resets the index entry of one path to HEAD, or removes it from
// the index on a branch with no commit yet. The working tree keeps the
// changes. A staged rename is unstaged with its old path.
func (s *Service) UnstageFile(ctx context.Context, workspace, path string) error {
	root, rec, err := s.target(ctx, workspace, path)
	if err != nil {
		return err
	}
	if rec.Status == "U" {
		return wholeError(WholeConflict)
	}
	if !rec.Staged {
		return errors.New("the file has no staged changes")
	}
	args := []string{"reset", "-q", "--", path}
	if rec.OldPath != "" {
		args = append(args, rec.OldPath)
	}
	_, err = run(ctx, root, args...)
	return err
}

// Commit records the index as it stands with message. Hooks do not run and
// the commit is not signed (ADR-042); a configuration that signs commits is
// refused rather than committed unsigned. The author is the user's Git
// identity.
func (s *Service) Commit(ctx context.Context, workspace, message string) (CommitResult, error) {
	message = strings.TrimSpace(message)
	if message == "" {
		return CommitResult{}, errors.New("a commit message is required")
	}
	if len(message) > maxCommitMessage || strings.ContainsRune(message, 0) {
		return CommitResult{}, errors.New("the commit message is too long or contains a NUL byte")
	}
	dir, _, err := s.open(workspace)
	if err != nil {
		return CommitResult{}, err
	}
	root, err := repoRoot(ctx, dir)
	if err != nil {
		return CommitResult{}, errNotRepo
	}
	if op, err := operationInProgress(ctx, root); err != nil {
		return CommitResult{}, err
	} else if op != "" {
		return CommitResult{}, fmt.Errorf("a %s is in progress; finish it outside brandy", op)
	}
	unmerged, err := run(ctx, root, "ls-files", "--unmerged", "-z")
	if err != nil {
		return CommitResult{}, err
	}
	if unmerged != "" {
		return CommitResult{}, wholeError(WholeConflict)
	}
	staged, err := run(ctx, root, "diff", "--cached", "--name-only", "-z", "--no-renames")
	if err != nil {
		return CommitResult{}, err
	}
	if staged == "" {
		return CommitResult{}, errors.New("nothing is staged")
	}
	sign, err := run(ctx, root, "config", "--type=bool", "--default=false", "--get", "commit.gpgSign")
	if err != nil {
		return CommitResult{}, err
	}
	if strings.TrimSpace(sign) == "true" {
		return CommitResult{}, errors.New("your Git configuration signs commits (commit.gpgSign), and brandy does not run the signing program; commit in a terminal")
	}
	if _, err := runInput(ctx, root, []byte(message+"\n"), "commit", "--quiet", "--cleanup=whitespace", "-F", "-"); err != nil {
		msg := err.Error()
		if strings.Contains(msg, "Please tell me who you are") || strings.Contains(msg, "empty ident name") ||
			strings.Contains(msg, "unable to auto-detect email address") {
			return CommitResult{}, errors.New("Git has no author identity; set user.name and user.email in your Git configuration")
		}
		return CommitResult{}, err
	}
	hash, err := run(ctx, root, "rev-parse", "--short", "HEAD")
	if err != nil {
		return CommitResult{}, err
	}
	subject, _, _ := strings.Cut(message, "\n")
	return CommitResult{Hash: strings.TrimSpace(hash), Subject: strings.TrimSpace(subject)}, nil
}

// operationInProgress names a merge, rebase, cherry-pick, or revert that git
// has stopped in. Committing then would conclude it, which is out of scope.
func operationInProgress(ctx context.Context, root string) (string, error) {
	names := []struct{ path, op string }{
		{"MERGE_HEAD", "merge"},
		{"rebase-merge", "rebase"},
		{"rebase-apply", "rebase"},
		{"CHERRY_PICK_HEAD", "cherry-pick"},
		{"REVERT_HEAD", "revert"},
	}
	args := []string{"rev-parse"}
	for _, n := range names {
		args = append(args, "--git-path", n.path)
	}
	out, err := run(ctx, root, args...)
	if err != nil {
		return "", err
	}
	paths := strings.Split(strings.TrimRight(out, "\r\n"), "\n")
	if len(paths) != len(names) {
		return "", errors.New("unexpected git rev-parse output")
	}
	for i, p := range paths {
		p = strings.TrimRight(p, "\r")
		if !filepath.IsAbs(p) {
			p = filepath.Join(root, filepath.FromSlash(p))
		}
		if _, err := os.Lstat(p); err == nil {
			return names[i].op, nil
		}
	}
	return "", nil
}
