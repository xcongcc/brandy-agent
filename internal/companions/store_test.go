package companions

import (
	"bytes"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"brandy-agent/internal/ostest"
	"brandy-agent/internal/settings"
	"brandy-agent/internal/trust"
)

type fixture struct {
	home     string
	agentDir string
	settings *settings.Store
	store    *Store
	trashed  []string
}

// newFixture uses a temporary home directory as the brandy profile, so
// nothing touches the real ~/.brandy-agent.
func newFixture(t *testing.T) *fixture {
	t.Helper()
	home := realTempDir(t)
	ostest.SetHome(t, home)
	agentDir := filepath.Join(home, ".brandy-agent", "agent")
	if err := os.MkdirAll(agentDir, 0o700); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PI_CODING_AGENT_DIR", agentDir)
	st, err := settings.Open(filepath.Join(home, ".brandy-agent"))
	if err != nil {
		t.Fatal(err)
	}
	f := &fixture{home: home, agentDir: agentDir, settings: st}
	f.store = New(st, agentDir)
	f.store.Trash = func(path string) error {
		f.trashed = append(f.trashed, path)
		return os.Remove(path)
	}
	return f
}

func realTempDir(t *testing.T) string {
	t.Helper()
	dir, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	return dir
}

func write(t *testing.T, path, data string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(data), 0o644); err != nil {
		t.Fatal(err)
	}
}

func agentFile(name, prompt string) string {
	return string(Create(name, "", prompt))
}

func names(list List) []string {
	var out []string
	for _, c := range list.Companions {
		out = append(out, c.Scope+":"+c.Name)
	}
	return out
}

func codes(list List) map[string]string {
	out := map[string]string{}
	for _, i := range list.Issues {
		out[filepath.Base(i.Path)] = i.Code
	}
	return out
}

func (f *fixture) project(t *testing.T) (root, agents string) {
	t.Helper()
	root = realTempDir(t)
	agents = filepath.Join(root, ".pi", "agents")
	if err := os.MkdirAll(agents, 0o755); err != nil {
		t.Fatal(err)
	}
	return root, agents
}

func (f *fixture) trust(t *testing.T, dir string, d settings.TrustDecision) {
	t.Helper()
	if _, err := trust.Decide(f.settings, dir, f.agentDir, d); err != nil {
		t.Fatal(err)
	}
}

func TestDiscoveryReadsFlatAgentFiles(t *testing.T) {
	f := newFixture(t)
	user := f.store.UserDir()
	write(t, filepath.Join(user, "a.md"), agentFile("Alpha", "A"))
	write(t, filepath.Join(user, "nested", "deep.md"), agentFile("Deep", "D"))
	write(t, filepath.Join(user, "SKILL.md"), agentFile("Skill", "S"))
	write(t, filepath.Join(user, "skill.md"), agentFile("Skill2", "S"))
	write(t, filepath.Join(user, ".hidden.md"), agentFile("Hidden", "H"))
	write(t, filepath.Join(user, "notes.txt"), agentFile("Text", "T"))
	write(t, filepath.Join(user, "bad.md"), "no frontmatter")
	write(t, filepath.Join(user, "dup.md"), agentFile("Alpha", "Again"))
	elsewhere := filepath.Join(realTempDir(t), "linked.md")
	write(t, elsewhere, agentFile("Linked", "L"))
	if err := os.Symlink(elsewhere, filepath.Join(user, "link.md")); err != nil {
		t.Fatal(err)
	}
	list := f.store.List("")
	if got := names(list); !slices.Equal(got, []string{"user:Alpha", "user:Linked"}) {
		t.Fatalf("companions = %v", got)
	}
	if got := codes(list); len(got) != 2 || got["bad.md"] != CodeMissingFrontmatter || got["dup.md"] != CodeDuplicateName {
		t.Fatalf("issues = %+v", list.Issues)
	}
	for _, c := range list.Companions {
		if c.ID != "" {
			t.Fatalf("a hand-written file has no UUID until it is used: %+v", c)
		}
	}
}

