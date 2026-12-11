package companions

import (
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"unicode/utf8"

	"brandy-agent/internal/atomicfile"
	"brandy-agent/internal/settings"
	"brandy-agent/internal/trust"
)

// ErrNotFound means the identifier refers to no usable companion.
var ErrNotFound = errors.New("companion not found")

// ErrChanged means the file changed on disk after the editor read it.
var ErrChanged = errors.New("the companion file changed on disk; reopen it")

// ErrProjectUntrusted means a project companion was used in a project that
// is not trusted.
var ErrProjectUntrusted = errors.New("trust this project to use its companions")

// Store reads and writes companion files and brandy's index of them.
type Store struct {
	settings *settings.Store
	agentDir string
	// Trash moves a file to the system Trash. The app sets it; without it
	// companions cannot be deleted.
	Trash func(path string) error

	mu        sync.Mutex
	migration error
	renamed   []Rename
}

// New returns the store for pi agent directory agentDir (the private
// profile's PI_CODING_AGENT_DIR). st holds trust decisions and the companion
// list to migrate; it may be nil in tests.
func New(st *settings.Store, agentDir string) *Store {
	return &Store{settings: st, agentDir: agentDir}
}

// IndexPath is the absolute path of companions.json.
func (s *Store) IndexPath() string { return filepath.Join(s.agentDir, IndexName) }

// UserDir is the user's own agents directory.
func (s *Store) UserDir() string { return filepath.Join(s.agentDir, "agents") }

// Companion is a usable companion file. ID is empty until brandy first uses
// or saves a file it has no index entry for.
type Companion struct {
	ID          string `json:"id"`
	Name        string `json:"name"`
	Description string `json:"description"`
	Prompt      string `json:"prompt"`
	Avatar      string `json:"avatar"`
	// Hide lists the pi system prompt sections its chats leave out.
	Hide     []string `json:"hide"`
	Scope    string   `json:"scope"`
	File     string   `json:"file"`
	Path     string   `json:"path"`
	Revision string   `json:"revision"`
	HasModel bool     `json:"hasModel"`
	HasTools bool     `json:"hasTools"`
}

// Known names an indexed companion whose file reads, in any project, so
// chats can show who they were with.
type Known struct {
	ID     string   `json:"id"`
	Name   string   `json:"name"`
	Avatar string   `json:"avatar"`
	Hide   []string `json:"hide"`
}

// Rename is a companion the migration renamed because an earlier one used
// the same name.
type Rename struct {
	From string `json:"from"`
	To   string `json:"to"`
}

// List is what the companion section shows for one project.
type List struct {
	Companions []Companion `json:"companions"`
	Known      []Known     `json:"known"`
	Issues     []Issue     `json:"issues"`
	UserDir    string      `json:"userDir"`
	ProjectDir string      `json:"projectDir,omitempty"`
	// ProjectHidden reports a project agents directory that is not loaded
	// because the project is not trusted.
	ProjectHidden  bool     `json:"projectHidden"`
	MigrationError string   `json:"migrationError,omitempty"`
	Renamed        []Rename `json:"renamed"`
	IndexError     string   `json:"indexError,omitempty"`
	// IndexResettable reports a damaged index that ResetIndex can replace.
	IndexResettable bool `json:"indexResettable"`
}

type location struct{ project, file string }

func (s *Store) trusted(cwd string) bool {
	info, err := trust.Resolve(s.settings, cwd, s.agentDir)
	return err == nil && info.Effective
}

