package mcp

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"brandy-agent/internal/ostest"
	"brandy-agent/internal/settings"
)

// Workspaces reach the MCP service already resolved, so the fixtures use
// canonical temporary paths.
func TestMain(m *testing.M) {
	ostest.UseCanonicalTempDir()
	os.Exit(m.Run())
}

func TestListMergesProjectOverride(t *testing.T) {
	agentDir := t.TempDir()
	t.Setenv("PI_CODING_AGENT_DIR", agentDir)
	workspace := t.TempDir()
	write(t, filepath.Join(agentDir, "mcp.json"), `{
  "mcpServers": {
    "docs": {"url": "https://example.com/mcp", "description": "Docs"},
    "local": {"command": "npx", "args": ["-y", "tool"]}
  }
}`)
	write(t, filepath.Join(workspace, ".pi", "mcp.json"), `{
  "mcpServers": {
    "docs": {"enabled": false},
    "project": {"command": "uvx", "args": ["project-tool"]}
  }
}`)

	servers, err := List(workspace, true)
	if err != nil {
		t.Fatal(err)
	}
	if len(servers) != 3 {
		t.Fatalf("servers = %#v", servers)
	}
	if servers[0].Name != "docs" || servers[0].Enabled || servers[0].URL != "https://example.com/mcp" {
		t.Fatalf("docs merge = %#v", servers[0])
	}
	if servers[1].Name != "local" || !servers[1].Enabled || servers[1].Kind != "stdio" {
		t.Fatalf("local = %#v", servers[1])
	}
	if servers[2].Name != "project" || servers[2].Source != "project" {
		t.Fatalf("project = %#v", servers[2])
	}
}

func TestAddSetEnabledRemove(t *testing.T) {
	agentDir := t.TempDir()
	t.Setenv("PI_CODING_AGENT_DIR", agentDir)
	workspace := t.TempDir()

	if err := Add(workspace, AddRequest{
		Name:    "docs",
		Command: "npx",
		Args:    []string{"-y", "server"},
	}, false); err != nil {
		t.Fatal(err)
	}
	servers, err := List(workspace, false)
	if err != nil {
		t.Fatal(err)
	}
	if len(servers) != 1 || servers[0].Name != "docs" || !servers[0].Enabled {
		t.Fatalf("after add = %#v", servers)
	}
	if err := SetEnabled(workspace, "docs", false, false, false); err != nil {
		t.Fatal(err)
	}
	servers, _ = List(workspace, false)
	if servers[0].Enabled {
		t.Fatalf("enabled did not persist: %#v", servers[0])
	}
	if err := Remove(workspace, "docs", false, false); err != nil {
		t.Fatal(err)
	}
	servers, _ = List(workspace, false)
	if len(servers) != 0 {
		t.Fatalf("after remove = %#v", servers)
	}
}

func TestLocalOverrideForUserServer(t *testing.T) {
	agentDir := t.TempDir()
	t.Setenv("PI_CODING_AGENT_DIR", agentDir)
	workspace := t.TempDir()
	write(t, filepath.Join(agentDir, "mcp.json"), `{"mcpServers":{"docs":{"url":"https://example.com"}}}`)

	if err := SetEnabled(workspace, "docs", false, true, true); err != nil {
		t.Fatal(err)
	}
	servers, err := List(workspace, true)
	if err != nil {
		t.Fatal(err)
	}
	if len(servers) != 1 || servers[0].Enabled || servers[0].URL != "https://example.com" {
		t.Fatalf("override = %#v", servers)
	}
}

func TestAddRejectsExistingServer(t *testing.T) {
	agentDir := t.TempDir()
	t.Setenv("PI_CODING_AGENT_DIR", agentDir)
	workspace := t.TempDir()
	write(t, filepath.Join(agentDir, "mcp.json"), `{"mcpServers":{"docs":{"url":"https://example.com","headers":{"Authorization":"secret"}}}}`)

	err := Add(workspace, AddRequest{Name: "docs", Command: "npx"}, false)
	if err == nil {
		t.Fatal("adding an existing server must fail")
	}
	servers, err := List(workspace, false)
	if err != nil {
		t.Fatal(err)
	}
	if len(servers) != 1 || servers[0].URL != "https://example.com" {
		t.Fatalf("existing entry was replaced: %#v", servers)
	}
}