func TestLaunchOutsideAProjectReadsNoSession(t *testing.T) {
	f := newFixture(t)
	l := f.store.LaunchFor(realTempDir(t), true, func() string {
		t.Fatal("a folder without agents must not read the session")
		return ""
	})
	if l.ProjectDir != "" || len(l.ProjectHashes) != 0 || l.Index != f.store.IndexPath() {
		t.Fatalf("launch = %+v", l)
	}
}

func TestProjectCompanionsNeedTrustAndOverrideUserOnes(t *testing.T) {
	f := newFixture(t)
	write(t, filepath.Join(f.store.UserDir(), "review.md"), agentFile("Reviewer", "user prompt"))
	write(t, filepath.Join(f.store.UserDir(), "other.md"), agentFile("Other", "O"))
	root, agents := f.project(t)
	write(t, filepath.Join(agents, "r.md"), agentFile("Reviewer", "project prompt"))
	// An ancestor directory is not merged with the nearest one.
	parent := filepath.Dir(root)
	write(t, filepath.Join(parent, ".pi", "agents", "far.md"), agentFile("Far", "F"))
	t.Cleanup(func() { os.RemoveAll(filepath.Join(parent, ".pi")) })

	list := f.store.List(root)
	if !list.ProjectHidden || !slices.Equal(names(list), []string{"user:Other", "user:Reviewer"}) {
		t.Fatalf("an untrusted project must hide its companions: %+v", list)
	}
	f.trust(t, root, settings.TrustTrusted)
	list = f.store.List(root)
	if list.ProjectHidden || !slices.Equal(names(list), []string{"user:Other", "project:Reviewer"}) {
		t.Fatalf("a trusted project shows its companions over user ones: %v", names(list))
	}
	if list.ProjectDir != agents {
		t.Fatalf("project dir = %q", list.ProjectDir)
	}

	// An edit outside brandy needs a new review.
	write(t, filepath.Join(agents, "r.md"), agentFile("Reviewer", "changed by git pull"))
	if list := f.store.List(root); !list.ProjectHidden {
		t.Fatalf("a changed project must hide its companions again: %v", names(list))
	}
	f.trust(t, root, settings.TrustTrusted)
	list = f.store.List(root)
	var proj Companion
	for _, c := range list.Companions {
		if c.Scope == ScopeProject {
			proj = c
		}
	}
	// brandy's own save keeps the approval.
	saved, err := f.store.Save(SaveRequest{Scope: ScopeProject, File: proj.File, Revision: proj.Revision, Name: "Reviewer", Prompt: "saved in brandy", Cwd: root})
	if err != nil {
		t.Fatal(err)
	}
	if info, _ := trust.Resolve(f.settings, root, f.agentDir); !info.Effective || info.Changed {
		t.Fatalf("a save in brandy asked for a review: %+v", info)
	}
	// The project companion is usable only in its own project.
	if err := f.store.Resolve(saved.ID, root, true); err != nil {
		t.Fatal(err)
	}
	if err := f.store.Resolve(saved.ID, realTempDir(t), true); !errors.Is(err, ErrNotFound) {
		t.Fatalf("another project must not use it: %v", err)
	}
	if err := f.store.Resolve(saved.ID, root, false); !errors.Is(err, ErrNotFound) {
		t.Fatalf("an untrusted project must not use it: %v", err)
	}
	idOf := func(id string) func() string { return func() string { return id } }
	launch := f.store.LaunchFor(root, true, idOf(saved.ID))
	if launch.ProjectDir != agents || len(launch.ProjectHashes) != 1 || launch.ProjectHashes["r.md"] != saved.Revision {
		t.Fatalf("launch = %+v", launch)
	}
	if l := f.store.LaunchFor(root, true, idOf("")); l.ProjectDir != agents || len(l.ProjectHashes) != 0 {
		t.Fatalf("a chat without a companion hashes no files: %+v", l)
	}
	if l := f.store.LaunchFor(root, false, func() string { t.Fatal("an untrusted launch must not read the session"); return "" }); l.ProjectDir != "" || len(l.ProjectHashes) != 0 {
		t.Fatalf("an untrusted launch must not name the project: %+v", l)
	}
	// Known labels the chat from any project.
	other := f.store.List("")
	if !slices.ContainsFunc(other.Known, func(k Known) bool { return k.ID == saved.ID && k.Name == "Reviewer" }) {
		t.Fatalf("known = %+v", other.Known)
	}
}

