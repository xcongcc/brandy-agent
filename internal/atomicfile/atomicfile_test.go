package atomicfile

import (
	"bytes"
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"runtime"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func assertNoTemp(t *testing.T, dir string) {
	t.Helper()
	matches, err := filepath.Glob(filepath.Join(dir, ".*.tmp-*"))
	if err != nil {
		t.Fatal(err)
	}
	if len(matches) != 0 {
		t.Fatalf("temp files left: %v", matches)
	}
}

func TestWriteFileCreatesAndReplaces(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "a.json")
	var seen string
	beforeRename = func(tmp string) error { seen = tmp; return nil }
	t.Cleanup(func() { beforeRename = nil })
	if err := WriteFile(path, []byte("one"), 0o600); err != nil {
		t.Fatal(err)
	}
	if filepath.Dir(seen) != dir {
		t.Fatalf("temp file %s is not in %s", seen, dir)
	}
	if err := WriteFile(path, []byte("two"), 0o600); err != nil {
		t.Fatal(err)
	}
	if data, _ := os.ReadFile(path); string(data) != "two" {
		t.Fatalf("content = %q", data)
	}
	assertNoTemp(t, dir)
}

func TestWriteFileFailureKeepsOriginal(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "a.json")
	if err := os.WriteFile(path, []byte("original"), 0o600); err != nil {
		t.Fatal(err)
	}
	boom := errors.New("boom")
	beforeRename = func(string) error { return boom }
	err := WriteFile(path, []byte("new"), 0o600)
	beforeRename = nil
	if !errors.Is(err, boom) {
		t.Fatalf("err = %v", err)
	}
	if data, _ := os.ReadFile(path); string(data) != "original" {
		t.Fatalf("content = %q", data)
	}
	assertNoTemp(t, dir)

	// A rename that fails (a non-empty directory at the path) also leaves no
	// temp file behind.
	target := filepath.Join(dir, "busy")
	if err := os.MkdirAll(filepath.Join(target, "child"), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := WriteFile(target, []byte("x"), 0o600); err == nil {
		t.Fatal("want error replacing a non-empty directory")
	}
	assertNoTemp(t, dir)
}

func TestWriteFileSetsExactPerm(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("permission bits are POSIX only")
	}
	dir := t.TempDir()
	withUmask(t, 0o077)
	for _, perm := range []fs.FileMode{0o644, 0o600} {
		path := filepath.Join(dir, perm.String())
		if err := WriteFile(path, []byte("x"), perm); err != nil {
			t.Fatal(err)
		}
		if got := PermOf(path, 0); got != perm {
			t.Fatalf("perm = %v, want %v", got, perm)
		}
	}
	path := filepath.Join(dir, "narrow")
	if err := os.WriteFile(path, []byte("x"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(path, 0o644); err != nil {
		t.Fatal(err)
	}
	if err := WriteFile(path, []byte("y"), 0o600); err != nil {
		t.Fatal(err)
	}
	if got := PermOf(path, 0); got != 0o600 {
		t.Fatalf("perm = %v, want 0600", got)
	}
}

func TestPermOf(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("permission bits are POSIX only")
	}
	path := filepath.Join(t.TempDir(), "f")
	if got := PermOf(path, 0o644); got != 0o644 {
		t.Fatalf("missing file perm = %v", got)
	}
	if err := os.WriteFile(path, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(path, 0o640); err != nil {
		t.Fatal(err)
	}
	if got := PermOf(path, 0o644); got != 0o640 {
		t.Fatalf("perm = %v", got)
	}
}

func TestSymlinkPolicy(t *testing.T) {
	dir := t.TempDir()
	target := filepath.Join(dir, "target.json")
	link := filepath.Join(dir, "link.json")
	if err := os.WriteFile(target, []byte("target"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink("target.json", link); err != nil {
		t.Skip("symlinks unavailable:", err)
	}

	// Resolve then write: the link stays and the target is rewritten.
	if got := Resolve(link); got != target {
		t.Fatalf("Resolve = %s", got)
	}
	if err := WriteFile(Resolve(link), []byte("via link"), 0o600); err != nil {
		t.Fatal(err)
	}
	if info, err := os.Lstat(link); err != nil || info.Mode()&os.ModeSymlink == 0 {
		t.Fatal("link was replaced")
	}
	if data, _ := os.ReadFile(target); string(data) != "via link" {
		t.Fatalf("target = %q", data)
	}

	// A plain write replaces the link itself and leaves the target alone.
	if err := WriteFile(link, []byte("own"), 0o600); err != nil {
		t.Fatal(err)
	}
	if info, err := os.Lstat(link); err != nil || !info.Mode().IsRegular() {
		t.Fatal("link was not replaced by a regular file")
	}
	if data, _ := os.ReadFile(target); string(data) != "via link" {
		t.Fatalf("target changed: %q", data)
	}

	// A dangling link resolves to its missing target.
	dangling := filepath.Join(dir, "dangling.json")
	if err := os.Symlink("missing.json", dangling); err != nil {
		t.Fatal(err)
	}
	if got := Resolve(dangling); got != filepath.Join(dir, "missing.json") {
		t.Fatalf("Resolve dangling = %s", got)
	}
}

func TestCreateFileNeverReplaces(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "settings.json")
	if err := CreateFile(path, []byte("first"), 0o600); err != nil {
		t.Fatal(err)
	}
	err := CreateFile(path, []byte("second"), 0o600)
	if !errors.Is(err, fs.ErrExist) {
		t.Fatalf("err = %v, want ErrExist", err)
	}
	if data, _ := os.ReadFile(path); !bytes.Equal(data, []byte("first")) {
		t.Fatalf("content = %q", data)
	}
	assertNoTemp(t, dir)
}

func TestWithLockExcludes(t *testing.T) {
	path := filepath.Join(t.TempDir(), "settings.json")
	var active, maxActive, count int32
	var wg sync.WaitGroup
	errs := make(chan error, 8)
	for range 8 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			errs <- WithLock(path, func() error {
				n := atomic.AddInt32(&active, 1)
				for {
					m := atomic.LoadInt32(&maxActive)
					if n <= m || atomic.CompareAndSwapInt32(&maxActive, m, n) {
						break
					}
				}
				runtime.Gosched()
				atomic.AddInt32(&count, 1)
				atomic.AddInt32(&active, -1)
				return nil
			})
		}()
	}
	wg.Wait()
	close(errs)
	for err := range errs {
		if err != nil {
			t.Fatal(err)
		}
	}
	if maxActive != 1 || count != 8 {
		t.Fatalf("max concurrent = %d, count = %d", maxActive, count)
	}
	if _, err := os.Stat(path + ".lock"); !os.IsNotExist(err) {
		t.Fatal("lock was not released")
	}
}

