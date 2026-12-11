package companions

import (
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"brandy-agent/internal/atomicfile"
	"brandy-agent/internal/settings"
)

// IndexName is brandy's index of companion files in the pi agent directory.
const IndexName = "companions.json"

const indexVersion = 1

// Entry is brandy's own data for one companion file.
type Entry struct {
	// File is the file's base name in its agents directory.
	File string `json:"file"`
	// Project is the canonical project agents directory; empty for the
	// user's own directory.
	Project string `json:"project,omitempty"`
	// Avatar is a PNG data URL, see ValidAvatar.
	Avatar string `json:"avatar,omitempty"`
	// Hide lists the pi system prompt sections this companion's chats leave
	// out, see HideSections.
	Hide []string `json:"hide,omitempty"`
}

// HideSections are the pi system prompt sections a companion can leave out
// of its chats, in pi's order: pi's own text (preamble, tools, rules, docs)
// and the user's or project's (addendum is APPEND_SYSTEM.md, project_context
// the AGENTS.md files, skills the skill list). The working directory and the
// sections extensions add cannot be hidden. The bridge keeps the same list.
var HideSections = []string{"preamble", "tools", "rules", "docs", "addendum", "project_context", "skills"}

// normalizeHide returns the known names of hide once each, in HideSections
// order, and whether every name was known. It never returns nil.
func normalizeHide(hide []string) ([]string, bool) {
	out := []string{}
	for _, name := range HideSections {
		if slices.Contains(hide, name) {
			out = append(out, name)
		}
	}
	known := true
	for _, name := range hide {
		known = known && slices.Contains(HideSections, name)
	}
	return out, known
}

type index struct {
	Version    int              `json:"version"`
	Companions map[string]Entry `json:"companions"`
}

// IndexError is an index file that brandy cannot use. brandy then refuses
// every companion write. Corrupt reports a file that does not parse, which
// the user can reset; an unreadable file is never replaced.
type IndexError struct {
	Err     error
	Corrupt bool
}

func (e *IndexError) Error() string {
	if e.Corrupt {
		return fmt.Sprintf("%s is damaged: %v", IndexName, e.Err)
	}
	return fmt.Sprintf("%s could not be read: %v", IndexName, e.Err)
}

func (e *IndexError) Unwrap() error { return e.Err }

// Seams for tests that inject a failed write.
var (
	atomicCreate   = func(path string, data []byte) error { return atomicfile.CreateFile(path, data, 0o644) }
	writeIndexFile = func(path string, data []byte) error { return atomicfile.WriteFile(path, data, 0o600) }
)

func emptyIndex() index {
	return index{Version: indexVersion, Companions: map[string]Entry{}}
}

// readIndex loads the index. A missing file is an empty index.
func readIndex(path string) (index, error) {
	data, err := os.ReadFile(path)
	if errors.Is(err, fs.ErrNotExist) {
		return emptyIndex(), nil
	}
	if err != nil {
		return index{}, &IndexError{Err: err}
	}
	var idx index
	if err := json.Unmarshal(data, &idx); err != nil {
		return index{}, &IndexError{Err: err, Corrupt: true}
	}
	if idx.Version > indexVersion {
		return index{}, &IndexError{Err: fmt.Errorf("version %d was written by a newer brandy", idx.Version)}
	}
	if idx.Version != indexVersion {
		return index{}, &IndexError{Err: fmt.Errorf("unknown version %d", idx.Version), Corrupt: true}
	}
	if idx.Companions == nil {
		idx.Companions = map[string]Entry{}
	}
	for id, e := range idx.Companions {
		if !settings.ValidCompanionID(id) {
			return index{}, &IndexError{Err: fmt.Errorf("invalid companion id %q", id), Corrupt: true}
		}
		if !validFileName(e.File) {
			return index{}, &IndexError{Err: fmt.Errorf("invalid file name %q", e.File), Corrupt: true}
		}
		if e.Project != "" && !filepath.IsAbs(e.Project) {
			return index{}, &IndexError{Err: fmt.Errorf("project directory %q is not absolute", e.Project), Corrupt: true}
		}
		// An avatar that is not valid is not shown, as before.
		if ValidAvatar(e.Avatar) != nil {
			e.Avatar = ""
		}
		// A section name this version does not know hides nothing.
		e.Hide, _ = normalizeHide(e.Hide)
		idx.Companions[id] = e
	}
	return idx, nil
}

func writeIndex(path string, idx index) error {
	idx.Version = indexVersion
	data, err := json.MarshalIndent(idx, "", "  ")
	if err != nil {
		return err
	}
	return writeIndexFile(path, append(data, '\n'))
}

// resetIndex keeps a damaged index as companions.json.corrupt-<time> and
// replaces it with an empty one. It refuses an index that parses or that
// cannot be read.
func resetIndex(path string) error {
	data, err := os.ReadFile(path)
	if err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			return nil
		}
		return &IndexError{Err: err}
	}
	var ie *IndexError
	if _, err := readIndex(path); !errors.As(err, &ie) || !ie.Corrupt {
		return errors.New("the companion index is not damaged")
	}
	backup := path + ".corrupt-" + time.Now().UTC().Format("20060102T150405.000000000Z")
	if err := atomicfile.CreateFile(backup, data, 0o600); err != nil {
		return fmt.Errorf("keep damaged companion index: %w", err)
	}
	return writeIndex(path, emptyIndex())
}

// validFileName accepts a plain Markdown file name: no directory, not
// hidden, not SKILL.md.
func validFileName(name string) bool {
	return name != "" && name == filepath.Base(name) && !strings.ContainsAny(name, `/\`) &&
		!strings.HasPrefix(name, ".") && strings.HasSuffix(name, ".md") && !strings.EqualFold(name, "SKILL.md")
}

func newID() string {
	var b [16]byte
	rand.Read(b[:]) // crypto/rand.Read fills b or terminates the process.
	b[6] = b[6]&0x0f | 0x40
	b[8] = b[8]&0x3f | 0x80
	return fmt.Sprintf("%x-%x-%x-%x-%x", b[:4], b[4:6], b[6:8], b[8:10], b[10:])
}
