// Package approvals stores the "Always allow" grants that outlive a session
// (ADR-043). Go is the only writer; the bridge reads the same file before it
// asks, so it applies the same checks as Load and applies nothing from a file
// that fails them.
//
// A grant is one exact shell command in one trusted project. It never covers
// a call on the approval floor: the bridge checks eligibility again on every
// match, so a hand-written or older grant cannot relax the floor either.
package approvals

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"sync"
	"time"
	"unicode"
	"unicode/utf8"

	"brandy-agent/internal/atomicfile"
)

// Version is the file schema. The bridge applies nothing from a file with
// another version (GRANTS_VERSION in internal/bridge/bridge.ts).
const Version = 1

// Limits shared with the bridge (GRANT_COMMAND_LIMIT, GRANTS_FILE_LIMIT).
const (
	MaxCommand = 4096
	MaxFile    = 1 << 20
	MaxGrants  = 200
)

// FileName is the store's name in brandy's data directory.
const FileName = "approvals.json"

// ErrDamaged marks a file that brandy applies no grant from.
var ErrDamaged = errors.New("saved approvals are damaged")

// ErrFull is returned when MaxGrants grants are saved.
var ErrFull = fmt.Errorf("at most %d commands can be always allowed; remove some in Settings → Approvals", MaxGrants)

// shellTools are the only tools a grant can name: the approval dialog shows
// their whole command, so the grant covers exactly what the user saw.
var shellTools = map[string]bool{"bash": true, "powershell": true}

// Grant allows one exact command of one shell tool in one project without
// asking, unless the call is on the approval floor.
type Grant struct {
	// Workspace is the trust key of the project (trust.Key).
	Workspace string    `json:"workspace"`
	Tool      string    `json:"tool"`
	Command   string    `json:"command"`
	Created   time.Time `json:"created"`
}

// fileKeys and grantKeys are the file's keys, matched exactly as the bridge
// matches them; encoding/json alone would also read "Version" or "Command".
var (
	fileKeys  = []string{"grants", "version"}
	grantKeys = []string{"command", "created", "tool", "workspace"}
)

type file struct {
	Version int     `json:"version"`
	Grants  []Grant `json:"grants"`
}

// Validate reports why g cannot be stored.
func (g Grant) Validate() error {
	switch {
	case !filepath.IsAbs(g.Workspace):
		return errors.New("the project path must be absolute")
	case !shellTools[g.Tool]:
		return fmt.Errorf("only shell commands can be always allowed, not %q", g.Tool)
	case g.Command == "":
		return errors.New("empty command")
	case len(g.Command) > MaxCommand:
		return fmt.Errorf("the command is longer than %d bytes", MaxCommand)
	case !utf8.ValidString(g.Command) || !utf8.ValidString(g.Workspace):
		return errors.New("the grant is not valid UTF-8")
	case strings.IndexFunc(g.Command, hidden) >= 0:
		return errors.New("the command has control or invisible characters")
	}
	return nil
}

// hidden reports control and format characters, such as bidi overrides, that
// the page cannot show as written (HIDDEN_CHARACTERS in the bridge).
func hidden(r rune) bool {
	return unicode.In(r, unicode.Cc, unicode.Cf)
}

func (g Grant) same(o Grant) bool {
	return g.Workspace == o.Workspace && g.Tool == o.Tool && g.Command == o.Command
}

// Store reads and writes approvals.json.
type Store struct {
	path string
	mu   sync.Mutex
}

// New returns the store in dir. The file is created on the first grant.
func New(dir string) *Store {
	return &Store{path: filepath.Join(dir, FileName)}
}

// Path is the file the bridge reads.
func (s *Store) Path() string { return s.path }

// Load returns the saved grants. A missing file has none. Any other problem
// returns an error wrapping ErrDamaged, and no grant applies.
func (s *Store) Load() ([]Grant, error) {
	return load(s.path)
}

func load(path string) ([]Grant, error) {
	info, err := os.Lstat(path)
	if errors.Is(err, fs.ErrNotExist) {
		return []Grant{}, nil
	}
	if err != nil {
		return nil, damaged("%v", err)
	}
	if !info.Mode().IsRegular() {
		return nil, damaged("it is not a regular file")
	}
	// Another user who can write the file could allow commands, and one who
	// can read it learns what runs unasked; brandy writes it 0600.
	if runtime.GOOS != "windows" && info.Mode().Perm()&0o077 != 0 {
		return nil, damaged("other users can read or write it (mode %04o)", info.Mode().Perm())
	}
	if info.Size() > MaxFile {
		return nil, damaged("it is larger than %d bytes", MaxFile)
	}
	f, err := os.Open(path)
	if err != nil {
		return nil, damaged("%v", err)
	}
	defer f.Close()
	data, err := io.ReadAll(io.LimitReader(f, MaxFile+1))
	if err != nil {
		return nil, damaged("%v", err)
	}
	if len(data) > MaxFile {
		return nil, damaged("it is larger than %d bytes", MaxFile)
	}
	doc, err := decode(data)
	if err != nil {
		return nil, damaged("%v", err)
	}
	if doc.Version != Version {
		return nil, damaged("unknown version %d", doc.Version)
	}
	if doc.Grants == nil {
		return nil, damaged("no grants list")
	}
	if len(doc.Grants) > MaxGrants {
		return nil, damaged("more than %d grants", MaxGrants)
	}
	for i, g := range doc.Grants {
		if err := g.Validate(); err != nil {
			return nil, damaged("grant %d: %v", i+1, err)
		}
	}
	return doc.Grants, nil
}

