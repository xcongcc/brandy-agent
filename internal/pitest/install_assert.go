package pitest

import (
	"errors"
	"os"
	"runtime"
	"syscall"
	"testing"
)

// AssertReadOnlyInstall checks that InstallReadOnly used a hard link when
// supported. The caller owns path and the unused path+".link-control" sibling
// inside its t.TempDir.
func AssertReadOnlyInstall(t *testing.T, path string) {
	t.Helper()
	self, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	source, err := os.Stat(self)
	if err != nil {
		t.Fatal(err)
	}
	installed, err := os.Lstat(path)
	if err != nil {
		t.Fatal(err)
	}
	wantSameFile := false
	if runtime.GOOS == "darwin" {
		// The build directory and TempDir can be on different volumes.
		err := os.Link(self, path+".link-control")
		switch {
		case err == nil:
			wantSameFile = true
		case errors.Is(err, syscall.EXDEV), errors.Is(err, syscall.ENOTSUP):
		default:
			t.Fatalf("link capability control for %q: %v", path, err)
		}
	}
	if same := os.SameFile(source, installed); !installed.Mode().IsRegular() || same != wantSameFile {
		t.Fatalf("fixture %q: mode %v, same file %t; want regular file, same file %t", path, installed.Mode(), same, wantSameFile)
	}
}
