package pitest

import (
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"testing"
)

func TestLinkOrCopyExecutableRealErrors(t *testing.T) {
	dir := t.TempDir()
	src, occupied := filepath.Join(dir, "original"), filepath.Join(dir, "occupied")
	if err := os.WriteFile(src, []byte("original"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(occupied, []byte("keep me"), 0o600); err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		name, src, dst string
		want           error
	}{
		{"collision", src, occupied, fs.ErrExist},
		{"missing-source", filepath.Join(dir, "missing"), filepath.Join(dir, "pi"), fs.ErrNotExist},
		{"missing-parent", src, filepath.Join(dir, "missing", "pi"), fs.ErrNotExist},
	} {
		t.Run(tc.name, func(t *testing.T) {
			err := linkOrCopyExecutable(tc.src, tc.dst, os.Link)
			var linkErr *os.LinkError
			if !errors.Is(err, tc.want) || !errors.As(err, &linkErr) || linkErr.Old != tc.src || linkErr.New != tc.dst {
				t.Fatalf("got %v, want link error %v for %q -> %q", err, tc.want, tc.src, tc.dst)
			}
		})
	}
	if got, err := os.ReadFile(occupied); err != nil || string(got) != "keep me" {
		t.Fatalf("occupied destination changed: %q, %v", got, err)
	}
}