// List returns the companions usable in cwd ("" for none): the user's own
// files and, in a trusted project, the nearest project agents directory. A
// project file hides a user file with the same name.
func (s *Store) List(cwd string) List {
	out := List{Companions: []Companion{}, Known: []Known{}, Issues: []Issue{}, Renamed: []Rename{}, UserDir: s.UserDir()}
	s.mu.Lock()
	if s.migration != nil {
		out.MigrationError = s.migration.Error()
	}
	out.Renamed = append(out.Renamed, s.renamed...)
	s.mu.Unlock()
	idx, err := readIndex(s.IndexPath())
	if err != nil {
		out.IndexError = err.Error()
		var ie *IndexError
		out.IndexResettable = errors.As(err, &ie) && ie.Corrupt
		idx = emptyIndex()
	}
	byLocation := map[location]string{}
	for id, e := range idx.Companions {
		byLocation[location{e.Project, e.File}] = id
	}
	user, issues := Scan(s.UserDir(), ScopeUser)
	out.Issues = append(out.Issues, issues...)
	var project []File
	if dir := ProjectDir(cwd); dir != "" {
		out.ProjectDir = dir
		if s.trusted(cwd) {
			project, issues = Scan(dir, ScopeProject)
			out.Issues = append(out.Issues, issues...)
		} else {
			out.ProjectHidden = true
		}
	}
	shadowed := map[string]bool{}
	for _, f := range project {
		shadowed[f.Def.Name] = true
		id := byLocation[location{out.ProjectDir, f.Name}]
		out.Companions = append(out.Companions, companionOf(id, idx.Companions[id], ScopeProject, f))
	}
	for _, f := range user {
		if shadowed[f.Def.Name] {
			continue
		}
		id := byLocation[location{"", f.Name}]
		out.Companions = append(out.Companions, companionOf(id, idx.Companions[id], ScopeUser, f))
	}
	slices.SortStableFunc(out.Companions, func(a, b Companion) int {
		return strings.Compare(fileKey(a.Name), fileKey(b.Name))
	})
	files := map[location]File{}
	for _, f := range user {
		files[location{"", f.Name}] = f
	}
	for _, f := range project {
		files[location{out.ProjectDir, f.Name}] = f
	}
	for id, e := range idx.Companions {
		loc := location{e.Project, e.File}
		f, ok := files[loc]
		if !ok && e.Project != "" && e.Project != out.ProjectDir {
			// Another project's companion, read only for its name.
			if read, err := readFile(filepath.Join(e.Project, e.File)); err == nil {
				f, ok = read, true
			}
		}
		if ok {
			hide, _ := normalizeHide(e.Hide)
			out.Known = append(out.Known, Known{ID: id, Name: f.Def.Name, Avatar: e.Avatar, Hide: hide})
		}
	}
	slices.SortFunc(out.Known, func(a, b Known) int { return strings.Compare(a.ID, b.ID) })
	return out
}

func companionOf(id string, e Entry, scope string, f File) Companion {
	hide, _ := normalizeHide(e.Hide)
	return Companion{
		Hide:        hide,
		ID:          id,
		Name:        f.Def.Name,
		Description: f.Def.Description,
		Prompt:      f.Def.Prompt,
		Avatar:      e.Avatar,
		Scope:       scope,
		File:        f.Name,
		Path:        f.Path,
		Revision:    f.Revision,
		HasModel:    f.Def.HasModel,
		HasTools:    f.Def.HasTools,
	}
}

// locate returns the directory of a scope in cwd and the index's project
// value for it. A project needs a project agents directory and trust.
func (s *Store) locate(cwd, scope string) (dir, project string, err error) {
	switch scope {
	case ScopeUser:
		return s.UserDir(), "", nil
	case ScopeProject:
		dir := ProjectDir(cwd)
		if dir == "" {
			return "", "", errors.New("this project has no .pi/agents directory")
		}
		if !s.trusted(cwd) {
			return "", "", ErrProjectUntrusted
		}
		return dir, dir, nil
	}
	return "", "", fmt.Errorf("unknown companion scope %q", scope)
}

// withIndex runs fn under the index lock with the current index. fn calls
// commit to write the index after it changes it.
func (s *Store) withIndex(fn func(idx *index, commit func() error) error) error {
	if err := os.MkdirAll(s.agentDir, 0o700); err != nil {
		return err
	}
	path := s.IndexPath()
	return atomicfile.WithLock(path, func() error {
		idx, err := readIndex(path)
		if err != nil {
			return err
		}
		return fn(&idx, func() error { return writeIndex(path, idx) })
	})
}

func uniqueID(idx *index) string {
	for {
		id := newID()
		if _, ok := idx.Companions[id]; !ok {
			return id
		}
	}
}

// Adopt gives a file without an index entry a new UUID. A file that already
// has one keeps it.
func (s *Store) Adopt(cwd, scope, file string) (Companion, error) {
	if !validFileName(file) {
		return Companion{}, fmt.Errorf("invalid companion file name %q", file)
	}
	dir, project, err := s.locate(cwd, scope)
	if err != nil {
		return Companion{}, err
	}
	var out Companion
	err = s.withIndex(func(idx *index, commit func() error) error {
		f, err := readFile(filepath.Join(dir, file))
		if err != nil {
			return fmt.Errorf("%s: %w", file, err)
		}
		for id, e := range idx.Companions {
			if e.Project == project && e.File == file {
				out = companionOf(id, e, scope, f)
				return nil
			}
		}
		id := uniqueID(idx)
		idx.Companions[id] = Entry{File: file, Project: project}
		if err := commit(); err != nil {
			return err
		}
		out = companionOf(id, idx.Companions[id], scope, f)
		return nil
	})
	return out, err
}

