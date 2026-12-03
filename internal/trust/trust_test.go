package trust

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"brandy-agent/internal/settings"
)

func TestInspectResourcesAndAppDecision(t *testing.T) {
	dir := t.TempDir()
	if err := os.MkdirAll(filepath.Join(dir, ".pi", "extensions"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, ".pi", "extensions", "x.ts"), []byte("x"), 0o600); err != nil {
		t.Fatal(err)
	}
	info := Inspect(dir, t.TempDir(), settings.Settings{Trust: map[string]settings.TrustDecision{dir: settings.TrustTrusted}})
	if !info.RequiresTrust || info.Source != "app" || !info.Effective {
		t.Fatalf("unexpected: %+v", info)
	}
	info = Inspect(dir, t.TempDir(), settings.Settings{Trust: map[string]settings.TrustDecision{dir: settings.TrustUntrusted}})
	if info.Effective || info.Decision != "untrusted" {
		t.Fatalf("unexpected: %+v", info)
	}
}

func TestInspectHonorsPiAncestor(t *testing.T) {
	root := t.TempDir()
	project := filepath.Join(root, "project")
	sub := filepath.Join(project, "sub")
	if err := os.MkdirAll(sub, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(sub, "SYSTEM.md"), []byte("x"), 0o600); err != nil {
		t.Fatal(err)
	}
	agent := t.TempDir()
	trustFile := filepath.Join(agent, "trust.json")
	if err := os.WriteFile(trustFile, []byte(`{"`+project+`":true}`), 0o600); err != nil {
		t.Fatal(err)
	}
	info := Inspect(sub, agent, settings.Settings{})
	if info.Source != "pi" || !info.Effective {
		t.Fatalf("unexpected: %+v", info)
	}
}

func TestInspectRequiresTrustForAncestorSkills(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	root := t.TempDir()
	if err := os.MkdirAll(filepath.Join(root, ".agents", "skills", "example"), 0o755); err != nil {
		t.Fatal(err)
	}
	sub := filepath.Join(root, "packages", "app")
	if err := os.MkdirAll(sub, 0o755); err != nil {
		t.Fatal(err)
	}
	info := Inspect(sub, t.TempDir(), settings.Settings{})
	if !info.RequiresTrust {
		t.Fatalf("ancestor skills must require trust: %+v", info)
	}
	found := false
	for _, resource := range info.Resources {
		if strings.Contains(resource, ".agents/skills") {
			found = true
		}
	}
	if !found {
		t.Fatalf("resources = %v", info.Resources)
	}
}

func TestInspectIgnoresUserSkillsAtHome(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	if err := os.MkdirAll(filepath.Join(home, ".agents", "skills", "example"), 0o755); err != nil {
		t.Fatal(err)
	}
	info := Inspect(home, t.TempDir(), settings.Settings{})
	if info.RequiresTrust {
		t.Fatalf("the user's own skills are global: %+v", info)
	}
}

func TestProjectAgentsDirectoryIsAResource(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	project := realTempDir(t)
	agents := filepath.Join(project, ".brandy-agent", "agents")
	if err := os.MkdirAll(agents, 0o755); err != nil {
		t.Fatal(err)
	}
	// An empty directory loads nothing and needs no decision, but it is
	// still the nearest one.
	if info := Inspect(project, t.TempDir(), settings.Settings{}); info.RequiresTrust {
		t.Fatalf("an empty agents directory must not require trust: %+v", info)
	}
	if got := ProjectAgentsDir(project); got != agents {
		t.Fatalf("ProjectAgentsDir = %q, want %q", got, agents)
	}
	if err := os.WriteFile(filepath.Join(agents, "a.md"), []byte("x"), 0o600); err != nil {
		t.Fatal(err)
	}
	info := Inspect(project, t.TempDir(), settings.Settings{})
	if !info.RequiresTrust || len(info.Resources) != 1 || info.Resources[0] != ".brandy-agent/agents" {
		t.Fatalf("resources = %v", info.Resources)
	}
	// A subdirectory uses the nearest ancestor's directory, by absolute path.
	sub := filepath.Join(project, "packages", "app")
	if err := os.MkdirAll(sub, 0o755); err != nil {
		t.Fatal(err)
	}
	info = Inspect(sub, t.TempDir(), settings.Settings{})
	if len(info.Resources) != 1 || info.Resources[0] != agents {
		t.Fatalf("ancestor resources = %v", info.Resources)
	}
	// A nearer directory wins and ancestors are not merged.
	nearer := filepath.Join(sub, ".brandy-agent", "agents")
	if err := os.MkdirAll(nearer, 0o755); err != nil {
		t.Fatal(err)
	}
	if got := ProjectAgentsDir(sub); got != nearer {
		t.Fatalf("nearest = %q, want %q", got, nearer)
	}
	if info := Inspect(sub, t.TempDir(), settings.Settings{}); info.RequiresTrust {
		t.Fatalf("only the nearest (empty) directory counts: %+v", info)
	}
}

func TestProfileRootIsNotAProject(t *testing.T) {
	home := realTempDir(t)
	t.Setenv("HOME", home)
	agents := filepath.Join(home, ".brandy-agent", "agents")
	if err := os.MkdirAll(agents, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(agents, "a.md"), []byte("x"), 0o600); err != nil {
		t.Fatal(err)
	}
	work := filepath.Join(home, "work")
	if err := os.MkdirAll(work, 0o755); err != nil {
		t.Fatal(err)
	}
	if got := ProjectAgentsDir(work); got != "" {
		t.Fatalf("the profile root was read as a project: %q", got)
	}
	if info := Inspect(home, t.TempDir(), settings.Settings{}); info.RequiresTrust {
		t.Fatalf("the profile root must not require trust: %+v", info)
	}
}

func TestProjectsWithoutAgentsKeepTheirSnapshot(t *testing.T) {
	t.Setenv("HOME", t.TempDir())
	project := t.TempDir()
	if err := os.MkdirAll(filepath.Join(project, ".pi", "skills", "s"), 0o755); err != nil {
		t.Fatal(err)
	}
	// The fingerprint of a project without .brandy-agent/agents is the same
	// as before the resource existed, so trusted projects stay trusted.
	want := Fingerprint(project, []string{".pi/skills"})
	if got := Fingerprint(project, resources(project)); got != want {
		t.Fatalf("fingerprint changed: %s != %s", got, want)
	}
}

// realTempDir returns a temporary directory without symbolic links (macOS
// puts them under /var, a link to /private/var).
func realTempDir(t *testing.T) string {
	t.Helper()
	dir, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	return dir
}
