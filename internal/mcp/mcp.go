// Package mcp reads and edits pi's mcp.json files. It never connects to a
// server; pi owns connections and OAuth. The app only manages configuration.
package mcp

import (
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"sort"
	"strings"

	"brandy-agent/internal/atomicfile"
	"brandy-agent/internal/jsonx"
	"brandy-agent/internal/sessions"
	"brandy-agent/internal/settings"
	"brandy-agent/internal/trust"
)

// Service is the bound MCP configuration API. Project-local entries follow
// the workspace's trust decision: pi loads .pi/mcp.json only after trust, so
// before trust brandy neither merges nor edits it.
type Service struct {
	store *settings.Store
}

// New creates an MCP configuration service. store holds the app's trust
// decisions and keeps an approved project's trust snapshot current after
// brandy edits its .pi/mcp.json; nil means none are recorded.
func New(store *settings.Store) *Service { return &Service{store: store} }

// Listing is the MCP dialog's view of one workspace.
type Listing struct {
	Servers []Server `json:"servers"`
	// ProjectTrusted reports whether .pi/mcp.json may be edited and is
	// merged over the personal entries.
	ProjectTrusted bool `json:"projectTrusted"`
}

func (s *Service) List(workspace string) (Listing, error) {
	trusted := s.trusted(workspace)
	servers, err := List(workspace, trusted)
	if err != nil {
		return Listing{}, err
	}
	return Listing{Servers: servers, ProjectTrusted: trusted}, nil
}

func (s *Service) SetEnabled(workspace, name string, enabled, local bool) error {
	trusted := s.trusted(workspace)
	return s.write(workspace, local, func() error { return SetEnabled(workspace, name, enabled, local, trusted) })
}

func (s *Service) Remove(workspace, name string, local bool) error {
	trusted := s.trusted(workspace)
	return s.write(workspace, local, func() error { return Remove(workspace, name, local, trusted) })
}

func (s *Service) Add(workspace string, req AddRequest) error {
	trusted := s.trusted(workspace)
	return s.write(workspace, req.Local, func() error { return Add(workspace, req, trusted) })
}

func (s *Service) trusted(workspace string) bool {
	if strings.TrimSpace(workspace) == "" {
		return false
	}
	abs, err := filepath.Abs(workspace)
	if err != nil {
		return false
	}
	return trust.Trusted(abs, sessions.AgentDir(), s.store)
}

// write runs a user-requested edit. An edit to .pi/mcp.json is brandy's own
// change to a trusted project, so it keeps the approved resource snapshot
// current instead of asking the user to review the project again.
func (s *Service) write(workspace string, local bool, fn func() error) error {
	if !local || strings.TrimSpace(workspace) == "" {
		return fn()
	}
	return trust.AfterAppWrite(s.store, workspace, fn)
}

// ErrProjectUntrusted rejects edits to .pi/mcp.json before project trust.
var ErrProjectUntrusted = errors.New("trust this project before editing its .pi/mcp.json")

// Server is one MCP entry as the settings UI needs it.
type Server struct {
	Name        string   `json:"name"`
	Source      string   `json:"source"`
	Kind        string   `json:"kind"` // stdio or http
	Command     string   `json:"command,omitempty"`
	Args        []string `json:"args,omitempty"`
	URL         string   `json:"url,omitempty"`
	Description string   `json:"description,omitempty"`
	Exposure    string   `json:"exposure,omitempty"`
	Enabled     bool     `json:"enabled"`
	// Untrusted marks a project entry that pi does not load because the
	// project is not trusted. It is listed beside, not merged over, a
	// personal entry with the same name.
	Untrusted bool `json:"untrusted,omitempty"`
}

// AddRequest creates a simple server entry. Environment, headers, OAuth, and
// per-tool exposure remain editable in mcp.json when a server needs them.
type AddRequest struct {
	Name        string   `json:"name"`
	Command     string   `json:"command,omitempty"`
	Args        []string `json:"args,omitempty"`
	URL         string   `json:"url,omitempty"`
	Description string   `json:"description,omitempty"`
	Local       bool     `json:"local"`
}

