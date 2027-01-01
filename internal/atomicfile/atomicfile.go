// Package atomicfile is brandy's one implementation of crash-safe file
// replacement and of the "<path>.lock" directory lock that pi also uses.
//
// Nothing here follows a symlink at the path it is given. A caller that keeps
// dotfile links working resolves the path with Resolve first.
package atomicfile

import (
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"sync"
	"time"
)

// beforeRename, when set by a test, runs after the temp file is complete and
// before it replaces path. A non-nil error aborts the write.
var beforeRename func(tmp string) error

// WriteFile replaces path with data. It writes a temp file in path's
// directory, fsyncs it, sets perm exactly (not subject to umask), renames it
// over path, then fsyncs the directory (skipped on Windows). It replaces the
// entry named path: a symlink there is replaced, not followed. The directory
// must exist. If an error is returned, path is unchanged and the temp file is
// removed. A directory-fsync failure after a successful rename is not
// returned: the file was already replaced, and reporting failure would make
// callers keep stale in-memory state.
func WriteFile(path string, data []byte, perm fs.FileMode) error {
	tmp, err := writeTemp(path, data, perm)
	if err != nil {
		return err
	}
	defer os.Remove(tmp)
	if err := os.Rename(tmp, path); err != nil {
		return fmt.Errorf("replace %s: %w", filepath.Base(path), err)
	}
	syncDir(filepath.Dir(path))
	return nil
}

// CreateFile is WriteFile that never replaces: it publishes the synced temp
// file with a hard link and returns an error matching fs.ErrExist when path
// already exists. Concurrent creators therefore never overwrite each other.
func CreateFile(path string, data []byte, perm fs.FileMode) error {
	tmp, err := writeTemp(path, data, perm)
	if err != nil {
		return err
	}
	defer os.Remove(tmp)
	if err := os.Link(tmp, path); err != nil {
		return fmt.Errorf("create %s: %w", filepath.Base(path), err)
	}
	syncDir(filepath.Dir(path))
	return nil
}

func writeTemp(path string, data []byte, perm fs.FileMode) (string, error) {
	base := filepath.Base(path)
	f, err := os.CreateTemp(filepath.Dir(path), "."+base+".tmp-*")
	if err != nil {
		return "", fmt.Errorf("create temp file for %s: %w", base, err)
	}
	name := f.Name()
	err = f.Chmod(perm)
	if err == nil {
		_, err = f.Write(data)
	}
	if err == nil {
		err = f.Sync()
	}
	if closeErr := f.Close(); err == nil {
		err = closeErr
	}
	if err == nil && beforeRename != nil {
		err = beforeRename(name)
	}
	if err != nil {
		_ = os.Remove(name)
		return "", fmt.Errorf("write %s: %w", base, err)
	}
	return name, nil
}

// Resolve follows a symlink chain at path, including a final link whose
// target does not exist, so a write replaces the target and keeps the link.
func Resolve(path string) string {
	for i := 0; i < 16; i++ {
		info, err := os.Lstat(path)
		if err != nil || info.Mode()&os.ModeSymlink == 0 {
			return path
		}
		target, err := os.Readlink(path)
		if err != nil {
			return path
		}
		if !filepath.IsAbs(target) {
			target = filepath.Join(filepath.Dir(path), target)
		}
		path = filepath.Clean(target)
	}
	return path
}

// PermOf returns path's permission bits, or fallback when it does not exist.
func PermOf(path string, fallback fs.FileMode) fs.FileMode {
	if info, err := os.Stat(path); err == nil {
		return info.Mode().Perm()
	}
	return fallback
}

// ErrLocked is returned when the lock stays held past the wait.
var ErrLocked = errors.New("file is in use by another process")

// lockWait is how long WithLock waits for a lock another process holds. A lock
// older than staleLock was left by a crashed writer and is taken over.
var lockWait = 2 * time.Second

const staleLock = 30 * time.Second

// mkdir and rmdir create and remove the lock directory; a test replaces them
// to inject errors.
var (
	mkdir = os.Mkdir
	rmdir = os.Remove
)

// queues holds one *sync.Mutex per lock path: this process's own writers take
// turns on it before they take the lock directory.
var queues sync.Map

// WithLock runs fn while holding the "<path>.lock" directory. pi takes the
// same lock for its settings, so a concurrent pi write waits for brandy
// instead of losing a change. The caller creates path's directory. Writers in
// this process queue for as long as it takes; only a lock directory that stays,
// almost always another process's, runs out the wait and returns ErrLocked. fn
// must not lock the same path again, and the main thread must not wait here for
// a holder whose fn calls back into the main thread.
func WithLock(path string, fn func() error) error {
	lock := path + ".lock"
	queue, _ := queues.LoadOrStore(filepath.Clean(lock), new(sync.Mutex))
	mu := queue.(*sync.Mutex)
	mu.Lock()
	defer mu.Unlock()
	base := filepath.Base(path)
	deadline := time.Now().Add(lockWait)
	for {
		err := mkdir(lock, 0o700)
		if err == nil {
			break
		}
		exists := errors.Is(err, fs.ErrExist)
		if !exists && !mayBeReleasing(err) {
			return fmt.Errorf("lock %s: %w", base, err)
		}
		if exists {
			if info, statErr := os.Stat(lock); statErr == nil && time.Since(info.ModTime()) > staleLock {
				_ = os.RemoveAll(lock)
				continue
			}
		}
		if time.Now().After(deadline) {
			if !exists {
				// Still refused after the whole wait: a real error.
				return fmt.Errorf("lock %s: %w", base, err)
			}
			return fmt.Errorf("%s: %w; try again", base, ErrLocked)
		}
		time.Sleep(20 * time.Millisecond)
	}
	defer release(lock)
	return fn()
}

// release removes the lock directory. Windows refuses while another program,
// such as a virus scanner, has it open, and a lock left behind would block
// every write until it is stale, so the removal is tried again for a moment.
func release(lock string) {
	for range 25 {
		if err := rmdir(lock); err == nil || errors.Is(err, fs.ErrNotExist) {
			return
		}
		time.Sleep(20 * time.Millisecond)
	}
}
