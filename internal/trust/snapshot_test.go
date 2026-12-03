package trust

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"brandy-agent/internal/ostest"
	"brandy-agent/internal/settings"
)

// project creates a workspace with one project extension. It never runs it.
func project(t *testing.T) string {
	t.Helper()
	ostest.SetHome(t, t.TempDir())
	dir := t.TempDir()
	write(t, filepath.Join(dir, ".pi", "extensions", "tool.ts"), "export default {}")
	return dir
}

func write(t *testing.T, path, data string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(data), 0o600); err != nil {
		t.Fatal(err)
	}
}

func openStore(t *testing.T) *settings.Store {
	t.Helper()
	store, err := settings.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	return store
}

func mustResolve(t *testing.T, store *settings.Store, dir, agentDir string) Info {
	t.Helper()
	info, err := Resolve(store, dir, agentDir)
	if err != nil {
		t.Fatal(err)
	}
	return info
}

func TestTrustedProjectNeedsReviewAfterResourcesChange(t *testing.T) {
	for _, tc := range []struct {
		name    string
		change  func(t *testing.T, dir string)
		allowed bool
	}{
		{"unchanged", func(*testing.T, string) {}, true},
		{"new resource", func(t *testing.T, dir string) { write(t, filepath.Join(dir, ".pi", "settings.json"), "{}") }, false},
		{"new file in a resource", func(t *testing.T, dir string) {
			write(t, filepath.Join(dir, ".pi", "extensions", "other.ts"), "x")
		}, false},
		{"edited file", func(t *testing.T, dir string) {
			write(t, filepath.Join(dir, ".pi", "extensions", "tool.ts"), "export default {} // edited")
		}, false},
		{"removed resource", func(t *testing.T, dir string) {
			if err := os.Remove(filepath.Join(dir, "SYSTEM.md")); err != nil {
				t.Fatal(err)
			}
		}, false},
		{"unrelated project file", func(t *testing.T, dir string) { write(t, filepath.Join(dir, "README.md"), "x") }, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			dir := project(t)
			write(t, filepath.Join(dir, "SYSTEM.md"), "system")
			agentDir := t.TempDir()
			store := openStore(t)
			if _, err := Decide(store, dir, agentDir, settings.TrustTrusted); err != nil {
				t.Fatal(err)
			}
			tc.change(t, dir)
			info := mustResolve(t, store, dir, agentDir)
			if tc.allowed {
				if !info.Effective || info.Decision != "trusted" || info.Changed {
					t.Fatalf("an unchanged approval must hold: %+v", info)
				}
				return
			}
			if info.Effective || info.Decision != "undecided" || !info.Changed || info.Source != "app" {
				t.Fatalf("a changed project must need review: %+v", info)
			}
			// Reviewing again records the new state.
			if _, err := Decide(store, dir, agentDir, settings.TrustTrusted); err != nil {
				t.Fatal(err)
			}
			if info := mustResolve(t, store, dir, agentDir); !info.Effective || info.Changed {
				t.Fatalf("a new approval must hold: %+v", info)
			}
		})
	}
}

func TestDecisionStatesStayDistinct(t *testing.T) {
	ostest.SetHome(t, t.TempDir())
	agentDir := t.TempDir()
	store := openStore(t)

	empty := t.TempDir()
	if info := mustResolve(t, store, empty, agentDir); info.RequiresTrust || !info.Effective || info.Source != "none" {
		t.Fatalf("no resources: %+v", info)
	}

	denied := project(t)
	if _, err := Decide(store, denied, agentDir, settings.TrustUntrusted); err != nil {
		t.Fatal(err)
	}
	write(t, filepath.Join(denied, ".pi", "settings.json"), "{}")
	if info := mustResolve(t, store, denied, agentDir); info.Effective || info.Decision != "untrusted" || info.Changed {
		t.Fatalf("an explicit denial must stay denied: %+v", info)
	}
	if got := store.Snapshot().TrustSnapshots[denied]; got != "" {
		t.Fatalf("a denial must not keep a snapshot: %q", got)
	}

	undecided := project(t)
	if info := mustResolve(t, store, undecided, agentDir); info.Effective || info.Decision != "undecided" || info.Changed {
		t.Fatalf("undecided: %+v", info)
	}
}

func TestLegacyApprovalIsAdoptedWithoutPrompt(t *testing.T) {
	dir := project(t)
	agentDir := t.TempDir()
	data := t.TempDir()
	write(t, filepath.Join(data, "settings.json"), `{"version":4,"trust":{`+ostest.JSONPath(dir)+`:"trusted"}}`)
	store, err := settings.Open(data)
	if err != nil {
		t.Fatal(err)
	}
	info := mustResolve(t, store, dir, agentDir)
	if !info.Effective || info.Changed || info.Source != "app" {
		t.Fatalf("an approval saved before snapshots must not prompt: %+v", info)
	}
	if got := store.Snapshot().TrustSnapshots[dir]; !strings.HasPrefix(got, fingerprintVersion) {
		t.Fatalf("adoption did not record a snapshot: %q", got)
	}
	write(t, filepath.Join(dir, ".pi", "extensions", "added.ts"), "x")
	if info := mustResolve(t, store, dir, agentDir); info.Effective || !info.Changed {
		t.Fatalf("a change after adoption must need review: %+v", info)
	}
}