// configFile keeps the whole document so a write preserves top-level keys
// this app does not know about.
type configFile struct {
	doc     map[string]json.RawMessage
	Servers map[string]json.RawMessage
}

type entry struct {
	Type        string          `json:"type"`
	Command     string          `json:"command"`
	Args        []string        `json:"args"`
	URL         string          `json:"url"`
	Description string          `json:"description"`
	Exposure    string          `json:"exposure"`
	Enabled     *bool           `json:"enabled"`
	Raw         json.RawMessage `json:"-"`
}

// Paths returns the user and project mcp.json paths for a workspace.
func Paths(workspace string) (user, project string, err error) {
	agentDir := sessions.AgentDir()
	if agentDir == "" {
		return "", "", errors.New("pi agent directory is unavailable")
	}
	if strings.TrimSpace(workspace) == "" {
		return filepath.Join(agentDir, "mcp.json"), "", nil
	}
	abs, err := filepath.Abs(workspace)
	if err != nil {
		return "", "", err
	}
	return filepath.Join(agentDir, "mcp.json"), filepath.Join(abs, ".pi", "mcp.json"), nil
}

// List merges user and project entries for a trusted workspace. A project
// entry replaces a user entry with the same name, except that an override
// without command/url/type keeps the user entry's transport fields. For an
// untrusted workspace, project entries are listed as separate untrusted rows
// and user entries stay as pi runs them. An empty workspace lists user
// entries only.
func List(workspace string, trusted bool) ([]Server, error) {
	userPath, projectPath, err := Paths(workspace)
	if err != nil {
		return nil, err
	}
	if strings.TrimSpace(workspace) == "" {
		projectPath = ""
	}
	user, err := readConfig(userPath, false)
	if err != nil {
		return nil, err
	}
	project := configFile{doc: map[string]json.RawMessage{}, Servers: map[string]json.RawMessage{}}
	if projectPath != "" {
		project, err = readConfig(projectPath, true)
		if err != nil {
			return nil, err
		}
	}
	out := make([]Server, 0, len(user.Servers)+len(project.Servers))
	merged := map[string]Server{}
	for name, raw := range user.Servers {
		merged[name] = serverFrom(name, "user", raw, nil)
	}
	for name, raw := range project.Servers {
		if !trusted {
			server := serverFrom(name, "project", raw, nil)
			server.Untrusted = true
			out = append(out, server)
			continue
		}
		base, ok := merged[name]
		if !ok {
			merged[name] = serverFrom(name, "project", raw, nil)
			continue
		}
		merged[name] = serverFrom(name, "project", raw, &base)
	}
	for _, server := range merged {
		out = append(out, server)
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].Name != out[j].Name {
			return out[i].Name < out[j].Name
		}
		return out[i].Source == "user" && out[j].Source != "user"
	})
	return out, nil
}

// SetEnabled updates only the enabled field of an entry. A local override may
// be created when the server itself is defined at user level.
func SetEnabled(workspace, name string, enabled, local, trusted bool) error {
	return update(workspace, local, trusted, func(cfg *configFile) error {
		raw, ok := cfg.Servers[name]
		if !ok && !local {
			return fmt.Errorf("MCP server %q not found", name)
		}
		var fields map[string]json.RawMessage
		if ok {
			if err := json.Unmarshal(raw, &fields); err != nil {
				return fmt.Errorf("MCP server %q: %w", name, err)
			}
		}
		if fields == nil {
			fields = map[string]json.RawMessage{}
		}
		value, _ := json.Marshal(enabled)
		fields["enabled"] = value
		updated, err := json.Marshal(fields)
		if err != nil {
			return err
		}
		cfg.Servers[name] = updated
		return nil
	})
}