// decode reads the file with exactly the keys write produces.
func decode(data []byte) (file, error) {
	var top map[string]json.RawMessage
	if err := json.Unmarshal(data, &top); err != nil {
		return file{}, err
	}
	if !exactKeys(top, fileKeys) {
		return file{}, errors.New("unexpected keys")
	}
	var doc file
	if err := json.Unmarshal(top["version"], &doc.Version); err != nil {
		return file{}, err
	}
	var items []json.RawMessage
	if err := json.Unmarshal(top["grants"], &items); err != nil {
		return file{}, err
	}
	if items == nil {
		return doc, nil
	}
	doc.Grants = make([]Grant, 0, len(items))
	for i, item := range items {
		var fields map[string]json.RawMessage
		if err := json.Unmarshal(item, &fields); err != nil {
			return file{}, fmt.Errorf("grant %d: %w", i+1, err)
		}
		if !exactKeys(fields, grantKeys) {
			return file{}, fmt.Errorf("grant %d: unexpected keys", i+1)
		}
		var g Grant
		for key, field := range map[string]any{
			"workspace": &g.Workspace,
			"tool":      &g.Tool,
			"command":   &g.Command,
			"created":   &g.Created,
		} {
			// A null would leave the zero value; the bridge wants a string.
			if raw := fields[key]; len(raw) == 0 || raw[0] != '"' {
				return file{}, fmt.Errorf("grant %d: %s is not a string", i+1, key)
			}
			if err := json.Unmarshal(fields[key], field); err != nil {
				return file{}, fmt.Errorf("grant %d: %s: %w", i+1, key, err)
			}
		}
		doc.Grants = append(doc.Grants, g)
	}
	return doc, nil
}

func exactKeys(fields map[string]json.RawMessage, keys []string) bool {
	if len(fields) != len(keys) {
		return false
	}
	for _, key := range keys {
		if _, ok := fields[key]; !ok {
			return false
		}
	}
	return true
}

func damaged(format string, args ...any) error {
	return fmt.Errorf("%w: %s", ErrDamaged, fmt.Sprintf(format, args...))
}

// Add saves g. Saving a grant that exists changes nothing. A damaged file is
// never overwritten; Clear sets it aside first.
func (s *Store) Add(g Grant) error {
	_, err := s.Put(g)
	return err
}

// Put is Add that also reports whether g was new, so a caller that cannot
// finish its own work removes only a grant it added.
func (s *Store) Put(g Grant) (added bool, err error) {
	if err := g.Validate(); err != nil {
		return false, err
	}
	if g.Created.IsZero() {
		g.Created = time.Now().UTC()
	}
	err = s.update(func(grants []Grant) ([]Grant, error) {
		if slices.ContainsFunc(grants, g.same) {
			return nil, nil
		}
		if len(grants) >= MaxGrants {
			return nil, ErrFull
		}
		added = true
		return append(grants, g), nil
	})
	return added && err == nil, err
}

// Revoke removes the grant for the exact workspace, tool, and command. Running
// sessions stop applying it at their next call.
func (s *Store) Revoke(workspace, tool, command string) error {
	target := Grant{Workspace: workspace, Tool: tool, Command: command}
	return s.update(func(grants []Grant) ([]Grant, error) {
		kept := make([]Grant, 0, len(grants))
		for _, g := range grants {
			if !g.same(target) {
				kept = append(kept, g)
			}
		}
		if len(kept) == len(grants) {
			return nil, nil
		}
		return kept, nil
	})
}

// Clear removes every grant. A damaged file is kept as
// approvals.json.corrupt-<time> and replaced with an empty list.
func (s *Store) Clear() error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := os.MkdirAll(filepath.Dir(s.path), 0o700); err != nil {
		return err
	}
	return atomicfile.WithLock(s.path, func() error {
		if _, err := load(s.path); err != nil {
			backup := s.path + ".corrupt-" + time.Now().UTC().Format("20060102T150405.000000000Z")
			if err := os.Rename(s.path, backup); err != nil {
				return fmt.Errorf("set aside damaged approvals: %w", err)
			}
		}
		return write(s.path, []Grant{})
	})
}

// update runs change on the current grants under the file lock and writes
// its result; a nil result writes nothing.
func (s *Store) update(change func([]Grant) ([]Grant, error)) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := os.MkdirAll(filepath.Dir(s.path), 0o700); err != nil {
		return err
	}
	return atomicfile.WithLock(s.path, func() error {
		grants, err := load(s.path)
		if err != nil {
			return err
		}
		next, err := change(grants)
		if err != nil || next == nil {
			return err
		}
		return write(s.path, next)
	})
}

func write(path string, grants []Grant) error {
	data, err := json.MarshalIndent(file{Version: Version, Grants: grants}, "", "  ")
	if err != nil {
		return err
	}
	if len(data)+1 > MaxFile {
		return ErrFull
	}
	return atomicfile.WriteFile(path, append(data, '\n'), 0o600)
}
