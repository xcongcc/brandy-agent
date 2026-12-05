package files

import (
	"os"
	"path/filepath"
	"testing"
)

func TestRankPrefersBasenamePrefix(t *testing.T) {
	base := "src/cache/watch.ts"
	other := "docs/rewatch-guide.md"
	if rank(base, "watch") <= rank(other, "watch") {
		t.Fatalf("expected basename watch match to rank higher: %d vs %d", rank(base, "watch"), rank(other, "watch"))
	}
	if rank("src/cache/watcher.ts", "watch") <= 0 {
		t.Fatal("want a match")
	}
	if rank("src/cache/watch.ts", "zzz") != 0 {
		t.Fatal("unexpected match")
	}
}

func TestReadUTF8Preview(t *testing.T) {
	workspace := t.TempDir()
	const text = "Aé中🌻Z"
	if err := os.WriteFile(filepath.Join(workspace, "text.txt"), []byte(text), 0o600); err != nil {
		t.Fatal(err)
	}
	for limit, want := range []string{"A", "A", "Aé", "Aé", "Aé", "Aé中", "Aé中", "Aé中", "Aé中", "Aé中🌻", text, text} {
		limit++
		view, err := New(nil).Read(workspace, "text.txt", limit)
		if err != nil {
			t.Fatal(err)
		}
		if view.Text != want || view.Size != int64(len(text)) || view.Truncated != (limit < len(text)) || view.Binary {
			t.Errorf("limit %d: view = %+v, want text %q, size %d, truncated %v, binary false", limit, view, want, len(text), limit < len(text))
		}
	}
}

func TestReadStaysInsideWorkspaceAfterSymlinks(t *testing.T) {
	workspace := t.TempDir()
	outside := filepath.Join(t.TempDir(), "secret.txt")
	if err := os.WriteFile(outside, []byte("secret"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(outside, filepath.Join(workspace, "escape")); err != nil {
		t.Skipf("symlinks unavailable: %v", err)
	}
	if _, err := New(nil).Read(workspace, "escape", 0); err == nil {
		t.Fatal("reading a symlink outside the workspace must fail")
	}

	if err := os.WriteFile(filepath.Join(workspace, "real.txt"), []byte("real"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(filepath.Join(workspace, "real.txt"), filepath.Join(workspace, "alias")); err != nil {
		t.Fatal(err)
	}
	view, err := New(nil).Read(workspace, "alias", 0)
	if err != nil {
		t.Fatal(err)
	}
	if view.Text != "real" {
		t.Fatalf("text = %q", view.Text)
	}
}