// Resolve checks that id can start a chat in cwd: it has an index entry and
// its file reads; a project companion also needs cwd's nearest project
// agents directory to be its own, and trust.
func (s *Store) Resolve(id, cwd string, trusted bool) error {
	if !settings.ValidCompanionID(id) {
		return ErrNotFound
	}
	idx, err := readIndex(s.IndexPath())
	if err != nil {
		return err
	}
	e, ok := idx.Companions[id]
	if !ok {
		return ErrNotFound
	}
	dir := s.UserDir()
	if e.Project != "" {
		if !trusted || e.Project != ProjectDir(cwd) {
			return ErrNotFound
		}
		dir = e.Project
	}
	if _, err := readFile(filepath.Join(dir, e.File)); err != nil {
		return fmt.Errorf("%w: %s: %v", ErrNotFound, e.File, err)
	}
	return nil
}

// Launch is what a new pi process needs to find companion prompts.
type Launch struct {
	// Index is the absolute path of companions.json.
	Index string
	// ProjectDir is the project agents directory, set only when it exists
	// and the project is trusted.
	ProjectDir string
	// ProjectHashes holds the sha256 of the session's own companion file by
	// name, only when that companion is a usable file in ProjectDir. The
	// bridge injects a project file only while it still matches, so an
	// outside change waits for a new start and its trust check. Other
	// project files are not hashed: one process serves one chat, and the
	// environment must stay small however many files the project has.
	ProjectHashes map[string]string
}

// LaunchFor returns the launch data for a pi process in cwd. companionID
// returns the session's companion UUID ("" for none); it is called only
// when a trusted project agents directory exists, so an ordinary chat does
// not pay for reading a resumed session.
func (s *Store) LaunchFor(cwd string, trusted bool, companionID func() string) Launch {
	l := Launch{Index: s.IndexPath(), ProjectHashes: map[string]string{}}
	if !trusted {
		return l
	}
	l.ProjectDir = ProjectDir(cwd)
	if l.ProjectDir == "" {
		return l
	}
	id := companionID()
	if !settings.ValidCompanionID(id) {
		return l
	}
	idx, err := readIndex(s.IndexPath())
	if err != nil {
		return l
	}
	e, ok := idx.Companions[id]
	if !ok || e.Project != l.ProjectDir {
		return l
	}
	if f, err := readFile(filepath.Join(l.ProjectDir, e.File)); err == nil {
		l.ProjectHashes[f.Name] = f.Revision
	}
	return l
}

// MigrationPending reports whether settings.json still has companions that
// the migration has not finished copying. It reads only the settings
// snapshot, so callers can skip costlier checks when it is false.
func (s *Store) MigrationPending() bool {
	if s.settings == nil {
		return false
	}
	cfg := s.settings.Snapshot()
	return !cfg.CompanionsMigrated && len(cfg.Companions) > 0
}

// Unmigrated reports a companion from the settings list that the migration
// has not copied to a file yet.
func (s *Store) Unmigrated(id string) bool {
	if s.settings == nil || id == "" {
		return false
	}
	cfg := s.settings.Snapshot()
	if cfg.CompanionsMigrated {
		return false
	}
	legacy, _ := settings.LegacyCompanions(cfg)
	if !slices.ContainsFunc(legacy, func(c settings.Companion) bool { return c.ID == id }) {
		return false
	}
	idx, err := readIndex(s.IndexPath())
	if err != nil {
		return true
	}
	_, ok := idx.Companions[id]
	return !ok
}

// SaveRequest creates a companion (no ID and no File) or edits one: by ID,
// or by Scope and File for a file without an index entry. Revision is the
// file revision the editor showed.
type SaveRequest struct {
	ID          string `json:"id"`
	Scope       string `json:"scope"`
	File        string `json:"file"`
	Revision    string `json:"revision"`
	Name        string `json:"name"`
	Description string `json:"description"`
	Prompt      string `json:"prompt"`
	Avatar      string `json:"avatar"`
	// Hide lists the pi system prompt sections to leave out, see
	// HideSections. It replaces the saved list.
	Hide []string `json:"hide"`
	Cwd  string   `json:"cwd"`
}

