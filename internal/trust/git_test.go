package trust

import (
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	"brandy-agent/internal/ostest"
	"brandy-agent/internal/settings"
)

// fakeRepo makes dir look like a Git repository to workspace.FindGitRepo.
func fakeRepo(t *testing.T, dir string) {
	t.Helper()
	for _, sub := range []string{"objects", "refs"} {
		if err := os.MkdirAll(filepath.Join(dir, ".git", sub), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	write(t, filepath.Join(dir, ".git", "HEAD"), "ref: refs/heads/main\n")
}

func TestGitAllowedNoResources(t *testing.T) {
	ostest.SetHome(t, t.TempDir())
	agentDir := t.TempDir()
	store := openStore(t)
	dir := t.TempDir()
	fakeRepo(t, dir)

	if GitAllowed(dir, agentDir, store) {
		t.Fatal("no decision must not allow Git")
	}
	if GitAllowed(dir, agentDir, nil) {
		t.Fatal("a nil store must allow nothing")
	}
	info, err := Decide(store, dir, agentDir, settings.TrustTrusted)
	if err != nil {
		t.Fatal(err)
	}
	if !info.GitAllowed || !info.Effective || info.GitRoot != dir || info.GitCommonDir != "" {
		t.Fatalf("trusted: %+v", info)
	}
	if !GitAllowed(dir, agentDir, store) {
		t.Fatal("trusted folder must allow Git")
	}
	info, err = Decide(store, dir, agentDir, settings.TrustUntrusted)
	if err != nil {
		t.Fatal(err)
	}
	if info.GitAllowed || !info.Effective || info.Decision != "trusted" || info.Source != "none" {
		t.Fatalf("untrusted: %+v", info)
	}
	if _, err := Decide(store, dir, agentDir, settings.TrustUnknown); err != nil {
		t.Fatal(err)
	}
	if GitAllowed(dir, agentDir, store) {
		t.Fatal("a cleared decision must not allow Git")
	}
}

func TestGitAllowedPiAncestor(t *testing.T) {
	ostest.SetHome(t, t.TempDir())
	root := t.TempDir()
	repo := filepath.Join(root, "repo")
	fakeRepo(t, repo)
	store := openStore(t)

	agentDir := t.TempDir()
	write(t, filepath.Join(agentDir, "trust.json"), `{`+ostest.JSONPath(root)+`:true}`)
	if !GitAllowed(repo, agentDir, store) {
		t.Fatal("a pi approval of a parent must allow Git in a child repository")
	}
	denied := t.TempDir()
	write(t, filepath.Join(denied, "trust.json"), `{`+ostest.JSONPath(root)+`:false}`)
	if GitAllowed(repo, denied, store) {
		t.Fatal("a pi denial must not allow Git")
	}
	if len(store.Snapshot().Trust) != 0 {
		t.Fatalf("GitAllowed must not write: %v", store.Snapshot().Trust)
	}
}

func TestGitAllowedChanged(t *testing.T) {
	ostest.SetHome(t, t.TempDir())
	agentDir := t.TempDir()
	store := openStore(t)
	dir := t.TempDir()
	fakeRepo(t, dir)
	if _, err := Decide(store, dir, agentDir, settings.TrustTrusted); err != nil {
		t.Fatal(err)
	}
	write(t, filepath.Join(dir, ".pi", "settings.json"), "{}")
	info := Inspect(dir, agentDir, store.Snapshot())
	if !info.Changed || info.GitAllowed || info.Effective {
		t.Fatalf("new resources after trust must need review for Git too: %+v", info)
	}
}

// TestInspectNoResourceUnchanged guards the pi-resource fields that
// --approve and Trusted read: a folder without pi resources is trusted for pi
// in every decision state.
func TestInspectNoResourceUnchanged(t *testing.T) {
	ostest.SetHome(t, t.TempDir())
	dir := t.TempDir()
	agentDir := t.TempDir()
	piTrusted := t.TempDir()
	write(t, filepath.Join(piTrusted, "trust.json"), `{`+ostest.JSONPath(dir)+`:true}`)
	piDenied := t.TempDir()
	write(t, filepath.Join(piDenied, "trust.json"), `{`+ostest.JSONPath(dir)+`:false}`)
	cases := []struct {
		name     string
		agentDir string
		cfg      settings.Settings
		git      bool
	}{
		{"none", agentDir, settings.Settings{}, false},
		{"app trusted", agentDir, settings.Settings{Trust: map[string]settings.TrustDecision{dir: settings.TrustTrusted}}, true},
		{"app untrusted", agentDir, settings.Settings{Trust: map[string]settings.TrustDecision{dir: settings.TrustUntrusted}}, false},
		{"app stale snapshot", agentDir, settings.Settings{
			Trust:          map[string]settings.TrustDecision{dir: settings.TrustTrusted},
			TrustSnapshots: map[string]string{dir: "v1:stale"},
		}, false},
		{"pi trusted", piTrusted, settings.Settings{}, true},
		{"pi untrusted", piDenied, settings.Settings{}, false},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			info, adopt := inspect(dir, tc.agentDir, tc.cfg)
			if info.Decision != "trusted" || info.Source != "none" || !info.Effective || info.Changed || info.RequiresTrust || adopt != "" {
				t.Fatalf("%+v adopt=%q", info, adopt)
			}
			if info.GitAllowed != tc.git {
				t.Fatalf("GitAllowed = %v, want %v", info.GitAllowed, tc.git)
			}
		})
	}
}