func TestAdoptIsIdempotent(t *testing.T) {
	f := newFixture(t)
	write(t, filepath.Join(f.store.UserDir(), "hand.md"), agentFile("Hand", "H"))
	a, err := f.store.Adopt("", ScopeUser, "hand.md")
	if err != nil || !settings.ValidCompanionID(a.ID) {
		t.Fatalf("Adopt = %+v, %v", a, err)
	}
	b, err := f.store.Adopt("", ScopeUser, "hand.md")
	if err != nil || b.ID != a.ID {
		t.Fatalf("a second adopt gave another id: %+v, %v", b, err)
	}
	for _, bad := range []string{"../x.md", "SKILL.md", ".h.md", "x.txt", "missing.md"} {
		if _, err := f.store.Adopt("", ScopeUser, bad); err == nil {
			t.Fatalf("adopted %q", bad)
		}
	}
	if list := f.store.List(""); list.Companions[0].ID != a.ID {
		t.Fatalf("list id = %q", list.Companions[0].ID)
	}
}

func TestSaveCreatesRenamesAndDetectsConflicts(t *testing.T) {
	f := newFixture(t)
	created, err := f.store.Save(SaveRequest{Name: "Code Reviewer", Description: "Reviews", Prompt: "  Review it.\r\n", Avatar: avatarURL(avatarPNG(t, 4, 4))})
	if err != nil {
		t.Fatal(err)
	}
	if created.File != "code-reviewer.md" || created.Prompt != "Review it." || created.Avatar == "" {
		t.Fatalf("created = %+v", created)
	}
	if _, err := f.store.Save(SaveRequest{Name: "Code Reviewer", Prompt: "again"}); err == nil || !strings.Contains(err.Error(), "already exists") {
		t.Fatalf("a second companion with the same name was saved: %v", err)
	}

	// A hand edit while the dialog is open is not overwritten.
	path := filepath.Join(f.store.UserDir(), created.File)
	hand := strings.Replace(string(Create("Code Reviewer", "Reviews", "Review it.")), "Review it.", "Edited by hand.", 1)
	write(t, path, strings.Replace(hand, "---\n", "---\n# kept\n", 1))
	_, err = f.store.Save(SaveRequest{ID: created.ID, Revision: created.Revision, Name: "Code Reviewer", Prompt: "mine"})
	if !errors.Is(err, ErrChanged) {
		t.Fatalf("Save over a changed file = %v", err)
	}
	if data, _ := os.ReadFile(path); !strings.Contains(string(data), "Edited by hand.") {
		t.Fatal("a refused save changed the file")
	}

	// Rename: new file name, same UUID, old file gone.
	list := f.store.List("")
	renamed, err := f.store.Save(SaveRequest{ID: created.ID, Revision: list.Companions[0].Revision, Name: "Linter", Description: "Lints", Prompt: "Lint.", Avatar: created.Avatar})
	if err != nil {
		t.Fatal(err)
	}
	if renamed.ID != created.ID || renamed.File != "linter.md" {
		t.Fatalf("renamed = %+v", renamed)
	}
	if _, err := os.Stat(path); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("the old file is still there")
	}
	data, _ := os.ReadFile(renamed.Path)
	if !bytes.HasPrefix(data, []byte("---\n# kept\n")) {
		t.Fatalf("the rename lost the rest of the file:\n%s", data)
	}
	// A case-only rename keeps the file.
	again, err := f.store.Save(SaveRequest{ID: created.ID, Revision: renamed.Revision, Name: "LINTER", Prompt: "Lint."})
	if err != nil || again.File != "linter.md" || again.Avatar != "" {
		t.Fatalf("case rename = %+v, %v", again, err)
	}

	// Delete trashes the file and drops the entry.
	if err := f.store.Delete(created.ID, ""); err != nil {
		t.Fatal(err)
	}
	if len(f.trashed) != 1 || filepath.Base(f.trashed[0]) != "linter.md" {
		t.Fatalf("trashed = %v", f.trashed)
	}
	if err := f.store.Delete(created.ID, ""); !errors.Is(err, ErrNotFound) {
		t.Fatalf("second delete = %v", err)
	}
	if err := f.store.Resolve(created.ID, "", false); !errors.Is(err, ErrNotFound) {
		t.Fatalf("a deleted companion resolved: %v", err)
	}
}