// Remove deletes a server from the selected file.
func Remove(workspace, name string, local, trusted bool) error {
	return update(workspace, local, trusted, func(cfg *configFile) error {
		if _, ok := cfg.Servers[name]; !ok {
			return fmt.Errorf("MCP server %q not found", name)
		}
		delete(cfg.Servers, name)
		return nil
	})
}

// Add creates a stdio or HTTP server entry in the selected file.
func Add(workspace string, req AddRequest, trusted bool) error {
	name := strings.TrimSpace(req.Name)
	if !validName(name) {
		return errors.New("server name may contain letters, digits, _ and - only")
	}
	fields := map[string]any{}
	if strings.TrimSpace(req.URL) != "" {
		fields["url"] = strings.TrimSpace(req.URL)
	} else {
		command := strings.TrimSpace(req.Command)
		if command == "" {
			return errors.New("a command or URL is required")
		}
		fields["command"] = command
		if len(req.Args) > 0 {
			fields["args"] = req.Args
		}
	}
	if desc := strings.TrimSpace(req.Description); desc != "" {
		fields["description"] = desc
	}
	raw, err := json.Marshal(fields)
	if err != nil {
		return err
	}
	return update(workspace, req.Local, trusted, func(cfg *configFile) error {
		if _, exists := cfg.Servers[name]; exists {
			return fmt.Errorf("MCP server %q already exists", name)
		}
		cfg.Servers[name] = raw
		return nil
	})
}

// update runs a read-modify-write of the selected mcp.json under its
// "<file>.lock", so two edits at once cannot lose one of them.
//
// A personal file is locked and read at its own path, and the write replaces
// a symlink's target so dotfile links keep working. A project file is first
// resolved and confined to the workspace; the lock, read, and write all use
// that checked target, so neither the lock directory nor the write can land
// outside the project.
func update(workspace string, local, trusted bool, fn func(*configFile) error) error {
	path, err := targetPath(workspace, local, trusted)
	if err != nil {
		return err
	}
	if local {
		if path, err = projectTarget(workspace, path); err != nil {
			return err
		}
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return err
	}
	return atomicfile.WithLock(path, func() error {
		cfg, err := readConfig(path, local)
		if err != nil {
			return err
		}
		if err := fn(&cfg); err != nil {
			return err
		}
		return writeConfig(path, local, cfg)
	})
}

func targetPath(workspace string, local, trusted bool) (string, error) {
	user, project, err := Paths(workspace)
	if err != nil {
		return "", err
	}
	if !local {
		return user, nil
	}
	if project == "" {
		return "", errors.New("open a project to edit its .pi/mcp.json")
	}
	if !trusted {
		return "", ErrProjectUntrusted
	}
	return project, nil
}

// projectTarget returns the file that a write to the project path replaces.
// It follows symlinks, including in parent directories, and refuses a target
// outside the workspace. Personal paths are not checked: dotfile setups
// symlink them anywhere.
func projectTarget(workspace, path string) (string, error) {
	abs, err := filepath.Abs(workspace)
	if err != nil {
		return "", err
	}
	root, err := filepath.EvalSymlinks(abs)
	if err != nil {
		return "", err
	}
	target, err := realTarget(path)
	if err != nil {
		return "", err
	}
	rel, err := filepath.Rel(root, target)
	if err != nil || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) || filepath.IsAbs(rel) {
		return "", fmt.Errorf("%s resolves outside the project", path)
	}
	return target, nil
}

// realTarget resolves path the way the kernel would open it. The parent is
// resolved first, so a relative link target is joined onto the link's real
// directory, not onto the path as written. A final link whose target does not
// exist resolves to that target.
func realTarget(path string) (string, error) {
	dir, err := realDir(filepath.Dir(path))
	if err != nil {
		return "", err
	}
	base := filepath.Base(path)
	for i := 0; i < 40; i++ {
		current := filepath.Join(dir, base)
		info, err := os.Lstat(current)
		if errors.Is(err, fs.ErrNotExist) || (err == nil && info.Mode()&os.ModeSymlink == 0) {
			return current, nil
		}
		if err != nil {
			return "", err
		}
		link, err := os.Readlink(current)
		if err != nil {
			return "", err
		}
		if !filepath.IsAbs(link) {
			link = filepath.Join(dir, link)
		}
		if dir, err = realDir(filepath.Dir(link)); err != nil {
			return "", err
		}
		base = filepath.Base(link)
	}
	return "", fmt.Errorf("%s: too many levels of symbolic links", path)
}