func validateText(text, field string, limit int, required bool) error {
	if !utf8.ValidString(text) || (required && text == "") || utf8.RuneCountInString(text) > limit {
		if required {
			return fmt.Errorf("companion %s must be valid UTF-8 and contain 1 to %d characters", field, limit)
		}
		return fmt.Errorf("companion %s must be valid UTF-8 and at most %d characters", field, limit)
	}
	return nil
}

func normalizeNewlines(s string) string {
	return strings.ReplaceAll(strings.ReplaceAll(s, "\r\n", "\n"), "\r", "\n")
}

// Save creates or edits a companion file. A new companion is written to the
// user's directory. An edit changes only the name, description, and prompt
// in the file (see Edit) and renames the file when the name changes; the
// UUID and the chats that use it stay. The avatar and the hidden system
// prompt sections go to the index.
func (s *Store) Save(req SaveRequest) (Companion, error) {
	name := strings.TrimSpace(req.Name)
	description := strings.TrimSpace(normalizeNewlines(req.Description))
	prompt := jsTrim(normalizeNewlines(req.Prompt))
	if err := validateText(name, "name", MaxName, true); err != nil {
		return Companion{}, err
	}
	if strings.ContainsAny(name, "\r\n") {
		return Companion{}, errors.New("companion name must be one line")
	}
	if err := validateText(description, "description", MaxDescription, false); err != nil {
		return Companion{}, err
	}
	if err := validateText(prompt, "prompt", MaxPrompt, true); err != nil {
		return Companion{}, err
	}
	if err := ValidAvatar(req.Avatar); err != nil {
		return Companion{}, err
	}
	hide, known := normalizeHide(req.Hide)
	if !known {
		return Companion{}, errors.New("unknown system prompt section to hide")
	}
	req.Hide = hide
	if req.ID != "" && !settings.ValidCompanionID(req.ID) {
		return Companion{}, errors.New("invalid companion id")
	}
	if req.ID == "" && req.File == "" {
		return s.create(name, description, prompt, req.Avatar, hide)
	}
	return s.edit(req, name, description, prompt)
}

func sameNameIn(dir, scope, name, except string) bool {
	files, _ := Scan(dir, scope)
	return slices.ContainsFunc(files, func(f File) bool { return f.Name != except && f.Def.Name == name })
}

func (s *Store) create(name, description, prompt, avatar string, hide []string) (Companion, error) {
	dir := s.UserDir()
	var out Companion
	err := s.withIndex(func(idx *index, commit func() error) error {
		if err := os.MkdirAll(dir, 0o700); err != nil {
			return err
		}
		if sameNameIn(dir, ScopeUser, name, "") {
			return fmt.Errorf("a companion named %q already exists", name)
		}
		data := Create(name, description, prompt)
		file, err := createUnique(dir, Slug(name), data)
		if err != nil {
			return err
		}
		id := uniqueID(idx)
		idx.Companions[id] = Entry{File: file, Avatar: avatar, Hide: hide}
		if err := commit(); err != nil {
			_ = os.Remove(filepath.Join(dir, file))
			return err
		}
		def, _ := Parse(data)
		out = companionOf(id, idx.Companions[id], ScopeUser, File{Name: file, Path: filepath.Join(dir, file), Def: def, Data: data, Revision: revision(data)})
		return nil
	})
	return out, err
}