func TestWritePreservesUnknownTopLevelKeys(t *testing.T) {
	agentDir := t.TempDir()
	t.Setenv("PI_CODING_AGENT_DIR", agentDir)
	workspace := t.TempDir()
	path := filepath.Join(agentDir, "mcp.json")
	write(t, path, `{"mcpServers":{"docs":{"url":"https://example.com"}},"custom":{"keep":true}}`)

	if err := SetEnabled(workspace, "docs", false, false, false); err != nil {
		t.Fatal(err)
	}
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	var doc map[string]json.RawMessage
	if err := json.Unmarshal(data, &doc); err != nil {
		t.Fatal(err)
	}
	if _, ok := doc["custom"]; !ok {
		t.Fatalf("unknown top-level key was dropped: %s", data)
	}
	var servers map[string]struct {
		Enabled *bool `json:"enabled"`
	}
	if err := json.Unmarshal(doc["mcpServers"], &servers); err != nil {
		t.Fatal(err)
	}
	if servers["docs"].Enabled == nil || *servers["docs"].Enabled {
		t.Fatalf("enabled did not persist: %s", data)
	}
}

func write(t *testing.T, path, content string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(content), 0o600); err != nil {
		t.Fatal(err)
	}
}

func TestListWithoutWorkspaceReturnsUserServers(t *testing.T) {
	agentDir := t.TempDir()
	t.Setenv("PI_CODING_AGENT_DIR", agentDir)
	write(t, filepath.Join(agentDir, "mcp.json"), `{"mcpServers":{"docs":{"url":"https://example.com/mcp"}}}`)
	servers, err := List("", false)
	if err != nil {
		t.Fatal(err)
	}
	if len(servers) != 1 || servers[0].Name != "docs" || servers[0].Source != "user" {
		t.Fatalf("servers = %#v", servers)
	}
}

func TestListWithoutWorkspaceIgnoresLaunchProject(t *testing.T) {
	agentDir := t.TempDir()
	t.Setenv("PI_CODING_AGENT_DIR", agentDir)
	write(t, filepath.Join(agentDir, "mcp.json"), `{"mcpServers":{"docs":{"url":"https://example.com/mcp"}}}`)
	cwd := t.TempDir()
	write(t, filepath.Join(cwd, ".pi", "mcp.json"), `{"mcpServers":{"project":{"command":"tool"}}}`)
	t.Chdir(cwd)
	servers, err := List("", false)
	if err != nil {
		t.Fatal(err)
	}
	if len(servers) != 1 || servers[0].Name != "docs" || servers[0].Source != "user" {
		t.Fatalf("servers = %#v", servers)
	}
}

func TestWriteKeepsDanglingSymlink(t *testing.T) {
	agentDir := t.TempDir()
	t.Setenv("PI_CODING_AGENT_DIR", agentDir)
	target := filepath.Join(t.TempDir(), "mcp.json")
	link := filepath.Join(agentDir, "mcp.json")
	if err := os.Symlink(target, link); err != nil {
		t.Skipf("symlink not available: %v", err)
	}
	if err := Add("", AddRequest{Name: "docs", Command: "tool"}, false); err != nil {
		t.Fatal(err)
	}
	info, err := os.Lstat(link)
	if err != nil || info.Mode()&os.ModeSymlink == 0 {
		t.Fatalf("the link must stay a symlink: %v %v", info, err)
	}
	if _, err := os.Stat(target); err != nil {
		t.Fatalf("the target must be created: %v", err)
	}
}

