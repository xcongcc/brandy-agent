package pitest

import (
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"runtime"
	"syscall"
	"testing"
)

func TestInstallReadOnly(t *testing.T) {
	self, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	source, err := os.Stat(self)
	if err != nil {
		t.Fatal(err)
	}
	dir := t.TempDir()
	path := filepath.Join(dir, "pi")
	wantPath := path
	if runtime.GOOS == "windows" {
		wantPath += ".exe"
	}
	if got := InstallReadOnly(t, path); got != wantPath {
		t.Fatalf("installed at %q, want %q", got, wantPath)
	}
	AssertReadOnlyInstall(t, wantPath)
	after, err := os.Stat(self)
	if err != nil {
		t.Fatal(err)
	}
	if after.Mode() != source.Mode() {
		t.Fatalf("install changed the running executable's mode: %v -> %v", source.Mode(), after.Mode())
	}
}

func TestLinkOrCopyExecutableFallback(t *testing.T) {
	for _, tc := range []struct {
		name string
		code syscall.Errno
		copy bool
	}{
		{"cross-device", syscall.EXDEV, true},
		{"not-supported", syscall.ENOTSUP, true},
		{"permission-denied", syscall.EACCES, false},
		{"operation-not-permitted", syscall.EPERM, false},
		{"io-error", syscall.EIO, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			dir := t.TempDir()
			src, dst := filepath.Join(dir, "original"), filepath.Join(dir, "pi")
			const contents = "fixture contents"
			if err := os.WriteFile(src, []byte(contents), 0o600); err != nil {
				t.Fatal(err)
			}
			linkErr := &os.LinkError{Op: "link", Old: src, New: dst, Err: tc.code}
			err := linkOrCopyExecutable(src, dst, func(old, new string) error {
				if old != src || new != dst {
					t.Fatalf("link(%q, %q), want (%q, %q)", old, new, src, dst)
				}
				return linkErr
			})
			if !tc.copy {
				if err != linkErr {
					t.Fatalf("got %v, want unchanged link error %v", err, linkErr)
				}
				if _, err := os.Lstat(dst); !errors.Is(err, fs.ErrNotExist) {
					t.Fatalf("destination should not exist after rejected link: %v", err)
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			if got, err := os.ReadFile(dst); err != nil || string(got) != contents {
				t.Fatalf("fallback copy = %q, %v; want %q", got, err, contents)
			}
			source, err := os.Stat(src)
			if err != nil {
				t.Fatal(err)
			}
			installed, err := os.Lstat(dst)
			if err != nil {
				t.Fatal(err)
			}
			if !installed.Mode().IsRegular() || os.SameFile(source, installed) {
				t.Fatal("fallback did not create a dedicated copy")
			}
		})
	}
}
