// Package gitx reads the workspace's Git state for the changes panel, stages
// and commits changes (staging.go), and manages worktrees. The working-tree
// writes are Revert, which restores one confirmed file from HEAD, and
// DiscardHunks, which reverses confirmed hunks; neither runs checkout or
// reset. Commit records the index as it stands (ADR-042).
//
// Repository configuration can run commands, so git runs only for workspaces
// the Gate allows, and only through run (run.go), which turns off the
// configured programs it can.
//
// Every command runs at the repository top level with literal pathspecs, so
// the root-relative paths that Status reports address the same file in Diff
// and Revert, and a file name such as "a*" or "[id].tsx" matches only itself.
package gitx

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strconv"
	"strings"

	"brandy-agent/internal/workspace"
)

// File is one changed path.
type File struct {
	Path    string `json:"path"`
	OldPath string `json:"oldPath,omitempty"`
	Status  string `json:"status"` // M A D R C ?? U
	// Staged reports changes in the index; Unstaged reports changes in the
	// working tree that are not staged. A partly staged file has both.
	Staged    bool `json:"staged"`
	Unstaged  bool `json:"unstaged"`
	Additions int  `json:"additions"`
	Deletions int  `json:"deletions"`
	Binary    bool `json:"binary"`
}

// Status is the workspace's Git summary.
type Status struct {
	IsRepo   bool   `json:"isRepo"`
	Root     string `json:"root,omitempty"`
	Branch   string `json:"branch,omitempty"`
	Files    []File `json:"files"`
	Error    string `json:"error,omitempty"`
	Ahead    int    `json:"ahead"`
	Behind   int    `json:"behind"`
	Upstream string `json:"upstream,omitempty"`
	// NeedsTrust reports a repository that brandy has not run Git in because
	// the project is not trusted. Root is the repository found on disk.
	NeedsTrust bool `json:"needsTrust"`
}

// Gate decides where git may run.
type Gate struct {
	// Allowed reports whether git may run for a workspace. nil denies.
	Allowed func(workspace string) bool
	// Inherit gives a worktree created from a workspace that workspace's
	// trust. nil saves nothing.
	Inherit func(from, to string) error
}

// ErrUntrusted is returned for a repository in a project the user has not
// trusted.
var ErrUntrusted = errors.New("brandy runs Git only in trusted projects")

var errNotRepo = errors.New("not a git repository")

// Service reads Git state, stages and commits changes, and manages worktrees.
type Service struct{ gate Gate }

// New creates a Git service that runs git only where g allows.
func New(g Gate) *Service { return &Service{gate: g} }

// open resolves workspace and returns it only when it is inside a repository
// and the gate allows git there. Nothing is started before both checks pass.
func (s *Service) open(ws string) (string, workspace.GitRepo, error) {
	dir, err := workspaceDir(ws)
	if err != nil {
		return "", workspace.GitRepo{}, err
	}
	repo, ok := workspace.FindGitRepo(dir)
	if !ok {
		return "", workspace.GitRepo{}, errNotRepo
	}
	if s.gate.Allowed == nil || !s.gate.Allowed(dir) {
		return dir, repo, ErrUntrusted
	}
	return dir, repo, nil
}

// Status returns the working tree summary for workspace.
func (s *Service) Status(ctx context.Context, workspace string) (Status, error) {
	dir, repo, err := s.open(workspace)
	switch {
	case errors.Is(err, errNotRepo):
		return Status{IsRepo: false, Files: []File{}, Error: errNotRepo.Error()}, nil
	case errors.Is(err, ErrUntrusted):
		return Status{IsRepo: true, Root: repo.Root, NeedsTrust: true, Files: []File{}}, nil
	case err != nil:
		return Status{}, err
	}
	root, err := repoRoot(ctx, dir)
	if err != nil {
		return Status{IsRepo: false, Files: []File{}, Error: errNotRepo.Error()}, nil
	}
	out := Status{IsRepo: true, Root: root, Files: []File{}}
	if branch, err := run(ctx, root, "rev-parse", "--abbrev-ref", "HEAD"); err == nil {
		out.Branch = strings.TrimSpace(branch)
	}
	if upstream, err := run(ctx, root, "rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{upstream}"); err == nil {
		out.Upstream = strings.TrimSpace(upstream)
		if counts, err := run(ctx, root, "rev-list", "--left-right", "--count", "@{upstream}...HEAD"); err == nil {
			fields := strings.Fields(counts)
			if len(fields) == 2 {
				out.Behind, _ = strconv.Atoi(fields[0])
				out.Ahead, _ = strconv.Atoi(fields[1])
			}
		}
	}
	statusOut, err := run(ctx, root, "status", "--porcelain=v1", "-z")
	if err != nil {
		return out, nil
	}
	out.Files = parseStatus(statusOut)
	adds := numstat(ctx, root)
	for i := range out.Files {
		f := &out.Files[i]
		if stat, ok := adds[f.Path]; ok {
			f.Additions, f.Deletions, f.Binary = stat[0], stat[1], stat[2] != 0
		} else if f.Status == "??" {
			f.Additions = countLines(root, f.Path)
		}
	}
	return out, nil
}

