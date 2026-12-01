//go:build unix

package gitx

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"syscall"
	"testing"
	"time"
)

// statusWithin fails the test when Status does not return within a few
// seconds, which is how an unbounded read of a device or FIFO shows up.
func statusWithin(t *testing.T, workspace string) Status {
	t.Helper()
	type result struct {
		st  Status
		err error
	}
	done := make(chan result, 1)
	go func() {
		st, err := New(allowAll).Status(context.Background(), workspace)
		done <- result{st, err}
	}()
	select {
	case r := <-done:
		if r.err != nil {
			t.Fatal(r.err)
		}
		return r.st
	case <-time.After(5 * time.Second):
		t.Fatal("Status did not return")
		return Status{}
	}
}

func diffWithin(t *testing.T, workspace, path string) (string, error) {
	t.Helper()
	type result struct {
		diff string
		err  error
	}
	done := make(chan result, 1)
	go func() {
		diff, err := New(allowAll).Diff(context.Background(), workspace, path)
		done <- result{diff, err}
	}()
	select {
	case r := <-done:
		return r.diff, r.err
	case <-time.After(5 * time.Second):
		t.Fatalf("Diff(%q) did not return", path)
		return "", nil
	}
}

func TestUntrackedReadsStayInsideRepositoryAndRegularFiles(t *testing.T) {
	dir := newRepo(t, "a.txt")
	outside := filepath.Join(t.TempDir(), "secret.txt")
	writeFile(t, outside, "one\ntwo\nthree\n")
	if err := os.Symlink(outside, filepath.Join(dir, "outside-link")); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink("/dev/zero", filepath.Join(dir, "zero-link")); err != nil {
		t.Fatal(err)
	}
	if err := syscall.Mkfifo(filepath.Join(dir, "pipe"), 0o600); err != nil {
		t.Fatal(err)
	}
	writeFile(t, filepath.Join(dir, "big.txt"), string(make([]byte, maxReadBytes+1)))
	writeFile(t, filepath.Join(dir, "ok.txt"), "x\ny\n")

	st := statusWithin(t, dir)
	rows := map[string]File{}
	for _, f := range st.Files {
		rows[f.Path] = f
	}
	if rows["ok.txt"].Additions != 2 {
		t.Fatalf("regular untracked file not counted: %#v", st.Files)
	}
	for _, path := range []string{"outside-link", "zero-link", "big.txt"} {
		f, ok := rows[path]
		if !ok || f.Status != "??" || f.Additions != 0 {
			t.Fatalf("%s row = %#v (files %#v)", path, f, st.Files)
		}
	}

	for _, path := range []string{"outside-link", "zero-link", "pipe", "big.txt"} {
		diff, err := diffWithin(t, dir, path)
		if !errors.Is(err, errUnreadable) || diff != "" {
			t.Fatalf("Diff(%q) = %q, %v; want the unreadable placeholder", path, diff, err)
		}
	}
	if diff, err := diffWithin(t, dir, "ok.txt"); err != nil || diff != "@@ -0,0 +1,3 @@\n+x\n+y\n+\n" {
		t.Fatalf("Diff(ok.txt) = %q, %v", diff, err)
	}
}

// openVerified must refuse a path whose file changed after it was checked:
// another regular file, a FIFO (without blocking), or a symlink.
func TestOpenVerifiedRefusesSwappedPath(t *testing.T) {
	dir := t.TempDir()
	a := filepath.Join(dir, "a.txt")
	b := filepath.Join(dir, "b.txt")
	writeFile(t, a, "a\n")
	writeFile(t, b, "b\n")
	checkedA, err := os.Lstat(a)
	if err != nil {
		t.Fatal(err)
	}

	if f, err := openVerified(a, checkedA); err != nil {
		t.Fatalf("unchanged file refused: %v", err)
	} else {
		f.Close()
	}
	if _, err := openVerified(b, checkedA); !errors.Is(err, errUnreadable) {
		t.Fatalf("different file: err = %v, want errUnreadable", err)
	}

	pipe := filepath.Join(dir, "pipe")
	if err := syscall.Mkfifo(pipe, 0o600); err != nil {
		t.Fatal(err)
	}
	done := make(chan error, 1)
	go func() {
		f, err := openVerified(pipe, checkedA)
		if f != nil {
			f.Close()
		}
		done <- err
	}()
	select {
	case err := <-done:
		if !errors.Is(err, errUnreadable) {
			t.Fatalf("FIFO: err = %v, want errUnreadable", err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("opening a FIFO blocked")
	}

	link := filepath.Join(dir, "link")
	if err := os.Symlink(a, link); err != nil {
		t.Fatal(err)
	}
	if f, err := openVerified(link, checkedA); err == nil {
		f.Close()
		t.Fatal("symlink to the checked file was followed")
	}
}
