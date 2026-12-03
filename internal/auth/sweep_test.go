package auth

import (
	"errors"
	"slices"
	"strings"
	"testing"
	"time"
)

// fakeJob is a job whose processes change as the sweep acts on them.
type fakeJob struct {
	members []*fakeProc
	// denied makes open fail for these ids with access denied.
	denied map[uint32]bool
	// onOpenDenied runs when open is refused, before it returns.
	onOpenDenied func(pid uint32)
	lists        int
}

type fakeProc struct {
	job        *fakeJob
	k          procKey
	isGUI      bool
	exited     bool
	terminated bool
	// onTerminate runs instead of ending the process, like a process that
	// exits on its own and starts a child first.
	onTerminate func(p *fakeProc) error
}

func (j *fakeJob) add(p *fakeProc) *fakeProc {
	p.job = j
	j.members = append(j.members, p)
	return p
}

func (j *fakeJob) exit(p *fakeProc) {
	p.exited = true
	j.members = slices.DeleteFunc(j.members, func(m *fakeProc) bool { return m == p })
}

func (j *fakeJob) list() ([]uint32, error) {
	j.lists++
	var pids []uint32
	for _, p := range j.members {
		pids = append(pids, p.k.pid)
	}
	return pids, nil
}

func (j *fakeJob) open(pid uint32) (sweepProc, error) {
	if j.denied[pid] {
		if j.onOpenDenied != nil {
			j.onOpenDenied(pid)
		}
		return nil, errors.New("access denied")
	}
	for _, p := range j.members {
		if p.k.pid == pid {
			return p, nil
		}
	}
	return nil, errProcGone
}

func (p *fakeProc) key() procKey { return p.k }
func (p *fakeProc) gui() bool    { return p.isGUI }
func (p *fakeProc) close()       {}

func (p *fakeProc) terminate() error {
	if p.onTerminate != nil {
		return p.onTerminate(p)
	}
	if p.exited {
		return errors.New("access denied")
	}
	p.terminated = true
	p.job.exit(p)
	return nil
}

func (p *fakeProc) wait(time.Time) bool { return p.exited }

func sweep(t *testing.T, j *fakeJob) error {
	t.Helper()
	return endConsoleProcesses(j, time.Now().Add(time.Second))
}

// A process that starts a child and exits on its own between the listing
// and its termination (cmd /c start, then exit): the next listing shows the
// child, which the sweep must end.
func TestSweepEndsTheChildOfAProcessThatExitedOnItsOwn(t *testing.T) {
	j := &fakeJob{}
	child := &fakeProc{k: procKey{pid: 20, created: 2}}
	j.add(&fakeProc{k: procKey{pid: 10, created: 1}, onTerminate: func(p *fakeProc) error {
		j.add(child)
		j.exit(p)
		return errors.New("access denied")
	}})
	if err := sweep(t, j); err != nil {
		t.Fatal(err)
	}
	if !child.terminated {
		t.Fatal("the child of the process that exited on its own is still running")
	}
}

func TestSweepEndsAProcessThatReusedAHandledID(t *testing.T) {
	j := &fakeJob{}
	reused := &fakeProc{k: procKey{pid: 10, created: 2}}
	j.add(&fakeProc{k: procKey{pid: 10, created: 1}, onTerminate: func(p *fakeProc) error {
		j.exit(p)
		j.add(reused)
		return errors.New("access denied")
	}})
	if err := sweep(t, j); err != nil {
		t.Fatal(err)
	}
	if !reused.terminated {
		t.Fatal("a new process with a handled id is still running")
	}
}

func TestSweepKeepsGUIAndAlreadyExitedProcessesWithoutUsingPasses(t *testing.T) {
	j := &fakeJob{}
	browser := j.add(&fakeProc{k: procKey{pid: 1, created: 1}, isGUI: true})
	// It exited but stays listed until its last handle closes.
	gone := j.add(&fakeProc{k: procKey{pid: 2, created: 1}, exited: true})
	console := j.add(&fakeProc{k: procKey{pid: 3, created: 1}})
	if err := sweep(t, j); err != nil {
		t.Fatal(err)
	}
	if browser.terminated || gone.terminated || !console.terminated {
		t.Fatalf("browser ended %v, exited process ended %v, console process ended %v", browser.terminated, gone.terminated, console.terminated)
	}
	if j.lists != 2 {
		t.Fatalf("listed the job %d times, want 2", j.lists)
	}
}

func TestSweepReportsProcessesStillStartingAfterItsPasses(t *testing.T) {
	j := &fakeJob{}
	next := uint32(100)
	var spawn func(p *fakeProc) error
	spawn = func(p *fakeProc) error {
		next++
		j.add(&fakeProc{k: procKey{pid: next, created: 1}, onTerminate: spawn})
		j.exit(p)
		return nil
	}
	j.add(&fakeProc{k: procKey{pid: next, created: 1}, onTerminate: spawn})
	err := sweep(t, j)
	if err == nil || !strings.Contains(err.Error(), "after 8 passes") {
		t.Fatalf("error = %v, want the pass limit", err)
	}
}

func TestSweepReportsAProcessThatDoesNotEnd(t *testing.T) {
	j := &fakeJob{}
	j.add(&fakeProc{k: procKey{pid: 7, created: 1}, onTerminate: func(*fakeProc) error { return errors.New("access denied") }})
	if err := sweep(t, j); err == nil || !strings.Contains(err.Error(), "login process 7 did not end") {
		t.Fatalf("error = %v, want process 7 not ended", err)
	}
}

func TestSweepReportsAnOpenFailureOnlyForAProcessStillInTheJob(t *testing.T) {
	t.Run("id reused outside the job", func(t *testing.T) {
		j := &fakeJob{denied: map[uint32]bool{5: true}}
		listed := j.add(&fakeProc{k: procKey{pid: 5, created: 1}})
		// The listed process exits; its id now names a protected process.
		j.onOpenDenied = func(uint32) { j.exit(listed) }
		if err := sweep(t, j); err != nil {
			t.Fatalf("error = %v, want none for an id that left the job", err)
		}
	})
	t.Run("still in the job", func(t *testing.T) {
		j := &fakeJob{denied: map[uint32]bool{5: true}}
		j.add(&fakeProc{k: procKey{pid: 5, created: 1}})
		if err := sweep(t, j); err == nil || !strings.Contains(err.Error(), "open login process 5") {
			t.Fatalf("error = %v, want the open failure", err)
		}
	})
}
