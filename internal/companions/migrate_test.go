package companions

import (
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"golang.org/x/text/unicode/norm"

	"brandy-agent/internal/ostest"
	"brandy-agent/internal/settings"
)

const (
	idA  = "176bf29c-1ddf-4ed2-afc9-2ff46b2d6535"
	idB  = "2a9b3c4d-5e6f-4a1b-8c2d-3e4f5a6b7c8d"
	idA2 = "3b4c5d6e-7f80-4192-a3b4-c5d6e7f80912"
)

// legacyFixture writes a version 7 settings file with companions and opens
// the store on it.
func legacyFixture(t *testing.T, companions string) *fixture {
	t.Helper()
	home := realTempDir(t)
	ostest.SetHome(t, home)
	profile := filepath.Join(home, ".brandy-agent")
	write(t, filepath.Join(profile, "settings.json"), `{"version":7,"companions":`+companions+`}`)
	agentDir := filepath.Join(profile, "agent")
	if err := os.MkdirAll(agentDir, 0o700); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PI_CODING_AGENT_DIR", agentDir)
	st, err := settings.Open(profile)
	if err != nil {
		t.Fatal(err)
	}
	return &fixture{home: home, agentDir: agentDir, settings: st, store: New(st, agentDir)}
}

func (f *fixture) settingsBytes(t *testing.T) []byte {
	t.Helper()
	return mustRead(t, filepath.Join(f.home, ".brandy-agent", "settings.json"))
}

func (f *fixture) userFiles(t *testing.T) []string {
	t.Helper()
	entries, err := os.ReadDir(f.store.UserDir())
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		t.Fatal(err)
	}
	var out []string
	for _, e := range entries {
		out = append(out, e.Name())
	}
	return out
}

func legacyList(t *testing.T) string {
	avatar := avatarURL(avatarPNG(t, 4, 4))
	return `[` +
		`{"id":"` + idA + `","name":"Reviewer","prompt":"Review.","avatar":"` + avatar + `"},` +
		`{"id":"` + idB + `","name":"Lint","prompt":"  Lint.\n","avatar":"https://example.invalid/a.png"},` +
		`{"id":"` + idA2 + `","name":"Reviewer","prompt":"Second reviewer."},` +
		`{"id":"not-a-uuid","name":"Broken","prompt":"x"}` +
		`]`
}

func TestMigrationCopiesTheSettingsListOnce(t *testing.T) {
	f := legacyFixture(t, legacyList(t))
	legacyBefore, _ := settings.LegacyCompanions(f.settings.Snapshot())
	if err := f.store.Migrate(); err != nil {
		t.Fatal(err)
	}
	if got := f.userFiles(t); !slices.Equal(got, []string{"lint.md", "reviewer-2.md", "reviewer.md"}) {
		t.Fatalf("files = %v", got)
	}
	list := f.store.List("")
	byID := map[string]Companion{}
	for _, c := range list.Companions {
		byID[c.ID] = c
	}
	if c := byID[idA]; c.Name != "Reviewer" || c.Prompt != "Review." || c.Avatar == "" || c.File != "reviewer.md" {
		t.Fatalf("first = %+v", c)
	}
	if c := byID[idB]; c.Name != "Lint" || c.Prompt != "Lint." || c.Avatar != "" {
		t.Fatalf("an invalid avatar must be dropped: %+v", c)
	}
	if c := byID[idA2]; c.Name != "Reviewer (2)" || c.Prompt != "Second reviewer." {
		t.Fatalf("a duplicate name must be renamed: %+v", c)
	}
	if !slices.Equal(list.Renamed, []Rename{{From: "Reviewer", To: "Reviewer (2)"}}) || list.MigrationError != "" {
		t.Fatalf("list = %+v", list)
	}
	cfg := f.settings.Snapshot()
	legacyAfter, _ := settings.LegacyCompanions(cfg)
	if !cfg.CompanionsMigrated || !slices.Equal(legacyAfter, legacyBefore) {
		t.Fatalf("the flag must be set and the list kept: %+v", cfg)
	}
	before := f.settingsBytes(t)
	index := mustRead(t, f.store.IndexPath())
	if err := f.store.Migrate(); err != nil {
		t.Fatal(err)
	}
	if string(f.settingsBytes(t)) != string(before) || string(mustRead(t, f.store.IndexPath())) != string(index) || len(f.userFiles(t)) != 3 {
		t.Fatal("a second migration changed something")
	}
}

