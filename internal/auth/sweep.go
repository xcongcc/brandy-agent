package auth

import (
	"errors"
	"fmt"
	"maps"
	"slices"
	"time"
)

// The job sweep that ends a cancelled login's console processes on Windows
// (P-090). The loop is untagged so every platform tests it against a fake
// job; term_windows.go provides the real one.

// procKey identifies a process across listings: a process id can be reused
// once its process exits, its creation time cannot.
type procKey struct {
	pid     uint32
	created uint64
}

// errProcGone reports that a listed process exited or left the job before
// the sweep opened it.
var errProcGone = errors.New("process is gone")

// sweepJob is what the sweep needs from a job.
type sweepJob interface {
	// list returns the ids of the processes in the job.
	list() ([]uint32, error)
	// open opens a listed process. It returns errProcGone when the process
	// exited or the id now belongs to a process outside the job.
	open(pid uint32) (sweepProc, error)
}

// sweepProc is an open process of the job.
type sweepProc interface {
	key() procKey
	// gui reports whether the image is a GUI application. An image that
	// cannot be read is not: the job holds only processes the login
	// started, so it is ended.
	gui() bool
	terminate() error
	// wait reports whether the process exited by deadline.
	wait(deadline time.Time) bool
	close()
}

// endTreePasses bounds how often the sweep lists the job again because the
// previous listing showed a process it had not handled yet.
const endTreePasses = 8

// endConsoleProcesses ends the console processes in job and waits until
// they have exited or deadline passes. Every process the sweep handled,
// ended, skipped as GUI, or found already exited, is remembered, so the
// sweep repeats only while a listing shows a process it has not seen: one
// that a process started before it was ended, even if that process then
// exited on its own.
func endConsoleProcesses(job sweepJob, deadline time.Time) error {
	seen := make(map[procKey]bool)
	// denied holds the processes that could not be opened in the last pass.
	var denied map[uint32]error
	for range endTreePasses {
		pids, err := job.list()
		if err != nil {
			return fmt.Errorf("list login processes: %w", err)
		}
		denied = make(map[uint32]error)
		var errs []error
		var ended []sweepProc
		found := false
		for _, pid := range pids {
			p, err := job.open(pid)
			if errors.Is(err, errProcGone) {
				continue
			}
			if err != nil {
				denied[pid] = err
				continue
			}
			k := p.key()
			if seen[k] {
				p.close()
				continue
			}
			seen[k] = true
			found = true
			if p.gui() {
				p.close()
				continue
			}
			// A process that already exited refuses termination; the
			// wait below tells that apart from a real failure.
			_ = p.terminate()
			ended = append(ended, p)
		}
		for _, p := range ended {
			if !p.wait(deadline) {
				errs = append(errs, fmt.Errorf("login process %d did not end", p.key().pid))
			}
			p.close()
		}
		if len(errs) > 0 {
			return errors.Join(errs...)
		}
		if !found {
			return openErrors(job, denied)
		}
	}
	return fmt.Errorf("end login processes: new console processes were still starting after %d passes", endTreePasses)
}

// openErrors reports the processes that could not be opened and are still
// in the job. An id that left the job belonged to a process that exited; it
// may now name an unrelated process the sweep cannot open.
func openErrors(job sweepJob, denied map[uint32]error) error {
	if len(denied) == 0 {
		return nil
	}
	pids, err := job.list()
	if err != nil {
		return fmt.Errorf("list login processes: %w", err)
	}
	var errs []error
	for _, pid := range slices.Sorted(maps.Keys(denied)) {
		if slices.Contains(pids, pid) {
			errs = append(errs, fmt.Errorf("open login process %d: %w", pid, denied[pid]))
		}
	}
	return errors.Join(errs...)
}
