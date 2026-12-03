package companions

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"strings"

	"brandy-agent/internal/trust"
)

// Scopes of a companion file.
const (
	ScopeUser    = "user"
	ScopeProject = "project"
)

// File is one usable companion file.
type File struct {
	Name     string // base name
	Path     string
	Def      Def
	Data     []byte
	Revision string // sha256 of Data
}

// Issue is a companion file that cannot be used.
type Issue struct {
	Path   string `json:"path"`
	Scope  string `json:"scope"`
	Code   string `json:"code"`
	Detail string `json:"detail,omitempty"`
}

// ProjectDir returns the nearest project agents directory for cwd, or "".
func ProjectDir(cwd string) string {
	if cwd == "" {
		return ""
	}
	return trust.ProjectAgentsDir(cwd)
}

// Scan reads the flat *.md files of dir in file name order, as pi's agent
// extensions do: no subdirectories, no dotfiles, and no SKILL.md. Regular
// files and links to regular files are read. A later file whose name is
// already used in dir is reported as a duplicate. A missing dir is empty.
func Scan(dir, scope string) ([]File, []Issue) {
	entries, err := os.ReadDir(dir)
	if errors.Is(err, fs.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, []Issue{{Path: dir, Scope: scope, Code: CodeUnreadable, Detail: err.Error()}}
	}
	var files []File
	var issues []Issue
	first := map[string]string{}
	for _, e := range entries {
		name := e.Name()
		if !strings.HasSuffix(name, ".md") || strings.HasPrefix(name, ".") || strings.EqualFold(name, "SKILL.md") {
			continue
		}
		path := filepath.Join(dir, name)
		f, err := readFile(path)
		if err != nil {
			if errors.Is(err, errNotRegular) {
				continue
			}
			issues = append(issues, issueOf(path, scope, err))
			continue
		}
		if other, ok := first[f.Def.Name]; ok {
			issues = append(issues, Issue{Path: path, Scope: scope, Code: CodeDuplicateName, Detail: other})
			continue
		}
		first[f.Def.Name] = name
		files = append(files, f)
	}
	return files, issues
}

func issueOf(path, scope string, err error) Issue {
	var p *Problem
	if errors.As(err, &p) {
		return Issue{Path: path, Scope: scope, Code: p.Code, Detail: p.Detail}
	}
	return Issue{Path: path, Scope: scope, Code: CodeUnreadable, Detail: err.Error()}
}

var errNotRegular = errors.New("not a regular file")

// readFile reads and parses one companion file, following links.
func readFile(path string) (File, error) {
	data, err := readLimited(path)
	if err != nil {
		return File{}, err
	}
	def, err := Parse(data)
	if err != nil {
		return File{}, err
	}
	return File{Name: filepath.Base(path), Path: path, Def: def, Data: data, Revision: revision(data)}, nil
}

// readLimited reads a regular file of at most MaxFileBytes.
func readLimited(path string) ([]byte, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil {
		return nil, err
	}
	if !info.Mode().IsRegular() {
		return nil, errNotRegular
	}
	if info.Size() > MaxFileBytes {
		return nil, problem(CodeTooLarge, "")
	}
	data, err := io.ReadAll(io.LimitReader(f, MaxFileBytes+1))
	if err != nil {
		return nil, err
	}
	if len(data) > MaxFileBytes {
		return nil, problem(CodeTooLarge, "")
	}
	return data, nil
}

func revision(data []byte) string {
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:])
}