func TestSaveWritesThroughAUserLink(t *testing.T) {
	f := newFixture(t)
	target := filepath.Join(realTempDir(t), "dotfiles", "rev.md")
	write(t, target, agentFile("Rev", "R"))
	link := filepath.Join(f.store.UserDir(), "rev.md")
	if err := os.MkdirAll(f.store.UserDir(), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(target, link); err != nil {
		t.Fatal(err)
	}
	c := f.store.List("").Companions[0]
	saved, err := f.store.Save(SaveRequest{Scope: ScopeUser, File: c.File, Revision: c.Revision, Name: "Renamed", Prompt: "New"})
	if err != nil {
		t.Fatal(err)
	}
	if saved.File != "rev.md" {
		t.Fatalf("a linked file must keep its name: %+v", saved)
	}
	if info, err := os.Lstat(link); err != nil || info.Mode()&os.ModeSymlink == 0 {
		t.Fatal("the link was replaced")
	}
	if def, err := Parse(mustRead(t, target)); err != nil || def.Name != "Renamed" {
		t.Fatalf("target = %+v %v", def, err)
	}
}

func mustRead(t *testing.T, path string) []byte {
	t.Helper()
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	return data
}

func TestProjectWritesStayInTheProject(t *testing.T) {
	f := newFixture(t)
	root, agents := f.project(t)
	outside := filepath.Join(realTempDir(t), "out.md")
	write(t, outside, agentFile("Out", "O"))
	if err := os.Symlink(outside, filepath.Join(agents, "out.md")); err != nil {
		t.Fatal(err)
	}
	f.trust(t, root, settings.TrustTrusted)
	c := f.store.List(root).Companions[0]
	_, err := f.store.Save(SaveRequest{Scope: ScopeProject, File: c.File, Revision: c.Revision, Name: "Out", Prompt: "changed", Cwd: root})
	if err == nil || !strings.Contains(err.Error(), "outside the project") {
		t.Fatalf("a write through a link out of the project = %v", err)
	}
	if def, _ := Parse(mustRead(t, outside)); def.Prompt != "O" {
		t.Fatal("the outside file changed")
	}
}

func TestDamagedIndexBlocksWritesUntilReset(t *testing.T) {
	f := newFixture(t)
	write(t, filepath.Join(f.store.UserDir(), "a.md"), agentFile("A", "A"))
	damaged := "{not json"
	write(t, f.store.IndexPath(), damaged)
	list := f.store.List("")
	if list.IndexError == "" || !list.IndexResettable {
		t.Fatalf("list = %+v", list)
	}
	if _, err := f.store.Save(SaveRequest{Name: "B", Prompt: "B"}); err == nil {
		t.Fatal("a save went through a damaged index")
	}
	if _, err := f.store.Adopt("", ScopeUser, "a.md"); err == nil {
		t.Fatal("an adopt went through a damaged index")
	}
	if got := string(mustRead(t, f.store.IndexPath())); got != damaged {
		t.Fatalf("the damaged index was replaced: %q", got)
	}
	if err := f.store.ResetIndex(); err != nil {
		t.Fatal(err)
	}
	backups, _ := filepath.Glob(f.store.IndexPath() + ".corrupt-*")
	if len(backups) != 1 || string(mustRead(t, backups[0])) != damaged {
		t.Fatalf("backups = %v", backups)
	}
	if list := f.store.List(""); list.IndexError != "" {
		t.Fatalf("after reset: %+v", list)
	}
	if _, err := f.store.Save(SaveRequest{Name: "B", Prompt: "B"}); err != nil {
		t.Fatal(err)
	}
	if err := f.store.ResetIndex(); err == nil {
		t.Fatal("a valid index must not be reset")
	}
}

func TestUnreadableIndexIsNeverReset(t *testing.T) {
	f := newFixture(t)
	if err := os.Mkdir(f.store.IndexPath(), 0o700); err != nil {
		t.Fatal(err)
	}
	list := f.store.List("")
	if list.IndexError == "" || list.IndexResettable {
		t.Fatalf("list = %+v", list)
	}
	if err := f.store.ResetIndex(); err == nil {
		t.Fatal("an unreadable index was reset")
	}
	if _, err := f.store.Save(SaveRequest{Name: "B", Prompt: "B"}); err == nil {
		t.Fatal("a save went through an unreadable index")
	}
	// A newer brandy's index is not damaged either.
	if err := os.Remove(f.store.IndexPath()); err != nil {
		t.Fatal(err)
	}
	write(t, f.store.IndexPath(), `{"version":2,"companions":{}}`)
	if list := f.store.List(""); list.IndexError == "" || list.IndexResettable {
		t.Fatalf("newer index: %+v", list)
	}
}

func TestSaveKeepsHiddenSectionsInTheIndex(t *testing.T) {
	f := newFixture(t)
	created, err := f.store.Save(SaveRequest{Name: "Translator", Prompt: "Translate.", Hide: []string{"skills", "preamble", "skills"}})
	if err != nil {
		t.Fatal(err)
	}
	// Once each, in pi's order.
	if want := []string{"preamble", "skills"}; !slices.Equal(created.Hide, want) {
		t.Fatalf("created hide = %v, want %v", created.Hide, want)
	}
	if data := mustRead(t, created.Path); bytes.Contains(data, []byte("hide")) {
		t.Fatalf("the setting was written to the companion file:\n%s", data)
	}
	list := f.store.List("")
	if !slices.Equal(list.Companions[0].Hide, created.Hide) || !slices.Equal(list.Known[0].Hide, created.Hide) {
		t.Fatalf("list = %+v, known = %+v", list.Companions[0], list.Known[0])
	}

	if _, err := f.store.Save(SaveRequest{ID: created.ID, Revision: created.Revision, Name: "Translator", Prompt: "Translate.", Hide: []string{"cwd"}}); err == nil {
		t.Fatal("a section that cannot be hidden was saved")
	}
	// A rename keeps the list it is saved with; an empty list shows every section again.
	renamed, err := f.store.Save(SaveRequest{ID: created.ID, Revision: created.Revision, Name: "Interpreter", Prompt: "Translate.", Hide: []string{"docs"}})
	if err != nil || !slices.Equal(renamed.Hide, []string{"docs"}) {
		t.Fatalf("renamed = %+v, %v", renamed, err)
	}
	cleared, err := f.store.Save(SaveRequest{ID: created.ID, Revision: renamed.Revision, Name: "Interpreter", Prompt: "Translate."})
	if err != nil || cleared.Hide == nil || len(cleared.Hide) != 0 {
		t.Fatalf("cleared = %+v, %v", cleared, err)
	}
	if data := mustRead(t, f.store.IndexPath()); bytes.Contains(data, []byte("hide")) {
		t.Fatalf("an empty list was written:\n%s", data)
	}
}

func TestIndexIgnoresUnknownHiddenSections(t *testing.T) {
	f := newFixture(t)
	created, err := f.store.Save(SaveRequest{Name: "Translator", Prompt: "Translate."})
	if err != nil {
		t.Fatal(err)
	}
	write(t, f.store.IndexPath(), `{"version":1,"companions":{"`+created.ID+`":{"file":"translator.md","hide":["later_section","rules"]}}}`)
	list := f.store.List("")
	if list.IndexError != "" || !slices.Equal(list.Companions[0].Hide, []string{"rules"}) {
		t.Fatalf("list = %+v", list)
	}
}