func TestWithLockQueuesWritersOfThisProcess(t *testing.T) {
	saved := lockWait
	// Long enough for Windows to let go of the lock directory just removed.
	lockWait = 200 * time.Millisecond
	t.Cleanup(func() { lockWait = saved })
	path := filepath.Join(t.TempDir(), "models.json")
	errs := make(chan error, 4)
	for range 4 {
		go func() {
			// Each turn alone is longer than the wait for another process.
			errs <- WithLock(path, func() error {
				time.Sleep(lockWait * 3 / 2)
				return nil
			})
		}()
	}
	for range 4 {
		if err := <-errs; err != nil {
			t.Fatal(err)
		}
	}
}

func TestWithLockRetriesTheRelease(t *testing.T) {
	calls := 0
	rmdir = func(name string) error {
		if calls++; calls <= 2 {
			return &fs.PathError{Op: "remove", Path: name, Err: errors.New("in use")}
		}
		return os.Remove(name)
	}
	t.Cleanup(func() { rmdir = os.Remove })
	path := filepath.Join(t.TempDir(), "settings.json")
	if err := WithLock(path, func() error { return nil }); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(path + ".lock"); !os.IsNotExist(err) || calls != 3 {
		t.Fatalf("lock left behind after %d removals: %v", calls, err)
	}
}

func TestWithLockReplacesStaleLock(t *testing.T) {
	path := filepath.Join(t.TempDir(), "settings.json")
	lock := path + ".lock"
	if err := os.Mkdir(lock, 0o700); err != nil {
		t.Fatal(err)
	}
	old := time.Now().Add(-time.Minute)
	if err := os.Chtimes(lock, old, old); err != nil {
		t.Fatal(err)
	}
	ran := false
	if err := WithLock(path, func() error { ran = true; return nil }); err != nil || !ran {
		t.Fatalf("ran = %v, err = %v", ran, err)
	}
	if _, err := os.Stat(lock); !os.IsNotExist(err) {
		t.Fatal("lock was not released")
	}
}

func TestWithLockTimesOut(t *testing.T) {
	saved := lockWait
	lockWait = 50 * time.Millisecond
	t.Cleanup(func() { lockWait = saved })
	path := filepath.Join(t.TempDir(), "settings.json")
	if err := os.Mkdir(path+".lock", 0o700); err != nil {
		t.Fatal(err)
	}
	ran := false
	err := WithLock(path, func() error { ran = true; return nil })
	if !errors.Is(err, ErrLocked) || ran {
		t.Fatalf("ran = %v, err = %v", ran, err)
	}
	if _, err := os.Stat(path + ".lock"); err != nil {
		t.Fatal("a held lock was removed")
	}
}
