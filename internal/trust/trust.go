// Package trust decides whether project-local pi resources may load. It reads
// pi's trust store, never writes it; the app keeps its own decision.
package trust

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"

	"brandy-agent/internal/profile"
	"brandy-agent/internal/settings"
	"brandy-agent/internal/workspace"
)

// Info is the trust state shown to the user.
type Info struct {
	Path          string   `json:"path"`
	RequiresTrust bool     `json:"requiresTrust"`
	Resources     []string `json:"resources"`
	Decision      string   `json:"decision"` // trusted | untrusted | undecided
	Source        string   `json:"source"`   // app | pi | none
	Effective     bool     `json:"effective"`
	// Changed reports a trusted project whose resources differ from the ones
	// the user approved. Its decision is undecided until the user reviews it.
	Changed      bool   `json:"changed"`
	DefaultTrust string `json:"defaultTrust,omitempty"`
	// GitAllowed reports that brandy may run Git here: the user trusted this
	// folder in brandy, or pi's trust.json approves it or an ancestor, and
	// the approved resources are unchanged. A folder treated as trusted only
	// because it has no pi resources does not qualify; Effective and
	// Decision keep their pi-resource meaning.
	GitAllowed bool `json:"gitAllowed"`
	// GitRoot is the repository that contains the folder, found without
	// running git. Empty when there is none.
	GitRoot string `json:"gitRoot,omitempty"`
	// GitCommonDir is the repository's shared Git directory, which holds its
	// configuration and hooks, when it lies outside GitRoot (a linked
	// worktree or a submodule). Empty otherwise.
	GitCommonDir string `json:"gitCommonDir,omitempty"`
}

var resourcePaths = []string{
	".pi/settings.json",
	".pi/mcp.json",
	".pi/extensions",
	".pi/skills",
	".pi/prompts",
	".pi/themes",
	".pi/SYSTEM.md",
	".pi/APPEND_SYSTEM.md",
	"SYSTEM.md",
	"APPEND_SYSTEM.md",
	".agents/skills",
}

// Key returns the canonical workspace path that keys stored decisions.
func Key(path string) string {
	abs, err := filepath.Abs(path)
	if err != nil {
		abs = path
	}
	return workspace.Canonical(abs)
}

// Inspect computes the effective trust for workspace from stored settings
// without writing anything. An app or pi approval that has no snapshot yet
// is reported as trusted; Resolve records its snapshot.
func Inspect(workspace, agentDir string, cfg settings.Settings) Info {
	info, _ := inspect(workspace, agentDir, cfg)
	return info
}

// Resolve computes the effective trust for workspace and records the
// resource snapshot of an approval that has none: a decision saved before
// snapshots existed, or a pi trust record seen for the first time. Later
// changes to those resources then need a new review. store may be nil.
func Resolve(store *settings.Store, workspace, agentDir string) (Info, error) {
	if store == nil {
		return Inspect(workspace, agentDir, settings.Settings{}), nil
	}
	info, adopt := inspect(workspace, agentDir, store.Snapshot())
	// A settings file that failed to load is not overwritten implicitly.
	if adopt == "" || store.LoadError() != nil {
		return info, nil
	}
	err := store.Update(func(c *settings.Settings) error {
		// Another writer may have decided in between; keep its decision.
		if d, ok := c.Trust[info.Path]; ok && d != settings.TrustTrusted {
			return nil
		}
		if c.TrustSnapshots[info.Path] != "" {
			return nil
		}
		if c.Trust == nil {
			c.Trust = map[string]settings.TrustDecision{}
		}
		if c.TrustSnapshots == nil {
			c.TrustSnapshots = map[string]string{}
		}
		c.Trust[info.Path] = settings.TrustTrusted
		c.TrustSnapshots[info.Path] = adopt
		return nil
	})
	if err != nil {
		return Info{}, fmt.Errorf("save project trust: %w", err)
	}
	return Inspect(workspace, agentDir, store.Snapshot()), nil
}

// Decide stores the app's decision for workspace. Trusting records the
// fingerprint of the resources present now; any other decision clears it.
func Decide(store *settings.Store, workspace, agentDir string, d settings.TrustDecision) (Info, error) {
	key := Key(workspace)
	var snapshot string
	if d == settings.TrustTrusted {
		snapshot = Fingerprint(key, resources(key))
	}
	if err := store.Update(func(c *settings.Settings) error {
		if c.Trust == nil {
			c.Trust = map[string]settings.TrustDecision{}
		}
		if c.TrustSnapshots == nil {
			c.TrustSnapshots = map[string]string{}
		}
		delete(c.TrustSnapshots, key)
		switch d {
		case settings.TrustUnknown:
			delete(c.Trust, key)
		case settings.TrustTrusted:
			c.Trust[key] = d
			c.TrustSnapshots[key] = snapshot
		default:
			c.Trust[key] = d
		}
		return nil
	}); err != nil {
		return Info{}, err
	}
	return Inspect(key, agentDir, store.Snapshot()), nil
}

