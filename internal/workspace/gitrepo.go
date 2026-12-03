package workspace

import (
	"bytes"
	"errors"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
)

// GitRepo is a repository found from the filesystem, the way git would find
// it from a working directory.
type GitRepo struct {
	// Root is the level where the repository was found: the folder holding
	// .git, or the bare repository itself.
	Root string
	// GitDir is the repository's own Git directory. For a linked worktree or
	// a submodule it is the target of the .git file.
	GitDir string
	// CommonDir is the Git directory shared by linked worktrees, which holds
	// the configuration, hooks, and objects. It equals GitDir otherwise.
	CommonDir string
	// Bare reports a level that is itself a Git directory.
	Bare bool
}

// FindGitRepo walks up from dir looking for the repository git would use
// there. It reads the filesystem only and never starts git, so it can name a
// repository before the user trusts it. Environment variables that redirect
// git's discovery (GIT_DIR, GIT_CEILING_DIRECTORIES, …) are ignored; brandy
// removes them when it runs git.
//
// At each level, as git does:
//   - a .git directory that passes the validity test is the repository; one
//     that fails it, or a .git that is neither a file nor a directory, is
//     skipped;
//   - a .git file must read "gitdir: <path>" and name a valid Git directory;
//     otherwise git stops with an error, so the search ends with found=false;
//   - a level that is itself a valid Git directory is a bare repository.
func FindGitRepo(dir string) (GitRepo, bool) {
	if dir == "" {
		return GitRepo{}, false
	}
	current := filepath.Clean(dir)
	for {
		dotGit := filepath.Join(current, ".git")
		if info, err := os.Stat(dotGit); err == nil {
			if info.Mode().IsRegular() {
				gitDir, ok := readGitFile(dotGit, current)
				if !ok || !isGitDir(gitDir) {
					return GitRepo{}, false
				}
				return GitRepo{Root: current, GitDir: gitDir, CommonDir: sharedDir(gitDir)}, true
			}
			// A .git that is neither a regular file nor a valid Git directory
			// is skipped, as git skips it.
			if info.IsDir() && isGitDir(dotGit) {
				return GitRepo{Root: current, GitDir: dotGit, CommonDir: sharedDir(dotGit)}, true
			}
		}
		if isGitDir(current) {
			return GitRepo{Root: current, GitDir: current, CommonDir: sharedDir(current), Bare: true}, true
		}
		parent := filepath.Dir(current)
		if parent == current {
			return GitRepo{}, false
		}
		current = parent
	}
}

// maxGitFile is git's limit for a .git file; a larger one is an error.
const maxGitFile = 1 << 20

// readGitFile parses a .git file as git's read_gitfile does. The whole
// content, with trailing line endings (only \r and \n) removed, must be
// "gitdir: <path>"; other trailing whitespace is part of the path. A relative
// path is resolved against the folder that holds the file.
func readGitFile(path, base string) (string, bool) {
	data, err := readWhole(path, maxGitFile)
	if err != nil {
		return "", false
	}
	rest, ok := strings.CutPrefix(strings.TrimRight(string(data), "\r\n"), "gitdir: ")
	if !ok || rest == "" {
		return "", false
	}
	if !filepath.IsAbs(rest) {
		rest = filepath.Join(base, rest)
	}
	return filepath.Clean(rest), true
}

// commonDir returns the shared Git directory named by gitDir/commondir,
// resolved against gitDir, or gitDir when there is no such file. As in git,
// only trailing \r and \n are removed, and a commondir file that exists but
// cannot be read or is empty makes the directory invalid (ok is false).
func commonDir(gitDir string) (string, bool) {
	path := filepath.Join(gitDir, "commondir")
	if _, err := os.Lstat(path); errors.Is(err, fs.ErrNotExist) {
		return gitDir, true
	}
	data, err := readWhole(path, maxGitFile)
	if err != nil {
		return "", false
	}
	p := strings.TrimRight(string(data), "\r\n")
	if p == "" {
		return "", false
	}
	if !filepath.IsAbs(p) {
		p = filepath.Join(gitDir, p)
	}
	return filepath.Clean(p), true
}

// sharedDir is commonDir for a directory isGitDir already accepted.
func sharedDir(gitDir string) string {
	dir, _ := commonDir(gitDir)
	return dir
}

// isGitDir is git's is_git_directory: HEAD is a valid head reference, and
// objects/ and refs/ under the shared Git directory can be searched.
func isGitDir(dir string) bool {
	if !validHead(filepath.Join(dir, "HEAD")) {
		return false
	}
	common, ok := commonDir(dir)
	if !ok {
		return false
	}
	return searchable(filepath.Join(common, "objects")) && searchable(filepath.Join(common, "refs"))
}

// validHead is git's validate_headref. A symbolic link is valid when its
// text starts with "refs/"; a regular file must hold "ref:", optional
// whitespace and "refs/…", or a full hexadecimal object id (SHA-1 or
// SHA-256). The reference HEAD names is never resolved, so an unborn branch
// or a reftable stub counts as valid, as it does for git.
func validHead(path string) bool {
	info, err := os.Lstat(path)
	if err != nil {
		return false
	}
	if info.Mode()&os.ModeSymlink != 0 {
		// Windows stores the target with backslashes.
		target, err := os.Readlink(path)
		return err == nil && strings.HasPrefix(filepath.ToSlash(target), "refs/")
	}
	if !info.Mode().IsRegular() {
		return false
	}
	data, err := readAtMost(path, 255)
	if err != nil {
		return false
	}
	if rest, ok := bytes.CutPrefix(data, []byte("ref:")); ok {
		// git's isspace: space, tab, and line endings only.
		return bytes.HasPrefix(bytes.TrimLeft(rest, " \t\r\n"), []byte("refs/"))
	}
	// A SHA-256 id also starts with 40 hexadecimal digits.
	return hexPrefix(data, 40)
}

func hexPrefix(data []byte, n int) bool {
	if len(data) < n {
		return false
	}
	for _, c := range data[:n] {
		if !(c >= '0' && c <= '9' || c >= 'a' && c <= 'f' || c >= 'A' && c <= 'F') {
			return false
		}
	}
	return true
}

// readAtMost reads up to n bytes of a regular file. Anything else, such as a
// FIFO that would block, is refused.
func readAtMost(path string, n int64) ([]byte, error) {
	f, err := openRegular(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	return io.ReadAll(io.LimitReader(f, n))
}

// errTooLarge reports a file larger than the limit git applies to it.
var errTooLarge = errors.New("file too large")

// readWhole reads a regular file of at most max bytes; a larger file is an
// error rather than being truncated.
func readWhole(path string, max int64) ([]byte, error) {
	f, err := openRegular(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	data, err := io.ReadAll(io.LimitReader(f, max+1))
	if err != nil {
		return nil, err
	}
	if int64(len(data)) > max {
		return nil, errTooLarge
	}
	return data, nil
}

func openRegular(path string) (*os.File, error) {
	info, err := os.Stat(path)
	if err != nil {
		return nil, err
	}
	if !info.Mode().IsRegular() {
		return nil, os.ErrInvalid
	}
	return os.Open(path)
}