func TestPiApprovalIsAdoptedOnce(t *testing.T) {
	dir := project(t)
	agentDir := t.TempDir()
	write(t, filepath.Join(agentDir, "trust.json"), `{`+ostest.JSONPath(dir)+`:true}`)
	store := openStore(t)
	info := mustResolve(t, store, dir, agentDir)
	if !info.Effective || info.Changed {
		t.Fatalf("a pi approval must not prompt: %+v", info)
	}
	cfg := store.Snapshot()
	if cfg.Trust[dir] != settings.TrustTrusted || cfg.TrustSnapshots[dir] == "" {
		t.Fatalf("pi approval was not adopted: %v %v", cfg.Trust, cfg.TrustSnapshots)
	}
	if got, err := os.ReadFile(filepath.Join(agentDir, "trust.json")); err != nil || string(got) != `{`+ostest.JSONPath(dir)+`:true}` {
		t.Fatalf("pi's trust file changed: %q, %v", got, err)
	}
	write(t, filepath.Join(dir, ".pi", "mcp.json"), "{}")
	if info := mustResolve(t, store, dir, agentDir); info.Effective || !info.Changed || info.Source != "app" {
		t.Fatalf("a change after adopting pi's approval must need review: %+v", info)
	}
}

func TestInspectDoesNotWrite(t *testing.T) {
	dir := project(t)
	data := t.TempDir()
	store, err := settings.Open(data)
	if err != nil {
		t.Fatal(err)
	}
	agentDir := t.TempDir()
	write(t, filepath.Join(agentDir, "trust.json"), `{`+ostest.JSONPath(dir)+`:true}`)
	if info := Inspect(dir, agentDir, store.Snapshot()); !info.Effective {
		t.Fatalf("pi approval: %+v", info)
	}
	if _, err := os.Stat(filepath.Join(data, "settings.json")); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("Inspect wrote settings: %v", err)
	}
}

func TestDecisionsUseCanonicalPath(t *testing.T) {
	dir := project(t)
	link := filepath.Join(t.TempDir(), "link")
	if err := os.Symlink(dir, link); err != nil {
		t.Skipf("symlinks unavailable: %v", err)
	}
	agentDir := t.TempDir()
	store := openStore(t)
	if _, err := Decide(store, link, agentDir, settings.TrustTrusted); err != nil {
		t.Fatal(err)
	}
	real, err := filepath.EvalSymlinks(dir)
	if err != nil {
		t.Fatal(err)
	}
	if store.Snapshot().Trust[real] != settings.TrustTrusted {
		t.Fatalf("decision not keyed by the real path: %v", store.Snapshot().Trust)
	}
	if info := mustResolve(t, store, dir, agentDir); !info.Effective {
		t.Fatalf("the real path must share the symlink's decision: %+v", info)
	}
}

func TestAfterAppWriteKeepsCurrentApprovalOnly(t *testing.T) {
	agentDir := t.TempDir()
	store := openStore(t)
	mcp := func(dir string) func() error {
		return func() error {
			write(t, filepath.Join(dir, ".pi", "mcp.json"), `{"mcpServers":{"a":{}}}`)
			return nil
		}
	}

	current := project(t)
	if _, err := Decide(store, current, agentDir, settings.TrustTrusted); err != nil {
		t.Fatal(err)
	}
	if err := AfterAppWrite(store, current, mcp(current)); err != nil {
		t.Fatal(err)
	}
	if info := mustResolve(t, store, current, agentDir); !info.Effective || info.Changed {
		t.Fatalf("brandy's own edit must not prompt: %+v", info)
	}

	stale := project(t)
	if _, err := Decide(store, stale, agentDir, settings.TrustTrusted); err != nil {
		t.Fatal(err)
	}
	write(t, filepath.Join(stale, ".pi", "extensions", "unreviewed.ts"), "x")
	if err := AfterAppWrite(store, stale, mcp(stale)); err != nil {
		t.Fatal(err)
	}
	if info := mustResolve(t, store, stale, agentDir); info.Effective || !info.Changed {
		t.Fatalf("an edit must not approve unreviewed changes: %+v", info)
	}

	failed := project(t)
	if _, err := Decide(store, failed, agentDir, settings.TrustTrusted); err != nil {
		t.Fatal(err)
	}
	before := store.Snapshot().TrustSnapshots[failed]
	boom := errors.New("write failed")
	if err := AfterAppWrite(store, failed, func() error { return boom }); !errors.Is(err, boom) {
		t.Fatalf("error = %v", err)
	}
	if got := store.Snapshot().TrustSnapshots[failed]; got != before {
		t.Fatal("a failed write changed the snapshot")
	}
}