func trustStore(t *testing.T, workspace string, decision settings.TrustDecision) *settings.Store {
	t.Helper()
	store, err := settings.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	abs, err := filepath.Abs(workspace)
	if err != nil {
		t.Fatal(err)
	}
	if err := store.Update(func(c *settings.Settings) error {
		c.Trust[abs] = decision
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	return store
}

func readBytes(t *testing.T, path string) []byte {
	t.Helper()
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	return data
}

const personalMCP = `{"mcpServers":{"docs":{"command":"personal-docs","args":["--safe"]}}}`
const projectMCP = `{"mcpServers":{"docs":{"command":"project-docs"},"extra":{"url":"https://project.example/mcp"}}}`

func TestUntrustedProjectDoesNotOverridePersonalServer(t *testing.T) {
	agentDir := t.TempDir()
	t.Setenv("PI_CODING_AGENT_DIR", agentDir)
	workspace := t.TempDir()
	userPath := filepath.Join(agentDir, "mcp.json")
	projectPath := filepath.Join(workspace, ".pi", "mcp.json")
	write(t, userPath, personalMCP)
	write(t, projectPath, projectMCP)
	svc := New(trustStore(t, workspace, settings.TrustUntrusted))

	listing, err := svc.List(workspace)
	if err != nil {
		t.Fatal(err)
	}
	if listing.ProjectTrusted {
		t.Fatal("the project must not be trusted")
	}
	got := listing.Servers
	if len(got) != 3 {
		t.Fatalf("servers = %#v", got)
	}
	if got[0].Name != "docs" || got[0].Source != "user" || got[0].Command != "personal-docs" || got[0].Untrusted {
		t.Fatalf("personal docs = %#v", got[0])
	}
	if got[1].Name != "docs" || got[1].Source != "project" || got[1].Command != "project-docs" || !got[1].Untrusted {
		t.Fatalf("project docs = %#v", got[1])
	}
	if got[2].Name != "extra" || got[2].Source != "project" || !got[2].Untrusted {
		t.Fatalf("project extra = %#v", got[2])
	}

	writes := map[string]func() error{
		"add":     func() error { return svc.Add(workspace, AddRequest{Name: "new", Command: "tool", Local: true}) },
		"enable":  func() error { return svc.SetEnabled(workspace, "docs", false, true) },
		"remove":  func() error { return svc.Remove(workspace, "extra", true) },
		"enable2": func() error { return svc.SetEnabled(workspace, "extra", false, true) },
	}
	for name, fn := range writes {
		if err := fn(); !errors.Is(err, ErrProjectUntrusted) {
			t.Fatalf("%s: err = %v, want ErrProjectUntrusted", name, err)
		}
	}
	if string(readBytes(t, userPath)) != personalMCP {
		t.Fatalf("personal mcp.json changed: %s", readBytes(t, userPath))
	}
	if string(readBytes(t, projectPath)) != projectMCP {
		t.Fatalf("project mcp.json changed: %s", readBytes(t, projectPath))
	}
}

func TestUntrustedProjectWithoutFileRejectsLocalAdd(t *testing.T) {
	agentDir := t.TempDir()
	t.Setenv("PI_CODING_AGENT_DIR", agentDir)
	workspace := t.TempDir()
	write(t, filepath.Join(workspace, ".pi", "settings.json"), `{}`)
	svc := New(trustStore(t, workspace, settings.TrustUntrusted))

	err := svc.Add(workspace, AddRequest{Name: "new", Command: "tool", Local: true})
	if !errors.Is(err, ErrProjectUntrusted) {
		t.Fatalf("err = %v", err)
	}
	if _, err := os.Lstat(filepath.Join(workspace, ".pi", "mcp.json")); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("project mcp.json must not be created: %v", err)
	}
}

func TestTrustedProjectOverridesPersonalServer(t *testing.T) {
	agentDir := t.TempDir()
	t.Setenv("PI_CODING_AGENT_DIR", agentDir)
	workspace := t.TempDir()
	userPath := filepath.Join(agentDir, "mcp.json")
	projectPath := filepath.Join(workspace, ".pi", "mcp.json")
	write(t, userPath, personalMCP)
	write(t, projectPath, projectMCP)
	svc := New(trustStore(t, workspace, settings.TrustTrusted))

	listing, err := svc.List(workspace)
	if err != nil {
		t.Fatal(err)
	}
	if !listing.ProjectTrusted || len(listing.Servers) != 2 {
		t.Fatalf("listing = %#v", listing)
	}
	docs := listing.Servers[0]
	if docs.Name != "docs" || docs.Source != "project" || docs.Command != "project-docs" || docs.Untrusted {
		t.Fatalf("docs override = %#v", docs)
	}
	if err := svc.SetEnabled(workspace, "docs", false, true); err != nil {
		t.Fatal(err)
	}
	if string(readBytes(t, userPath)) != personalMCP {
		t.Fatalf("personal mcp.json changed: %s", readBytes(t, userPath))
	}
	listing, _ = svc.List(workspace)
	if listing.Servers[0].Enabled {
		t.Fatalf("project override did not persist: %#v", listing.Servers[0])
	}
}

func TestProjectSymlinkOutsideWorkspaceIsNotWritten(t *testing.T) {
	agentDir := t.TempDir()
	t.Setenv("PI_CODING_AGENT_DIR", agentDir)
	userPath := filepath.Join(agentDir, "mcp.json")
	write(t, userPath, personalMCP)

	cases := map[string]func(t *testing.T, workspace string) error{
		"file link": func(t *testing.T, workspace string) error {
			if err := os.MkdirAll(filepath.Join(workspace, ".pi"), 0o755); err != nil {
				t.Fatal(err)
			}
			return os.Symlink(userPath, filepath.Join(workspace, ".pi", "mcp.json"))
		},
		"directory link": func(t *testing.T, workspace string) error {
			return os.Symlink(agentDir, filepath.Join(workspace, ".pi"))
		},
		"dangling link": func(t *testing.T, workspace string) error {
			if err := os.MkdirAll(filepath.Join(workspace, ".pi"), 0o755); err != nil {
				t.Fatal(err)
			}
			return os.Symlink(filepath.Join(t.TempDir(), "mcp.json"), filepath.Join(workspace, ".pi", "mcp.json"))
		},
	}
	for name, setup := range cases {
		t.Run(name, func(t *testing.T) {
			workspace := t.TempDir()
			if err := setup(t, workspace); err != nil {
				t.Skipf("symlink not available: %v", err)
			}
			svc := New(trustStore(t, workspace, settings.TrustTrusted))
			if err := svc.Add(workspace, AddRequest{Name: "new", Command: "tool", Local: true}); err == nil {
				t.Fatal("a project write through a link outside the workspace must fail")
			}
			if err := svc.SetEnabled(workspace, "docs", false, true); err == nil {
				t.Fatal("a project override through a link outside the workspace must fail")
			}
			if string(readBytes(t, userPath)) != personalMCP {
				t.Fatalf("personal mcp.json changed: %s", readBytes(t, userPath))
			}
		})
	}
}

func TestProjectSymlinkInsideWorkspaceIsWritten(t *testing.T) {
	agentDir := t.TempDir()
	t.Setenv("PI_CODING_AGENT_DIR", agentDir)
	workspace := t.TempDir()
	target := filepath.Join(workspace, "config", "mcp.json")
	write(t, target, `{"mcpServers":{}}`)
	link := filepath.Join(workspace, ".pi", "mcp.json")
	if err := os.MkdirAll(filepath.Dir(link), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(filepath.Join("..", "config", "mcp.json"), link); err != nil {
		t.Skipf("symlink not available: %v", err)
	}
	svc := New(trustStore(t, workspace, settings.TrustTrusted))
	if err := svc.Add(workspace, AddRequest{Name: "new", Command: "tool", Local: true}); err != nil {
		t.Fatal(err)
	}
	if info, err := os.Lstat(link); err != nil || info.Mode()&os.ModeSymlink == 0 {
		t.Fatalf("the link must stay a symlink: %v %v", info, err)
	}
	if !strings.Contains(string(readBytes(t, target)), `"new"`) {
		t.Fatalf("target not written: %s", readBytes(t, target))
	}
}

func TestPersonalSymlinkStillWritten(t *testing.T) {
	agentDir := t.TempDir()
	t.Setenv("PI_CODING_AGENT_DIR", agentDir)
	target := filepath.Join(t.TempDir(), "dotfiles", "mcp.json")
	write(t, target, personalMCP)
	link := filepath.Join(agentDir, "mcp.json")
	if err := os.Symlink(target, link); err != nil {
		t.Skipf("symlink not available: %v", err)
	}
	if err := SetEnabled(t.TempDir(), "docs", false, false, false); err != nil {
		t.Fatal(err)
	}
	if info, err := os.Lstat(link); err != nil || info.Mode()&os.ModeSymlink == 0 {
		t.Fatalf("the link must stay a symlink: %v %v", info, err)
	}
	if !strings.Contains(string(readBytes(t, target)), `"enabled": false`) {
		t.Fatalf("the dotfile target was not updated: %s", readBytes(t, target))
	}
}

// A relative link target is relative to the link's real directory. With
// .pi -> sub/real and sub/real/mcp.json -> ../victim.json, the kernel opens
// ws/sub/victim.json; a write must not land on ws/victim.json instead.
func TestProjectRelativeLinkResolvesFromRealParent(t *testing.T) {
	agentDir := t.TempDir()
	t.Setenv("PI_CODING_AGENT_DIR", agentDir)
	write(t, filepath.Join(agentDir, "mcp.json"), personalMCP)
	workspace := t.TempDir()
	if err := os.MkdirAll(filepath.Join(workspace, "sub", "real"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(filepath.Join("sub", "real"), filepath.Join(workspace, ".pi")); err != nil {
		t.Skipf("symlink not available: %v", err)
	}
	if err := os.Symlink(filepath.Join("..", "victim.json"), filepath.Join(workspace, "sub", "real", "mcp.json")); err != nil {
		t.Fatal(err)
	}
	decoy := filepath.Join(workspace, "victim.json")
	const decoyText = `{"keep":true}`
	write(t, decoy, decoyText)

	if err := SetEnabled(workspace, "docs", false, true, true); err != nil {
		t.Fatal(err)
	}
	if string(readBytes(t, decoy)) != decoyText {
		t.Fatalf("decoy changed: %s", readBytes(t, decoy))
	}
	if !strings.Contains(string(readBytes(t, filepath.Join(workspace, "sub", "victim.json"))), `"enabled": false`) {
		t.Fatal("the write must land on the file the kernel resolves")
	}
	if info, err := os.Lstat(filepath.Join(workspace, "sub", "real", "mcp.json")); err != nil || info.Mode()&os.ModeSymlink == 0 {
		t.Fatalf("the link must stay a symlink: %v %v", info, err)
	}
}

func TestConcurrentAddsKeepAll(t *testing.T) {
	agentDir := t.TempDir()
	t.Setenv("PI_CODING_AGENT_DIR", agentDir)
	workspace := t.TempDir()
	errs := make(chan error, 20)
	for i := range 10 {
		go func() {
			errs <- Add(workspace, AddRequest{Name: "user" + string(rune('a'+i)), Command: "tool"}, false)
		}()
		go func() {
			errs <- Add(workspace, AddRequest{Name: "proj" + string(rune('a'+i)), Command: "tool", Local: true}, true)
		}()
	}
	for range 20 {
		if err := <-errs; err != nil {
			t.Fatal(err)
		}
	}
	servers, err := List(workspace, true)
	if err != nil {
		t.Fatal(err)
	}
	if len(servers) != 20 {
		t.Fatalf("servers = %d, want 20", len(servers))
	}
	for _, lock := range []string{filepath.Join(agentDir, "mcp.json.lock"), filepath.Join(workspace, ".pi", "mcp.json.lock")} {
		if _, err := os.Stat(lock); !os.IsNotExist(err) {
			t.Fatalf("lock %s was not released: %v", lock, err)
		}
	}
}

func TestPersonalFileIsPrivate(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("permission bits are POSIX only")
	}
	agentDir := t.TempDir()
	t.Setenv("PI_CODING_AGENT_DIR", agentDir)
	path := filepath.Join(agentDir, "mcp.json")
	write(t, path, personalMCP)
	if err := os.Chmod(path, 0o644); err != nil {
		t.Fatal(err)
	}
	if err := SetEnabled("", "docs", false, false, false); err != nil {
		t.Fatal(err)
	}
	if info, err := os.Stat(path); err != nil || info.Mode().Perm() != 0o600 {
		t.Fatalf("mcp.json must be private: %v %v", info, err)
	}
}

// The project lock is taken on the checked target, not on the link: a link
// can point anywhere, and the lock directory must stay where the write goes.
// A stale lock left at the target proves which lock the edit took.
func TestProjectLockIsOnCheckedTarget(t *testing.T) {
	agentDir := t.TempDir()
	t.Setenv("PI_CODING_AGENT_DIR", agentDir)
	workspace := t.TempDir()
	target := filepath.Join(workspace, "config", "mcp.json")
	write(t, target, `{"mcpServers":{}}`)
	link := filepath.Join(workspace, ".pi", "mcp.json")
	if err := os.MkdirAll(filepath.Dir(link), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(filepath.Join("..", "config", "mcp.json"), link); err != nil {
		t.Skipf("symlink not available: %v", err)
	}
	stale := target + ".lock"
	if err := os.Mkdir(stale, 0o700); err != nil {
		t.Fatal(err)
	}
	old := time.Now().Add(-time.Minute)
	if err := os.Chtimes(stale, old, old); err != nil {
		t.Fatal(err)
	}
	if err := Add(workspace, AddRequest{Name: "new", Command: "tool", Local: true}, true); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(stale); !os.IsNotExist(err) {
		t.Fatalf("the edit must take the lock at the target: %v", err)
	}
	if _, err := os.Stat(link + ".lock"); !os.IsNotExist(err) {
		t.Fatalf("no lock may be created beside the link: %v", err)
	}
	if !strings.Contains(string(readBytes(t, target)), `"new"`) {
		t.Fatal("the write must land on the target")
	}
}
