package profile

import (
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"testing"
)

func write(t *testing.T, path, content string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(content), 0600); err != nil {
		t.Fatal(err)
	}
}

func read(t *testing.T, path string) string {
	t.Helper()
	b, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}

func TestInitializeStartsFreshWithoutImportingProfiles(t *testing.T) {
	home := t.TempDir()
	oldFiles := map[string]string{
		".pis/settings.json":           `{"theme":"light"}`,
		".pis/agent/auth.json":         `{"provider":"example"}`,
		".pis/sessions/old.jsonl":      "old app session",
		".pi/agent/AGENTS.md":          "terminal instructions",
		".pi/agent/sessions/old.jsonl": "terminal session",
	}
	for path, contents := range oldFiles {
		write(t, filepath.Join(home, filepath.FromSlash(path)), contents)
	}
	p, err := Initialize(home)
	if err != nil {
		t.Fatal(err)
	}
	root := filepath.Join(home, ".brandy-agent")
	if p != (Paths{Root: root, Agent: filepath.Join(root, "agent"), Sessions: filepath.Join(root, "sessions")}) {
		t.Fatalf("unexpected profile: %+v", p)
	}
	if _, err := os.Stat(filepath.Join(root, "settings.json")); !errors.Is(err, fs.ErrNotExist) {
		t.Fatalf("initialization populated settings: %v", err)
	}
	for _, dir := range []string{p.Agent, p.Sessions, filepath.Join(root, "extensions")} {
		entries, err := os.ReadDir(dir)
		if err != nil || len(entries) != 0 {
			t.Fatalf("expected empty private directory %q: %v (%v)", dir, entries, err)
		}
	}
	for path, want := range oldFiles {
		if got := read(t, filepath.Join(home, filepath.FromSlash(path))); got != want {
			t.Errorf("old profile file changed: %s", path)
		}
	}
}

func TestNewProfileReplacesInheritedPiPaths(t *testing.T) {
	home := t.TempDir()
	t.Setenv("PI_CODING_AGENT_DIR", filepath.Join(home, ".pi", "agent"))
	t.Setenv("PI_CODING_AGENT_SESSION_DIR", filepath.Join(home, ".pi", "agent", "sessions"))
	p, err := Initialize(home)
	if err != nil {
		t.Fatal(err)
	}
	if err := p.Apply(); err != nil {
		t.Fatal(err)
	}
	if os.Getenv("PI_CODING_AGENT_DIR") != p.Agent || os.Getenv("PI_CODING_AGENT_SESSION_DIR") != p.Sessions {
		t.Fatal("isolated profile not inherited by pi commands")
	}
	if _, err := os.Stat(filepath.Join(p.Root, "settings.json")); !errors.Is(err, fs.ErrNotExist) {
		t.Fatalf("unexpected settings after fresh startup: %v", err)
	}
}

func TestInitializeRejectsLinkedDirectories(t *testing.T) {
	for _, name := range []string{"agent", "sessions", "extensions"} {
		t.Run(name, func(t *testing.T) {
			home, terminal := t.TempDir(), t.TempDir()
			root := filepath.Join(home, DirName)
			if err := os.Mkdir(root, 0700); err != nil {
				t.Fatal(err)
			}
			if err := os.Symlink(terminal, filepath.Join(root, name)); err != nil {
				t.Skipf("cannot create fixture symbolic link: %v", err)
			}
			if _, err := Initialize(home); err == nil {
				t.Fatal("accepted a profile linked to an external directory")
			}
		})
	}
}

func TestInitializeKeepsCurrentSettings(t *testing.T) {
	home := t.TempDir()
	settingsPath := filepath.Join(home, DirName, "settings.json")
	const data = `{"theme":"dark"}`
	write(t, settingsPath, data)
	if _, err := Initialize(home); err != nil {
		t.Fatal(err)
	}
	if got := read(t, settingsPath); got != data {
		t.Fatalf("existing settings changed: %s", got)
	}
}

func TestInitializeRejectsLinkedSettings(t *testing.T) {
	home := t.TempDir()
	root := filepath.Join(home, DirName)
	if err := os.Mkdir(root, 0700); err != nil {
		t.Fatal(err)
	}
	old := filepath.Join(home, ".pis", "settings.json")
	write(t, old, `{"theme":"light"}`)
	if err := os.Symlink(old, filepath.Join(root, "settings.json")); err != nil {
		t.Skipf("cannot create fixture symbolic link: %v", err)
	}
	if _, err := Initialize(home); err == nil {
		t.Fatal("accepted a settings file linked to another profile")
	}
}

func TestInitializeRejectsUnwritableSessionRoot(t *testing.T) {
	home := t.TempDir()
	dir := filepath.Join(home, DirName, "sessions")
	if err := os.MkdirAll(dir, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(dir, 0500); err != nil {
		t.Skipf("test needs a read-only directory: %v", err)
	}
	t.Cleanup(func() { _ = os.Chmod(dir, 0700) })
	if f, err := os.CreateTemp(dir, ".fixture-*"); err == nil {
		_ = f.Close()
		_ = os.Remove(f.Name())
		t.Skip("this platform or account can write to an otherwise read-only directory")
	}
	if _, err := Initialize(home); err == nil {
		t.Fatal("started with an unwritable session directory")
	}
	if _, err := os.Stat(filepath.Join(home, DirName, "settings.json")); !errors.Is(err, fs.ErrNotExist) {
		t.Fatalf("initialization failure wrote settings: %v", err)
	}
}