// repoRoot returns the top level of the repository that contains dir.
func repoRoot(ctx context.Context, dir string) (string, error) {
	out, err := run(ctx, dir, "rev-parse", "--show-toplevel")
	if err != nil {
		return "", err
	}
	root := strings.TrimSpace(out)
	if root == "" {
		return "", errNotRepo
	}
	return root, nil
}

func workspaceDir(workspace string) (string, error) {
	if strings.TrimSpace(workspace) == "" {
		return "", errors.New("empty workspace")
	}
	abs, err := filepath.Abs(workspace)
	if err != nil {
		return "", err
	}
	info, err := os.Stat(abs)
	if err != nil || !info.IsDir() {
		return "", errors.New("workspace is not a directory")
	}
	return abs, nil
}

func parseStatus(out string) []File {
	records := strings.Split(out, "\x00")
	var files []File
	for i := 0; i < len(records); i++ {
		rec := records[i]
		if len(rec) < 4 {
			continue
		}
		x, y := rec[0], rec[1]
		path := rec[3:]
		if x == '!' {
			continue
		}
		file := File{Path: filepath.ToSlash(path), Staged: x != ' ' && x != '?', Unstaged: y != ' '}
		switch {
		case x == '?' && y == '?':
			file.Status = "??"
		case x == 'R' || y == 'R':
			file.Status = "R"
		case x == 'C' || y == 'C':
			file.Status = "C"
		case x == 'U' || y == 'U':
			file.Status = "U"
		case x == 'A' || y == 'A':
			file.Status = "A"
		case x == 'D' || y == 'D':
			file.Status = "D"
		default:
			file.Status = "M"
		}
		// A rename or copy, staged (x) or in the worktree (y, after
		// `git add -N`), is followed by a record holding the old path.
		if (x == 'R' || x == 'C' || y == 'R' || y == 'C') && i+1 < len(records) {
			file.OldPath = filepath.ToSlash(records[i+1])
			i++
		}
		files = append(files, file)
	}
	return files
}

func numstat(ctx context.Context, dir string) map[string][3]int {
	res := map[string][3]int{}
	out, err := run(ctx, dir, "diff", "HEAD", "--numstat", "-z")
	if err != nil {
		return res
	}
	records := strings.Split(out, "\x00")
	for i := 0; i < len(records); i++ {
		rec := records[i]
		if rec == "" {
			continue
		}
		parts := strings.SplitN(rec, "\t", 3)
		if len(parts) < 3 {
			continue
		}
		path := parts[2]
		if path == "" {
			// With -z a rename is: "add\tdel\t\0old\0new\0". The new path
			// is the one status reports, so stats must use it.
			if i+2 < len(records) {
				path = records[i+2]
				i += 2
			} else {
				continue
			}
		}
		add, del := 0, 0
		binary := 0
		if parts[0] == "-" || parts[1] == "-" {
			binary = 1
		} else {
			add, _ = strconv.Atoi(parts[0])
			del, _ = strconv.Atoi(parts[1])
		}
		res[filepath.ToSlash(path)] = [3]int{add, del, binary}
	}
	return res
}

// maxReadBytes bounds the untracked files that Status counts and Diff shows.
const maxReadBytes = 2 << 20

// errUnreadable reports a file that Status and Diff do not read: it resolves
// outside the repository, is not a regular file, or is larger than the limit.
var errUnreadable = errors.New("file is outside the repository, not a regular file, or too large to show")

// readSmallRegular reads root/rel when it resolves, after symlinks, to a
// regular file inside root of at most max bytes. Devices, FIFOs, and targets
// outside root are refused, so they cannot block or leak into Status or Diff.
func readSmallRegular(root, rel string, max int64) ([]byte, error) {
	realRoot, err := filepath.EvalSymlinks(root)
	if err != nil {
		return nil, err
	}
	resolved, err := filepath.EvalSymlinks(filepath.Join(realRoot, filepath.FromSlash(rel)))
	if err != nil {
		return nil, err
	}
	if !withinDir(realRoot, resolved) {
		return nil, errUnreadable
	}
	// Lstat: resolved has no symlinks left, so a symlink here was swapped in
	// after EvalSymlinks and is refused rather than followed.
	checked, err := os.Lstat(resolved)
	if err != nil {
		return nil, err
	}
	if !checked.Mode().IsRegular() || checked.Size() > max {
		return nil, errUnreadable
	}
	f, err := openVerified(resolved, checked)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	data, err := io.ReadAll(io.LimitReader(f, max+1))
	if err != nil {
		return nil, err
	}
	if int64(len(data)) > max {
		return nil, errUnreadable
	}
	return data, nil
}