// AfterAppWrite runs write, which changes one of the workspace's own
// trust-requiring files on the user's request in brandy, and keeps an
// approval current so brandy's own edit does not ask for a review. A project
// whose resources had already changed since the approval stays in review.
func AfterAppWrite(store *settings.Store, workspace string, write func() error) error {
	if store == nil {
		return write()
	}
	key := Key(workspace)
	before := store.Snapshot()
	current := before.TrustSnapshots[key] != "" && before.Trust[key] == settings.TrustTrusted &&
		Fingerprint(key, resources(key)) == before.TrustSnapshots[key]
	if err := write(); err != nil {
		return err
	}
	if !current {
		return nil
	}
	next := Fingerprint(key, resources(key))
	return store.Update(func(c *settings.Settings) error {
		if c.Trust[key] != settings.TrustTrusted || c.TrustSnapshots[key] != before.TrustSnapshots[key] {
			return nil
		}
		c.TrustSnapshots[key] = next
		return nil
	})
}

// inspect returns the trust state and, for an approval without a snapshot,
// the fingerprint Resolve should record.
func inspect(ws, agentDir string, cfg settings.Settings) (Info, string) {
	abs := Key(ws)
	info := Info{Path: abs, Resources: resources(abs)}
	info.RequiresTrust = len(info.Resources) > 0
	if repo, ok := workspace.FindGitRepo(abs); ok {
		info.GitRoot = repo.Root
		if !within(repo.Root, repo.CommonDir) {
			info.GitCommonDir = repo.CommonDir
		}
	}
	d := explicit(abs, agentDir, cfg, info.Resources)
	info.GitAllowed = d.decision == "trusted" && !d.changed
	if !info.RequiresTrust {
		// pi has nothing to load, so pi resources count as trusted whatever
		// the user decided. Nothing is adopted for such a folder.
		info.Decision = "trusted"
		info.Source = "none"
		info.Effective = true
		return info, ""
	}
	info.Decision = d.decision
	info.Source = d.source
	info.Changed = d.changed
	info.Effective = d.decision == "trusted"
	if d.decision == "undecided" {
		info.DefaultTrust = readDefaultTrust(filepath.Join(agentDir, "settings.json"))
	}
	return info, d.adopt
}

// explicitDecision is what the user decided for a folder, in brandy or in pi.
type explicitDecision struct {
	decision string // trusted | untrusted | undecided
	source   string // app | pi | none
	// changed reports an app approval whose resources no longer match its
	// snapshot; decision is then undecided.
	changed bool
	// adopt is the fingerprint to record for an approval that has none.
	adopt string
}

// explicit evaluates the app decision with its snapshot, then pi's
// nearest-ancestor decision, whatever resources the folder has.
func explicit(abs, agentDir string, cfg settings.Settings, res []string) explicitDecision {
	if d, ok := cfg.Trust[abs]; ok && d != settings.TrustUnknown {
		if d != settings.TrustTrusted {
			return explicitDecision{decision: string(d), source: "app"}
		}
		current := Fingerprint(abs, res)
		switch cfg.TrustSnapshots[abs] {
		case current:
			return explicitDecision{decision: "trusted", source: "app"}
		case "":
			return explicitDecision{decision: "trusted", source: "app", adopt: current}
		default:
			return explicitDecision{decision: "undecided", source: "app", changed: true}
		}
	}
	// pi's nearest-ancestor decision is read-only input.
	if decision, ok := piDecision(abs, filepath.Join(agentDir, "trust.json")); ok {
		if !decision {
			return explicitDecision{decision: "untrusted", source: "pi"}
		}
		return explicitDecision{decision: "trusted", source: "pi", adopt: Fingerprint(abs, res)}
	}
	return explicitDecision{decision: "undecided", source: "none"}
}

// Trusted reports whether pi loads workspace's project resources. store holds
// the app's decisions; nil means none are recorded.
func Trusted(workspace, agentDir string, store *settings.Store) bool {
	var cfg settings.Settings
	if store != nil {
		cfg = store.Snapshot()
	}
	return Inspect(workspace, agentDir, cfg).Effective
}

// GitAllowed reports whether brandy may run Git for workspace. It is
// read-only: it never adopts or writes a snapshot. A nil store allows nothing.
func GitAllowed(workspace, agentDir string, store *settings.Store) bool {
	if store == nil {
		return false
	}
	return Inspect(workspace, agentDir, store.Snapshot()).GitAllowed
}