func TestInheritWorktree(t *testing.T) {
	ostest.SetHome(t, t.TempDir())
	agentDir := t.TempDir()

	source := func(t *testing.T, store *settings.Store) string {
		dir := t.TempDir()
		fakeRepo(t, dir)
		write(t, filepath.Join(dir, ".pi", "skills", "s", "SKILL.md"), "skill")
		if _, err := Decide(store, dir, agentDir, settings.TrustTrusted); err != nil {
			t.Fatal(err)
		}
		return dir
	}

	t.Run("same resources are trusted", func(t *testing.T) {
		store := openStore(t)
		from := source(t, store)
		to := t.TempDir()
		write(t, filepath.Join(to, ".pi", "skills", "s", "SKILL.md"), "skill")
		if err := InheritWorktree(store, from, to, agentDir); err != nil {
			t.Fatal(err)
		}
		info := Inspect(to, agentDir, store.Snapshot())
		if !info.GitAllowed || !info.Effective || info.Changed {
			t.Fatalf("%+v", info)
		}
	})

	t.Run("different resources need review", func(t *testing.T) {
		store := openStore(t)
		from := source(t, store)
		to := t.TempDir()
		write(t, filepath.Join(to, ".pi", "skills", "s", "SKILL.md"), "other branch")
		if err := InheritWorktree(store, from, to, agentDir); err != nil {
			t.Fatal(err)
		}
		info := Inspect(to, agentDir, store.Snapshot())
		if !info.Changed || info.GitAllowed || info.Effective {
			t.Fatalf("%+v", info)
		}
	})

	t.Run("existing decision is kept", func(t *testing.T) {
		store := openStore(t)
		from := source(t, store)
		to := t.TempDir()
		if _, err := Decide(store, to, agentDir, settings.TrustUntrusted); err != nil {
			t.Fatal(err)
		}
		if err := InheritWorktree(store, from, to, agentDir); err != nil {
			t.Fatal(err)
		}
		if got := store.Snapshot().Trust[to]; got != settings.TrustUntrusted {
			t.Fatalf("decision = %q", got)
		}
	})

	t.Run("source not allowed writes nothing", func(t *testing.T) {
		store := openStore(t)
		from := t.TempDir()
		fakeRepo(t, from)
		to := t.TempDir()
		if err := InheritWorktree(store, from, to, agentDir); err != nil {
			t.Fatal(err)
		}
		if _, ok := store.Snapshot().Trust[to]; ok {
			t.Fatalf("trust = %v", store.Snapshot().Trust)
		}
	})

	t.Run("pi-only source copies the current fingerprint", func(t *testing.T) {
		store := openStore(t)
		from := t.TempDir()
		fakeRepo(t, from)
		piAgent := t.TempDir()
		write(t, filepath.Join(piAgent, "trust.json"), `{`+ostest.JSONPath(from)+`:true}`)
		to := t.TempDir()
		if err := InheritWorktree(store, from, to, piAgent); err != nil {
			t.Fatal(err)
		}
		cfg := store.Snapshot()
		if cfg.Trust[to] != settings.TrustTrusted || cfg.TrustSnapshots[to] != Fingerprint(from, nil) {
			t.Fatalf("%v %v", cfg.Trust, cfg.TrustSnapshots)
		}
	})

	t.Run("a damaged settings file recovers and accepts the inheritance", func(t *testing.T) {
		dir := t.TempDir()
		write(t, filepath.Join(dir, "settings.json"), "{")
		store, err := settings.Open(dir)
		if err != nil || store.Recovery() == nil {
			t.Fatalf("open = %v, recovery = %+v", err, store.Recovery())
		}
		from := source(t, store)
		to := t.TempDir()
		write(t, filepath.Join(to, ".pi", "skills", "s", "SKILL.md"), "skill")
		if err := InheritWorktree(store, from, to, agentDir); err != nil {
			t.Fatal(err)
		}
		again, err := settings.Open(dir)
		if err != nil {
			t.Fatal(err)
		}
		cfg := again.Snapshot()
		if cfg.Trust[to] != settings.TrustTrusted || cfg.TrustSnapshots[to] != cfg.TrustSnapshots[from] {
			t.Fatalf("%v %v", cfg.Trust, cfg.TrustSnapshots)
		}
	})

	t.Run("an unreadable settings file writes nothing", func(t *testing.T) {
		if runtime.GOOS == "windows" || os.Geteuid() == 0 {
			t.Skip("needs POSIX permissions enforced for this user")
		}
		dir := t.TempDir()
		path := filepath.Join(dir, "settings.json")
		const original = `{"version":5}`
		write(t, path, original)
		if err := os.Chmod(path, 0); err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = os.Chmod(path, 0o600) })
		store, err := settings.Open(dir)
		if err == nil {
			t.Fatal("want a load error")
		}
		piAgent := t.TempDir()
		from := t.TempDir()
		fakeRepo(t, from)
		write(t, filepath.Join(piAgent, "trust.json"), `{`+ostest.JSONPath(from)+`:true}`)
		err = InheritWorktree(store, from, t.TempDir(), piAgent)
		if err == nil || !strings.Contains(err.Error(), "settings could not be read") {
			t.Fatalf("err = %v", err)
		}
		if err := os.Chmod(path, 0o600); err != nil {
			t.Fatal(err)
		}
		if data, _ := os.ReadFile(path); string(data) != original {
			t.Fatalf("settings changed: %s", data)
		}
	})
}

func TestInspectReportsSharedGitDir(t *testing.T) {
	ostest.SetHome(t, t.TempDir())
	main := t.TempDir()
	fakeRepo(t, main)
	gitDir := filepath.Join(main, ".git", "worktrees", "wt")
	write(t, filepath.Join(gitDir, "HEAD"), "ref: refs/heads/wt\n")
	write(t, filepath.Join(gitDir, "commondir"), "../..\n")
	wt := t.TempDir()
	write(t, filepath.Join(wt, ".git"), "gitdir: "+gitDir+"\n")
	info := Inspect(wt, t.TempDir(), settings.Settings{})
	if info.GitRoot != wt || info.GitCommonDir != filepath.Join(main, ".git") {
		t.Fatalf("%+v", info)
	}
}