// openVerified opens path without blocking or following a final symlink
// (where the platform supports it) and returns the file only when it is the
// regular file described by checked. A path replaced between the check and
// the open, by a FIFO, a device, or a link out of the repository, is refused.
func openVerified(path string, checked os.FileInfo) (*os.File, error) {
	f, err := openNoBlock(path)
	if err != nil {
		return nil, err
	}
	opened, err := f.Stat()
	if err != nil {
		f.Close()
		return nil, err
	}
	if !opened.Mode().IsRegular() || !os.SameFile(checked, opened) {
		f.Close()
		return nil, errUnreadable
	}
	return f, nil
}

// countLines counts the lines of an untracked text file. Files that
// readSmallRegular refuses and binary files count as zero.
func countLines(root, rel string) int {
	data, err := readSmallRegular(root, rel, maxReadBytes)
	if err != nil || bytes.IndexByte(data, 0) >= 0 {
		return 0
	}
	n := bytes.Count(data, []byte("\n"))
	if len(data) > 0 && data[len(data)-1] != '\n' {
		n++
	}
	return n
}

// Diff returns a unified diff for one repository-root-relative path, as
// Status reports it.
func (s *Service) Diff(ctx context.Context, workspace, path string) (string, error) {
	if !safeRel(path) {
		return "", errors.New("invalid path")
	}
	dir, _, err := s.open(workspace)
	if err != nil {
		return "", err
	}
	root, err := repoRoot(ctx, dir)
	if err != nil {
		return "", errNotRepo
	}
	out, err := run(ctx, root, "diff", "HEAD", "--unified=3", "--", path)
	if err == nil && strings.TrimSpace(out) != "" {
		return out, nil
	}
	// Untracked: show the whole file as an addition.
	data, readErr := readSmallRegular(root, path, maxReadBytes)
	if errors.Is(readErr, errUnreadable) {
		return "", readErr
	}
	if readErr != nil || bytes.IndexByte(data, 0) >= 0 {
		return out, nil
	}
	return addedPatch(data), nil
}

// addedPatch shows data as one hunk that adds every line.
func addedPatch(data []byte) string {
	lines := strings.Split(string(data), "\n")
	var b strings.Builder
	fmt.Fprintf(&b, "@@ -0,0 +1,%d @@\n", len(lines))
	for _, line := range lines {
		b.WriteByte('+')
		b.WriteString(line)
		b.WriteByte('\n')
	}
	return b.String()
}

// untrackedPatch shows an untracked text file as an addition, or returns ""
// for a file readSmallRegular refuses or a binary file.
func untrackedPatch(root, path string) string {
	data, err := readSmallRegular(root, path, maxReadBytes)
	if err != nil || bytes.IndexByte(data, 0) >= 0 {
		return ""
	}
	return addedPatch(data)
}

// Revert restores one tracked file to HEAD in both the index and worktree.
// path is repository-root-relative and must name exactly one changed file, as
// Status reports it; a directory or a path that matches other entries is
// rejected. Untracked, added, renamed, and copied entries have no HEAD version
// at that path and are rejected too, so their content is never deleted.
func (s *Service) Revert(ctx context.Context, workspace, path string) error {
	if !safeRel(path) || strings.HasSuffix(path, "/") {
		return errors.New("invalid path")
	}
	dir, _, err := s.open(workspace)
	if err != nil {
		return err
	}
	root, err := repoRoot(ctx, dir)
	if err != nil {
		return errNotRepo
	}
	statusOut, err := run(ctx, root, "status", "--porcelain=v1", "-z", "--", path)
	if err != nil {
		return err
	}
	records := parseStatus(statusOut)
	if len(records) != 1 || records[0].Path != path {
		return errors.New("path does not name exactly one changed file")
	}
	if info, err := os.Lstat(filepath.Join(root, filepath.FromSlash(path))); err == nil && info.IsDir() {
		return errors.New("path does not name exactly one changed file")
	}
	switch records[0].Status {
	case "??":
		return errors.New("untracked file has no HEAD version to restore")
	case "A":
		return errors.New("added file has no HEAD version to restore")
	case "R", "C":
		return errors.New("renamed or copied file has no HEAD version to restore")
	}
	_, err = run(ctx, root, "restore", "--source=HEAD", "--staged", "--worktree", "--", path)
	return err
}

func safeRel(path string) bool {
	if path == "" || filepath.IsAbs(path) {
		return false
	}
	clean := filepath.Clean(path)
	return clean != ".." && !strings.HasPrefix(clean, ".."+string(filepath.Separator))
}

// withinDir reports whether target is root or below it. Both must be resolved.
func withinDir(root, target string) bool {
	rel, err := filepath.Rel(root, target)
	if err != nil {
		return false
	}
	return rel == "." || (rel != ".." && !strings.HasPrefix(rel, ".."+string(filepath.Separator)))
}
