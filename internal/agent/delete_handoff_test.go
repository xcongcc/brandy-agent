package agent

import (
	"context"
	"errors"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"sync"
	"testing"
	"testing/synctest"

	"brandy-agent/internal/pitest"
)

func TestTrashSessionFileWaitsForWriter(t *testing.T) {
	path := filepath.Join(t.TempDir(), "chat.jsonl")
	synctest.Test(t, func(t *testing.T) {
		m := NewManager(nil, nil, func(Event) {})
		defer m.shutdown()
		p := &process{cmd: &exec.Cmd{}, stdin: handoffInput{io.Discard}, done: make(chan struct{})}
		s := &session{info: SessionInfo{ID: "previous", File: path}, proc: p, ready: true}
		m.mu.Lock()
		m.sessions[s.info.ID] = s
		m.mu.Unlock()
		called := false
		trash := func(string) error { called = true; return nil }
		for range 2 {
			if err := TrashSessionFile(t.Context(), m, path, trash); !errors.Is(err, errWriterStillLive) || called {
				t.Fatalf("trash before confirmed exit: %v, called=%v", err, called)
			}
		}
		close(p.done)
		if m.sessionExited(s.info.ID, s) {
			t.Fatal("detached writer was still registered on exit")
		}
		if got := RuntimeDiagnostics(m); len(got) != 0 {
			t.Fatalf("delete diagnostics = %v", got)
		}
		if err := TrashSessionFile(t.Context(), m, path, trash); err != nil || !called {
			t.Fatalf("trash after confirmed exit: %v, called=%v", err, called)
		}
	})
}

func TestTrashSessionFileReservation(t *testing.T) {
	for _, fail := range []bool{false, true} {
		name := "success"
		if fail {
			name = "failure"
		}
		t.Run(name, func(t *testing.T) {
			m, _ := newFakeManager(t, pitest.Script{Sequence: []pitest.Program{{Rules: []pitest.Rule{pitest.On("get_state", pitest.Reply(`{}`))}}}})
			cwd := t.TempDir()
			path := writeSessionFile(t, cwd)
			t.Cleanup(m.shutdown)
			entered, unblock, deleted := make(chan struct{}), make(chan struct{}), make(chan struct{})
			open := sync.OnceFunc(func() { close(unblock) })
			failure := errors.New("trash failed")
			var deleteErr error
			go func() {
				defer close(deleted)
				deleteErr = TrashSessionFile(t.Context(), m, path, func(path string) error {
					close(entered)
					<-unblock
					if fail {
						return failure
					}
					return os.Remove(path)
				})
			}()
			t.Cleanup(func() { open(); waitHandoff(t, "trash cleanup", deleted) })
			waitHandoff(t, "trash entry", entered)
			// Another path is not held by the synchronous callback.
			if err := TrashSessionFile(t.Context(), m, filepath.Join(filepath.Dir(path), "other.jsonl"), func(string) error { return nil }); err != nil {
				t.Fatal(err)
			}
			observed, started := make(chan struct{}), make(chan struct{})
			var info SessionInfo
			var startErr error
			go func() {
				defer close(started)
				info, startErr = m.Start(handoffContext{t.Context(), sync.OnceFunc(func() { close(observed) })}, StartRequest{Path: path})
			}()
			t.Cleanup(func() { open(); waitHandoff(t, "resume cleanup", started) })
			waitHandoff(t, "resume reaching reservation", observed)
			m.mu.Lock()
			registered := len(m.sessions)
			m.mu.Unlock()
			if registered != 0 {
				t.Fatal("resume registered during trash")
			}
			ctx, cancel := context.WithCancel(t.Context())
			defer cancel()
			queued, cancelled := make(chan struct{}), make(chan struct{})
			var cancelErr error
			go func() {
				defer close(cancelled)
				cancelErr = TrashSessionFile(handoffContext{ctx, sync.OnceFunc(func() { close(queued) })}, m, path, func(string) error { return errors.New("unexpected callback") })
			}()
			t.Cleanup(func() { cancel(); waitHandoff(t, "cancelled deletion cleanup", cancelled) })
			waitHandoff(t, "deletion reaching reservation", queued)
			cancel()
			waitHandoff(t, "cancelled deletion", cancelled)
			if !errors.Is(cancelErr, context.Canceled) {
				t.Fatalf("cancelled deletion: %v", cancelErr)
			}
			open()
			waitHandoff(t, "trash return", deleted)
			waitHandoff(t, "resume return", started)
			if fail {
				if !errors.Is(deleteErr, failure) || startErr != nil || info.ID == "" {
					t.Fatalf("trash=%v resume=%+v, %v", deleteErr, info, startErr)
				}
			} else if deleteErr != nil || !errors.Is(startErr, os.ErrNotExist) || info.ID != "" {
				t.Fatalf("trash=%v resume=%+v, %v", deleteErr, info, startErr)
			}
		})
	}
}
