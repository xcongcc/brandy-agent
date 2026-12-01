package settings

import (
	"bytes"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"

	"brandy-agent/internal/atomicfile"
)

func TestCompanionDefaultsAndMigration(t *testing.T) {
	for _, old := range []string{"", `{"version":3,"theme":"dark"}`, `{"version":4,"companions":null}`} {
		dir := t.TempDir()
		if old != "" {
			if err := os.WriteFile(filepath.Join(dir, "settings.json"), []byte(old), 0o600); err != nil {
				t.Fatal(err)
			}
		}
		s, err := Open(dir)
		if err != nil {
			t.Fatal(err)
		}
		cfg := s.Snapshot()
		data, err := json.Marshal(cfg)
		if err != nil {
			t.Fatal(err)
		}
		if cfg.Version != Version || !bytes.Contains(data, []byte(`"companions":[]`)) {
			t.Fatalf("expected the current schema and an empty list for %q, got %s", old, data)
		}
	}
}

func TestCompanionCreateUpdateDelete(t *testing.T) {
	dir := t.TempDir()
	s, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	a, err := s.SaveCompanion("", "  花  ", "  keep newlines\n", "")
	if err != nil {
		t.Fatal(err)
	}
	if !regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$`).MatchString(a.ID) || a.Name != "花" || a.Prompt != "  keep newlines\n" {
		t.Fatalf("unexpected created companion: %+v", a)
	}
	b, err := s.SaveCompanion("", "花", "another prompt", "")
	if err != nil {
		t.Fatal(err)
	}
	if b.ID == a.ID {
		t.Fatal("distinct companions (even with the same name) need distinct ids")
	}
	after, err := s.SaveCompanion(a.ID, strings.Repeat("🌸", 80), strings.Repeat("🌸", 16000), "")
	if err != nil {
		t.Fatal(err)
	}
	if a.ID != after.ID {
		t.Fatal("updating changed the companion id")
	}
	if err := s.DeleteCompanion(b.ID); err != nil {
		t.Fatal(err)
	}
	reopened, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	got := reopened.Snapshot().Companions
	if len(got) != 1 || got[0] != after || !reopened.HasCompanion(a.ID) || reopened.HasCompanion(b.ID) {
		t.Fatal("saved update or delete did not round-trip")
	}
	got[0] = Companion{}
	if reopened.Snapshot().Companions[0] != after {
		t.Fatal("snapshot changes leaked into the store")
	}
}

func TestCompanionInvalidMutationsLeaveSettingsUnchanged(t *testing.T) {
	s, err := Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	a, err := s.SaveCompanion("", "Name", "Prompt", "")
	if err != nil {
		t.Fatal(err)
	}
	before, err := os.ReadFile(s.Path())
	if err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct{ name, id, label, prompt string }{
		{"invalid id", "a", "Name", "Prompt"},
		{"unknown id", "fb46dd40-3dbe-4c1f-a718-2a9182695c16", "Name", "Prompt"},
		{"blank name", a.ID, "　", "Prompt"},
		{"long name", a.ID, strings.Repeat("🌸", 81), "Prompt"},
		{"blank prompt", a.ID, "Name", " \n\t"},
		{"long prompt", a.ID, "Name", strings.Repeat("🌸", 16001)},
		{"invalid encoding", a.ID, "Name", "\xff"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if _, err := s.SaveCompanion(tc.id, tc.label, tc.prompt, ""); err == nil {
				t.Fatal("accepted invalid save")
			}
		})
	}
	for _, id := range []string{"", "a", "fb46dd40-3dbe-4c1f-a718-2a9182695c16"} {
		if err := s.DeleteCompanion(id); err == nil {
			t.Fatalf("accepted deleting an invalid or unknown id: %q", id)
		}
	}
	if err := s.Update(func(c *Settings) error {
		c.Companions[0].Name = "discard this"
		return errors.New("reject edit")
	}); err == nil {
		t.Fatal("Update must propagate validation errors")
	}
	if got := s.Snapshot().Companions; len(got) != 1 || got[0] != a {
		t.Fatal("invalid edits modified the in-memory settings")
	}
	after, err := os.ReadFile(s.Path())
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(before, after) {
		t.Fatal("invalid edits modified settings on disk")
	}
}

func TestCompanionFailedWriteDoesNotPublishChanges(t *testing.T) {
	dir := t.TempDir()
	s, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	a, err := s.SaveCompanion("", "Name", "Prompt", "")
	if err != nil {
		t.Fatal(err)
	}
	saved := readFile(t, filepath.Join(dir, "settings.json"))
	writeFile = func(string, []byte, os.FileMode) error { return errors.New("disk full") }
	t.Cleanup(func() { writeFile = atomicfile.WriteFile })
	if _, err := s.SaveCompanion(a.ID, "Changed", "Changed", ""); err == nil {
		t.Fatal("expected write failure on edit")
	}
	if err := s.DeleteCompanion(a.ID); err == nil {
		t.Fatal("expected write failure on delete")
	}
	if got := s.Snapshot().Companions; len(got) != 1 || got[0] != a {
		t.Fatal("failed writes modified the in-memory settings")
	}
	if got := readFile(t, filepath.Join(dir, "settings.json")); got != saved {
		t.Fatalf("failed writes changed the file: %s", got)
	}
}