// realDir resolves symlinks in dir. Trailing components that do not exist yet
// are kept as written; MkdirAll creates them under the resolved parent.
func realDir(dir string) (string, error) {
	var missing []string
	for {
		real, err := filepath.EvalSymlinks(dir)
		if err == nil {
			for i := len(missing) - 1; i >= 0; i-- {
				real = filepath.Join(real, missing[i])
			}
			return real, nil
		}
		if !errors.Is(err, fs.ErrNotExist) {
			return "", err
		}
		parent := filepath.Dir(dir)
		if parent == dir {
			return "", err
		}
		missing = append(missing, filepath.Base(dir))
		dir = parent
	}
}

// readConfig reads one mcp.json. A project file must be missing or a regular
// file; personal files may be any readable path.
func readConfig(path string, project bool) (configFile, error) {
	cfg := configFile{doc: map[string]json.RawMessage{}, Servers: map[string]json.RawMessage{}}
	read := jsonx.ReadFile
	if project {
		read = jsonx.ReadRegularFile
	}
	data, exists, err := read(path, 4<<20)
	if err != nil {
		return cfg, err
	}
	if !exists {
		return cfg, nil
	}
	if err := json.Unmarshal(data, &cfg.doc); err != nil {
		return cfg, fmt.Errorf("%s: %w", path, err)
	}
	if cfg.doc == nil {
		cfg.doc = map[string]json.RawMessage{}
	}
	if raw, ok := cfg.doc["mcpServers"]; ok {
		if err := json.Unmarshal(raw, &cfg.Servers); err != nil {
			return cfg, fmt.Errorf("%s: %w", path, err)
		}
	}
	if cfg.Servers == nil {
		cfg.Servers = map[string]json.RawMessage{}
	}
	return cfg, nil
}

// writeConfig replaces one mcp.json. Entries can hold tokens in env or
// headers, so the file is always private.
func writeConfig(path string, project bool, cfg configFile) error {
	if !project {
		path = atomicfile.Resolve(path)
		if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
			return err
		}
	}
	servers, err := json.Marshal(cfg.Servers)
	if err != nil {
		return err
	}
	if cfg.doc == nil {
		cfg.doc = map[string]json.RawMessage{}
	}
	cfg.doc["mcpServers"] = servers
	data, err := json.MarshalIndent(cfg.doc, "", "  ")
	if err != nil {
		return err
	}
	data = append(data, '\n')
	return atomicfile.WriteFile(path, data, 0o600)
}

func serverFrom(name, source string, raw json.RawMessage, base *Server) Server {
	out := Server{Name: name, Source: source, Enabled: true}
	if base != nil {
		out = *base
		out.Source = source
	}
	var e entry
	if err := json.Unmarshal(raw, &e); err != nil {
		out.Description = "invalid entry"
		return out
	}
	if e.Command != "" {
		out.Kind = "stdio"
		out.Command = e.Command
		out.Args = e.Args
		out.URL = ""
	} else if e.URL != "" {
		out.Kind = "http"
		out.URL = e.URL
		out.Command = ""
		out.Args = nil
	} else if e.Type != "" {
		out.Kind = e.Type
	}
	if e.Description != "" {
		out.Description = e.Description
	}
	if e.Exposure != "" {
		out.Exposure = e.Exposure
	}
	if e.Enabled != nil {
		out.Enabled = *e.Enabled
	}
	return out
}

func validName(name string) bool {
	if name == "" {
		return false
	}
	for _, r := range name {
		if (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9') || r == '_' || r == '-' {
			continue
		}
		return false
	}
	return true
}