func TestMigrationResumesAfterAFailure(t *testing.T) {
	f := legacyFixture(t, legacyList(t))
	original := f.settingsBytes(t)
	orig := writeIndexFile
	t.Cleanup(func() { writeIndexFile = orig })
	writes := 0
	writeIndexFile = func(path string, data []byte) error {
		writes++
		if writes == 2 {
			return errors.New("disk full")
		}
		return orig(path, data)
	}
	if err := f.store.Migrate(); err == nil || !strings.Contains(err.Error(), "disk full") {
		t.Fatalf("Migrate = %v", err)
	}
	if f.settings.Snapshot().CompanionsMigrated || string(f.settingsBytes(t)) != string(original) {
		t.Fatal("a failed migration changed settings.json")
	}
	if list := f.store.List(""); !strings.Contains(list.MigrationError, "disk full") {
		t.Fatalf("the list must report the failure: %+v", list)
	}
	// The second companion's file was written, its index entry was not.
	if !f.store.Unmigrated(idB) || f.store.Unmigrated(idA) {
		t.Fatal("unmigrated state is wrong")
	}
	writeIndexFile = orig
	if err := f.store.Migrate(); err != nil {
		t.Fatal(err)
	}
	if got := f.userFiles(t); len(got) != 3 {
		t.Fatalf("the retry duplicated files: %v", got)
	}
	if f.store.Unmigrated(idB) || !f.settings.Snapshot().CompanionsMigrated || f.store.MigrationError() != nil {
		t.Fatal("the retry did not finish")
	}
}

func TestMigrationAdoptsAFileWrittenBeforeACrash(t *testing.T) {
	f := legacyFixture(t, `[{"id":"`+idA+`","name":"Reviewer","prompt":"Review."}]`)
	write(t, filepath.Join(f.store.UserDir(), "reviewer.md"), string(Create("Reviewer", "", "Review.")))
	if err := f.store.Migrate(); err != nil {
		t.Fatal(err)
	}
	if got := f.userFiles(t); !slices.Equal(got, []string{"reviewer.md"}) {
		t.Fatalf("files = %v", got)
	}
	if list := f.store.List(""); len(list.Companions) != 1 || list.Companions[0].ID != idA || len(list.Renamed) != 0 {
		t.Fatalf("list = %+v", list)
	}
}

func TestMigrationAvoidsUserFilesAndNames(t *testing.T) {
	f := legacyFixture(t, `[{"id":"`+idA+`","name":"Reviewer","prompt":"Review."},{"id":"`+idB+`","name":"`+norm.NFD.String("Ärger")+`","prompt":"x"}]`)
	// A hand-written file uses the slug, another one the name.
	write(t, filepath.Join(f.store.UserDir(), "reviewer.md"), agentFile("Other", "O"))
	write(t, filepath.Join(f.store.UserDir(), "mine.md"), agentFile("Reviewer", "Mine"))
	if err := f.store.Migrate(); err != nil {
		t.Fatal(err)
	}
	list := f.store.List("")
	var migrated Companion
	for _, c := range list.Companions {
		if c.ID == idA {
			migrated = c
		}
	}
	if migrated.Name != "Reviewer (2)" || migrated.File != "reviewer-2.md" {
		t.Fatalf("migrated = %+v", migrated)
	}
	if !slices.Contains(f.userFiles(t), norm.NFC.String("Ärger.md")) {
		t.Fatalf("file names must be NFC: %v", f.userFiles(t))
	}
	if len(list.Issues) != 0 {
		t.Fatalf("issues = %+v", list.Issues)
	}
}

func TestMigrationWaitsForReadableSettings(t *testing.T) {
	f := legacyFixture(t, legacyList(t))
	path := filepath.Join(f.home, ".brandy-agent", "settings.json")
	if err := os.Chmod(path, 0); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.Chmod(path, 0o600) })
	st, err := settings.Open(filepath.Join(f.home, ".brandy-agent"))
	if err == nil {
		t.Skip("the settings file is still readable (running as root)")
	}
	store := New(st, f.agentDir)
	if err := store.Migrate(); err == nil || !strings.Contains(err.Error(), "could not be read") {
		t.Fatalf("Migrate = %v", err)
	}
	if len(f.userFiles(t)) != 0 {
		t.Fatal("files were written without readable settings")
	}
	if list := store.List(""); list.MigrationError == "" {
		t.Fatal("the list must report the postponed migration")
	}
}

func TestFreshProfileHasNothingToMigrate(t *testing.T) {
	f := newFixture(t)
	if err := f.store.Migrate(); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(f.home, ".brandy-agent", "settings.json")); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("a fresh profile must not write settings.json")
	}
}