func (s *Store) edit(req SaveRequest, name, description, prompt string) (Companion, error) {
	var out Companion
	var projectCwd string
	write := func(idx *index, commit func() error) error {
		id, file, scope := req.ID, req.File, req.Scope
		var dir, project string
		if id != "" {
			e, ok := idx.Companions[id]
			if !ok {
				return ErrNotFound
			}
			file, project = e.File, e.Project
			scope = ScopeUser
			if project != "" {
				scope = ScopeProject
			}
		} else if !validFileName(file) {
			return fmt.Errorf("invalid companion file name %q", file)
		}
		dir, current, err := s.locate(req.Cwd, scope)
		if err != nil {
			return err
		}
		if id != "" && project != current {
			return errors.New("this companion belongs to another project")
		}
		project = current
		if id == "" {
			for k, e := range idx.Companions {
				if e.Project == project && e.File == file {
					id = k
				}
			}
		}
		path := filepath.Join(dir, file)
		orig, err := readLimited(path)
		if errors.Is(err, fs.ErrNotExist) {
			return fmt.Errorf("%s was removed; reopen the companion list", file)
		}
		if err != nil {
			return err
		}
		if revision(orig) != req.Revision {
			return ErrChanged
		}
		old, err := Parse(orig)
		if err != nil {
			return fmt.Errorf("%s cannot be read: %w", file, err)
		}
		edited, err := Edit(orig, name, description, prompt)
		if err != nil {
			return err
		}
		if sameNameIn(dir, scope, name, file) {
			return fmt.Errorf("a companion named %q already exists", name)
		}
		apply := func() error {
			newFile := file
			info, err := os.Lstat(path)
			if err != nil {
				return err
			}
			linked := info.Mode()&os.ModeSymlink != 0
			stem := Slug(name)
			if old.Name != name && !linked && fileKey(stem+".md") != fileKey(file) {
				if newFile, err = createUnique(dir, stem, edited); err != nil {
					return err
				}
			} else {
				target, err := s.writeTarget(path, project)
				if err != nil {
					return err
				}
				if err := atomicfile.WriteFile(target, edited, atomicfile.PermOf(target, 0o644)); err != nil {
					return err
				}
			}
			if id == "" {
				id = uniqueID(idx)
			}
			idx.Companions[id] = Entry{File: newFile, Project: project, Avatar: req.Avatar, Hide: req.Hide}
			if err := commit(); err != nil {
				if newFile != file {
					_ = os.Remove(filepath.Join(dir, newFile))
				}
				return err
			}
			if newFile != file {
				// A failure leaves the old file, shown as a duplicate.
				_ = os.Remove(path)
			}
			def, _ := Parse(edited)
			out = companionOf(id, idx.Companions[id], scope, File{Name: newFile, Path: filepath.Join(dir, newFile), Def: def, Data: edited, Revision: revision(edited)})
			return nil
		}
		if project == "" {
			return apply()
		}
		projectCwd = req.Cwd
		return trust.AfterAppWrite(s.settings, projectCwd, apply)
	}
	err := s.withIndex(write)
	return out, err
}

// writeTarget returns the file a write to path replaces. A user file follows
// links, for dotfile setups. A project file is resolved and must stay inside
// the folder that holds the project's .brandy-agent directory.
func (s *Store) writeTarget(path, project string) (string, error) {
	target := atomicfile.Resolve(path)
	if project == "" {
		return target, nil
	}
	root := filepath.Dir(filepath.Dir(project))
	dir, err := filepath.EvalSymlinks(filepath.Dir(target))
	if err != nil {
		return "", err
	}
	target = filepath.Join(dir, filepath.Base(target))
	rel, err := filepath.Rel(root, target)
	if err != nil || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) || filepath.IsAbs(rel) {
		return "", fmt.Errorf("%s resolves outside the project", path)
	}
	return target, nil
}

// Delete moves a companion's file to the Trash and removes its index entry.
// Chats that used it stay. A project companion needs cwd to be in its
// project, and trust.
func (s *Store) Delete(id, cwd string) error {
	if !settings.ValidCompanionID(id) {
		return errors.New("invalid companion id")
	}
	return s.withIndex(func(idx *index, commit func() error) error {
		e, ok := idx.Companions[id]
		if !ok {
			return ErrNotFound
		}
		dir := s.UserDir()
		if e.Project != "" {
			current, _, err := s.locate(cwd, ScopeProject)
			if err != nil {
				return err
			}
			if current != e.Project {
				return errors.New("this companion belongs to another project")
			}
			dir = e.Project
		}
		remove := func() error {
			path := filepath.Join(dir, e.File)
			if _, err := os.Lstat(path); err == nil {
				if s.Trash == nil {
					return errors.New("moving files to the Trash is not available")
				}
				if err := s.Trash(path); err != nil {
					return err
				}
			} else if !errors.Is(err, fs.ErrNotExist) {
				return err
			}
			delete(idx.Companions, id)
			return commit()
		}
		if e.Project == "" {
			return remove()
		}
		return trust.AfterAppWrite(s.settings, cwd, remove)
	})
}

// ResetIndex keeps a damaged companions.json as
// companions.json.corrupt-<time> and starts an empty index. Files stay;
// they get new UUIDs when next used, and avatars are lost.
func (s *Store) ResetIndex() error {
	if err := os.MkdirAll(s.agentDir, 0o700); err != nil {
		return err
	}
	path := s.IndexPath()
	return atomicfile.WithLock(path, func() error { return resetIndex(path) })
}