func TestFingerprintBoundsContent(t *testing.T) {
	dir := t.TempDir()
	big := filepath.Join(dir, ".pi", "extensions", "a-big.bin")
	write(t, big, strings.Repeat("a", maxHashedBytes+1))
	small := filepath.Join(dir, ".pi", "extensions", "b-small.ts")
	write(t, small, "one")
	resources := []string{".pi/extensions"}
	first := Fingerprint(dir, resources)
	if again := Fingerprint(dir, resources); again != first {
		t.Fatal("fingerprint is not deterministic")
	}
	write(t, small, "two")
	if Fingerprint(dir, resources) == first {
		t.Fatal("an edit within the content bound must change the fingerprint")
	}
	second := Fingerprint(dir, resources)
	// Same size and modification time: past the bound only metadata counts.
	info, err := os.Stat(big)
	if err != nil {
		t.Fatal(err)
	}
	write(t, big, strings.Repeat("b", maxHashedBytes+1))
	if err := os.Chtimes(big, info.ModTime(), info.ModTime()); err != nil {
		t.Fatal(err)
	}
	if Fingerprint(dir, resources) != second {
		t.Fatal("content past the bound must not be read")
	}
	if err := os.Chtimes(big, info.ModTime().Add(1e9), info.ModTime().Add(1e9)); err != nil {
		t.Fatal(err)
	}
	if Fingerprint(dir, resources) == second {
		t.Fatal("a modification time change past the bound must change the fingerprint")
	}
}

func TestLinkedSkillFolderEditsNeedReview(t *testing.T) {
	dir := project(t)
	vendor := filepath.Join(dir, "vendor", "skills")
	write(t, filepath.Join(vendor, "deploy", "SKILL.md"), "reviewed")
	if err := os.MkdirAll(filepath.Join(dir, ".pi", "skills"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(filepath.Join("..", "..", "vendor", "skills"), filepath.Join(dir, ".pi", "skills", "team")); err != nil {
		t.Skipf("symlinks unavailable: %v", err)
	}
	agentDir := t.TempDir()
	store := openStore(t)
	if _, err := Decide(store, dir, agentDir, settings.TrustTrusted); err != nil {
		t.Fatal(err)
	}
	write(t, filepath.Join(vendor, "deploy", "SKILL.md"), "edited after review")
	if info := mustResolve(t, store, dir, agentDir); info.Effective || !info.Changed {
		t.Fatalf("an edit under a linked skill folder must need review: %+v", info)
	}
}

func TestFingerprintStopsAtSymlinkLoops(t *testing.T) {
	dir := t.TempDir()
	skills := filepath.Join(dir, ".pi", "skills")
	write(t, filepath.Join(skills, "a", "SKILL.md"), "x")
	if err := os.Symlink("..", filepath.Join(skills, "a", "up")); err != nil {
		t.Skipf("symlinks unavailable: %v", err)
	}
	if err := os.Symlink(skills, filepath.Join(skills, "self")); err != nil {
		t.Fatal(err)
	}
	resources := []string{".pi/skills"}
	first := Fingerprint(dir, resources)
	if Fingerprint(dir, resources) != first {
		t.Fatal("a looping fingerprint is not deterministic")
	}
	write(t, filepath.Join(skills, "a", "SKILL.md"), "y")
	if Fingerprint(dir, resources) == first {
		t.Fatal("an edit beside a loop must change the fingerprint")
	}
}

func TestFingerprintEntryCapIsStable(t *testing.T) {
	old := maxEntries
	maxEntries = 5
	t.Cleanup(func() { maxEntries = old })
	dir := t.TempDir()
	for i := range 10 {
		write(t, filepath.Join(dir, ".pi", "extensions", fmt.Sprintf("f%02d.ts", i)), "x")
	}
	resources := []string{".pi/extensions"}
	first := Fingerprint(dir, resources)
	if Fingerprint(dir, resources) != first {
		t.Fatal("a capped fingerprint is not deterministic")
	}
	write(t, filepath.Join(dir, ".pi", "extensions", "f01.ts"), "edited")
	if Fingerprint(dir, resources) == first {
		t.Fatal("an edit before the cap must change the fingerprint")
	}
	capped := Fingerprint(dir, resources)
	write(t, filepath.Join(dir, ".pi", "extensions", "f09.ts"), "past the cap")
	if Fingerprint(dir, resources) != capped {
		t.Fatal("entries past the cap must not be read")
	}
}
