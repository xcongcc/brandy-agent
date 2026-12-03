package companions

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"unicode/utf8"

	"golang.org/x/text/unicode/norm"
)

func TestSlug(t *testing.T) {
	for _, tc := range []struct{ in, want string }{
		{"Code Reviewer", "code-reviewer"},
		{"  --Lint!!  ", "lint"},
		{"代码 审查", "代码-审查"},
		{"Ärger", "Ärger"},
		{"Ärger", "Ärger"}, // decomposed input is stored composed
		{"...", "companion"},
		{"", "companion"},
		{"CON", "con-companion"},
		{"lpt1", "lpt1-companion"},
		{"COM0", "com0"},
		{"Skill", "skill-companion"},
		{"a.b", "a-b"},
	} {
		if got := Slug(tc.in); got != tc.want {
			t.Errorf("Slug(%q) = %q, want %q", tc.in, got, tc.want)
		}
	}
	long := Slug(strings.Repeat("名", 100))
	if utf8.RuneCountInString(long) != maxSlug {
		t.Fatalf("slug length = %d", utf8.RuneCountInString(long))
	}
}

func TestCreateUniqueAvoidsCaseAndNormalizationCollisions(t *testing.T) {
	dir := t.TempDir()
	// A file system that stores decomposed names (macOS) and differs only
	// in case must still count as taken.
	for _, name := range []string{"Reviewer.md", norm.NFD.String("ärger.md")} {
		if err := os.WriteFile(filepath.Join(dir, name), []byte("x"), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	got, err := createUnique(dir, "reviewer", []byte("a"))
	if err != nil || got != "reviewer-2.md" {
		t.Fatalf("createUnique = %q, %v", got, err)
	}
	got, err = createUnique(dir, "Ärger", []byte("b"))
	if err != nil || got != "Ärger-2.md" {
		t.Fatalf("createUnique = %q, %v", got, err)
	}
}

func TestCreateUniqueNeverReplaces(t *testing.T) {
	dir := t.TempDir()
	// The directory listing misses a file created concurrently; the
	// exclusive create catches it.
	orig := atomicCreate
	t.Cleanup(func() { atomicCreate = orig })
	atomicCreate = func(path string, data []byte) error {
		if filepath.Base(path) == "a.md" {
			if err := os.WriteFile(path, []byte("theirs"), 0o644); err != nil {
				return err
			}
		}
		return orig(path, data)
	}
	got, err := createUnique(dir, "a", []byte("mine"))
	if err != nil || got != "a-2.md" {
		t.Fatalf("createUnique = %q, %v", got, err)
	}
	if data, _ := os.ReadFile(filepath.Join(dir, "a.md")); string(data) != "theirs" {
		t.Fatal("an existing file was replaced")
	}
}
