package settings

import (
	"bytes"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestCompanionMigrationFlag(t *testing.T) {
	for _, tc := range []struct {
		name, file string
		want       bool
	}{
		{"fresh profile", "", true},
		{"version 7", `{"version":7,"companions":[]}`, false},
		{"version 4 without a list", `{"version":4}`, false},
		{"version 8 not yet migrated", `{"version":8,"companionsMigrated":false}`, false},
		{"version 8 migrated", `{"version":8,"companionsMigrated":true}`, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			dir := t.TempDir()
			if tc.file != "" {
				if err := os.WriteFile(filepath.Join(dir, "settings.json"), []byte(tc.file), 0o600); err != nil {
					t.Fatal(err)
				}
			}
			s, err := Open(dir)
			if err != nil {
				t.Fatal(err)
			}
			cfg := s.Snapshot()
			if cfg.Version != Version || cfg.CompanionsMigrated != tc.want {
				t.Fatalf("version %d, migrated %v; want %d, %v", cfg.Version, cfg.CompanionsMigrated, Version, tc.want)
			}
		})
	}
	if !Defaults().CompanionsMigrated {
		t.Fatal("a new profile has nothing to migrate")
	}
}

func TestLegacyCompanionListIsKeptExactly(t *testing.T) {
	dir := t.TempDir()
	list := `[{"id":"176bf29c-1ddf-4ed2-afc9-2ff46b2d6535","name":"Name","prompt":"Prompt","avatar":{"url":"x"},"extra":1},"junk"]`
	file := `{"version":7,"companions":` + list + `}`
	if err := os.WriteFile(filepath.Join(dir, "settings.json"), []byte(file), 0o600); err != nil {
		t.Fatal(err)
	}
	s, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	if err := s.Update(func(c *Settings) error { c.CompanionsMigrated = true; return nil }); err != nil {
		t.Fatal(err)
	}
	data, err := os.ReadFile(filepath.Join(dir, "settings.json"))
	if err != nil {
		t.Fatal(err)
	}
	// MarshalIndent re-indents the kept value; its content is unchanged.
	var compact bytes.Buffer
	for _, line := range strings.Split(string(data), "\n") {
		compact.WriteString(strings.TrimSpace(line))
	}
	if !strings.Contains(strings.ReplaceAll(compact.String(), `": `, `":`), `"companions":`+list) {
		t.Fatalf("the companion list changed: %s", data)
	}
	got, err := LegacyCompanions(s.Snapshot())
	if err != nil {
		t.Fatal(err)
	}
	want := []Companion{{ID: "176bf29c-1ddf-4ed2-afc9-2ff46b2d6535", Name: "Name", Prompt: "Prompt"}, {}}
	if len(got) != 2 || got[0] != want[0] || got[1] != want[1] {
		t.Fatalf("legacy companions = %+v", got)
	}
}

func TestLegacyCompanionsRejectsANonList(t *testing.T) {
	if got, err := LegacyCompanions(Settings{}); err != nil || got != nil {
		t.Fatalf("a missing list is empty, got %v %v", got, err)
	}
	if got, err := LegacyCompanions(Settings{Companions: []byte("null")}); err != nil || len(got) != 0 {
		t.Fatalf("a null list is empty, got %v %v", got, err)
	}
	if _, err := LegacyCompanions(Settings{Companions: []byte(`{"a":1}`)}); err == nil {
		t.Fatal("an object is not a companion list")
	}
}