// InheritWorktree gives a worktree that brandy just created at to the Git
// trust of the source project from. It records the source's approved
// snapshot rather than fingerprinting the new checkout, so a worktree whose
// pi resources differ from what the user approved opens as Changed and asks
// for a review. It never overwrites a decision already stored for the new
// path, and does nothing unless the source is GitAllowed.
func InheritWorktree(store *settings.Store, from, to, agentDir string) error {
	if store == nil {
		return nil
	}
	if err := store.LoadError(); err != nil {
		return fmt.Errorf("settings could not be read: %w", err)
	}
	src, dst := Key(from), Key(to)
	if !Inspect(src, agentDir, store.Snapshot()).GitAllowed {
		return nil
	}
	// GitAllowed means the source's stored snapshot, if any, equals its
	// current fingerprint; a legacy app approval or a pi approval has no
	// snapshot yet, and the current fingerprint is what Resolve would adopt.
	snap := Fingerprint(src, resources(src))
	return store.Update(func(c *settings.Settings) error {
		if d, ok := c.Trust[dst]; ok && d != settings.TrustUnknown {
			return nil
		}
		if c.Trust == nil {
			c.Trust = map[string]settings.TrustDecision{}
		}
		if c.TrustSnapshots == nil {
			c.TrustSnapshots = map[string]string{}
		}
		c.Trust[dst] = settings.TrustTrusted
		c.TrustSnapshots[dst] = snap
		return nil
	})
}

// within reports whether target is root or below it.
func within(root, target string) bool {
	rel, err := filepath.Rel(root, target)
	if err != nil {
		return false
	}
	return rel == "." || (rel != ".." && !strings.HasPrefix(rel, ".."+string(filepath.Separator)))
}

func resources(dir string) []string {
	home, _ := os.UserHomeDir()
	userSkills := ""
	if home != "" {
		userSkills = filepath.Clean(filepath.Join(home, ".agents", "skills"))
	}
	var out []string
	for _, rel := range resourcePaths {
		path := filepath.Join(dir, rel)
		if rel == ".agents/skills" && filepath.Clean(path) == userSkills {
			continue
		}
		if present(path) {
			out = append(out, rel)
		}
	}
	// pi also gates .agents/skills from any ancestor directory.
	for current := filepath.Dir(dir); ; current = filepath.Dir(current) {
		skills := filepath.Clean(filepath.Join(current, ".agents", "skills"))
		if skills != userSkills && present(skills) {
			out = append(out, skills)
		}
		parent := filepath.Dir(current)
		if parent == current {
			break
		}
	}
	// brandy's own project companions: the nearest .brandy-agent/agents.
	if agents := ProjectAgentsDir(dir); agents != "" && present(agents) {
		if agents == filepath.Join(dir, projectAgentsRel) {
			out = append(out, filepath.ToSlash(projectAgentsRel))
		} else {
			out = append(out, agents)
		}
	}
	sort.Strings(out)
	return out
}

// projectAgentsRel is where a project keeps brandy companion files.
var projectAgentsRel = filepath.Join(profile.DirName, "agents")

// ProjectAgentsDir returns the canonical path of the nearest
// .brandy-agent/agents directory at or above dir, or "" when there is none.
// Only the nearest one counts; ancestors above it are not merged. A
// .brandy-agent directory that is brandy's own profile root (in the home
// directory) is never treated as a project.
func ProjectAgentsDir(dir string) string {
	root := ""
	if home, err := os.UserHomeDir(); err == nil && home != "" {
		root = workspace.Canonical(filepath.Join(home, profile.DirName))
	}
	for current := filepath.Clean(dir); ; {
		base := filepath.Join(current, profile.DirName)
		candidate := filepath.Join(current, projectAgentsRel)
		if info, err := os.Stat(candidate); err == nil && info.IsDir() && workspace.Canonical(base) != root {
			return workspace.Canonical(candidate)
		}
		parent := filepath.Dir(current)
		if parent == current {
			return ""
		}
		current = parent
	}
}

// present reports a resource that would actually load. An empty directory
// has nothing for pi to load, so it does not need a decision.
func present(path string) bool {
	info, err := os.Stat(path)
	if err != nil {
		return false
	}
	if !info.IsDir() {
		return true
	}
	entries, err := os.ReadDir(path)
	return err == nil && len(entries) > 0
}

func piDecision(workspace, trustFile string) (bool, bool) {
	data, err := os.ReadFile(trustFile)
	if err != nil {
		return false, false
	}
	var store map[string]any
	if json.Unmarshal(data, &store) != nil {
		return false, false
	}
	current, err := filepath.Abs(workspace)
	if err != nil {
		return false, false
	}
	for {
		for key, raw := range store {
			if filepath.Clean(key) != filepath.Clean(current) {
				continue
			}
			if v, ok := raw.(bool); ok {
				return v, true
			}
			if raw == nil {
				return false, true
			}
		}
		parent := filepath.Dir(current)
		if parent == current {
			return false, false
		}
		current = parent
	}
}

func readDefaultTrust(path string) string {
	data, err := os.ReadFile(path)
	if err != nil {
		return ""
	}
	var cfg struct {
		DefaultProjectTrust string `json:"defaultProjectTrust"`
	}
	if json.Unmarshal(data, &cfg) != nil {
		return ""
	}
	return strings.TrimSpace(cfg.DefaultProjectTrust)
}
