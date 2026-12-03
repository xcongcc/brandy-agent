package atomicfile

import (
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"syscall"
	"testing"
	"time"
)

// denyMkdir makes the first n lock Mkdir calls fail with ERROR_ACCESS_DENIED,
// as Windows does while a removed lock directory still has an open handle;
// n < 0 denies every call. It returns a pointer to the number of calls.
func denyMkdir(t *testing.T, n int) *int {
	t.Helper()
	calls := 0
	mkdir = func(name string, perm fs.FileMode) error {
		calls++
		if n < 0 || calls <= n {
			return &fs.PathError{Op: "mkdir", Path: name, Err: syscall.ERROR_ACCESS_DENIED}
		}
		return os.Mkdir(name, perm)
	}
	t.Cleanup(func() { mkdir = os.Mkdir })
	return &calls
}

func TestWithLockReturnsAccessDeniedAfterTheWait(t *testing.T) {
	saved := lockWait
	lockWait = 100 * time.Millisecond
	t.Cleanup(func() { lockWait = saved })
	calls := denyMkdir(t, -1)
	path := filepath.Join(t.TempDir(), "settings.json")
	ran := false
	start := time.Now()
	err := WithLock(path, func() error { ran = true; return nil })
	waited := time.Since(start)
	if ran || errors.Is(err, ErrLocked) || !errors.Is(err, syscall.ERROR_ACCESS_DENIED) {
		t.Fatalf("ran = %v, err = %v; want the access error, not ErrLocked", ran, err)
	}
	if waited < lockWait || *calls < 2 {
		t.Fatalf("returned after %v and %d attempts; want a retry for the whole wait of %v", waited, *calls, lockWait)
	}
}

func TestWithLockWaitsForAReleasingLock(t *testing.T) {
	calls := denyMkdir(t, 2)
	path := filepath.Join(t.TempDir(), "settings.json")
	ran := false
	if err := WithLock(path, func() error { ran = true; return nil }); err != nil || !ran {
		t.Fatalf("ran = %v, err = %v", ran, err)
	}
	if *calls != 3 {
		t.Fatalf("mkdir calls = %d, want 3", *calls)
	}
	if _, err := os.Stat(path + ".lock"); !os.IsNotExist(err) {
		t.Fatal("lock was not released")
	}
}
