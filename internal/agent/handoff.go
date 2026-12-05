package agent

import (
	"context"
	"errors"
)

var errWriterStillLive = errors.New("the previous pi process has not exited; try opening the session again")

type closingProcess struct {
	path     string        // optional, used only to match session files
	finished chan struct{} // the bounded close attempt returned; not proof of exit
}

// prepareResume reserves an absolute path and waits for known writers to exit.
// Start holds it through registration; deletion holds it through the trash callback.
func (m *Manager) prepareResume(ctx context.Context, path string) (func(), error) {
	for {
		m.mu.Lock()
		if err := m.startError(ctx); err != nil {
			m.mu.Unlock()
			return nil, err
		}
		if busy := m.resuming[path]; busy != nil {
			m.mu.Unlock()
			select {
			case <-ctx.Done():
				return nil, context.Cause(ctx)
			case <-m.quitting:
				return nil, errQuitting
			case <-busy:
				continue
			}
		}
		free := make(chan struct{})
		m.resuming[path] = free
		stops := m.detachFileLocked(path)
		writers := make(map[*process]closingProcess)
		for p, writer := range m.closing {
			if writer.path != "" && writer.path == path {
				writers[p] = writer
			}
		}
		m.mu.Unlock()

		release := func() {
			m.mu.Lock()
			delete(m.resuming, path)
			close(free)
			m.mu.Unlock()
		}
		for _, stop := range stops {
			go stop()
		}
		if err := m.waitForWriters(ctx, writers); err != nil {
			release()
			return nil, err
		}
		return release, nil
	}
}

// TrashSessionFile stops known writers and holds the absolute path reservation
// until trash returns. The caller validates the path and supplies synchronous trash.
func TrashSessionFile(ctx context.Context, m *Manager, path string, trash func(string) error) error {
	release, err := m.prepareResume(ctx, path)
	if err != nil {
		return err
	}
	defer release()
	if err := m.startError(ctx); err != nil {
		return err
	}
	return trash(path)
}

func (m *Manager) startError(ctx context.Context) error {
	select {
	case <-m.quitting:
		return errQuitting
	default:
		return context.Cause(ctx)
	}
}

func (m *Manager) waitForWriters(ctx context.Context, writers map[*process]closingProcess) error {
	for p, writer := range writers {
		select {
		case <-ctx.Done():
			return context.Cause(ctx)
		case <-m.quitting:
			return errQuitting
		case <-p.done:
		case <-writer.finished:
			select {
			case <-p.done:
			default:
				return errWriterStillLive
			}
		}
	}
	return nil
}

func (m *Manager) detachFileLocked(path string) (stops []func()) {
	for id, s := range m.sessions {
		if s.info.File == path {
			stops = append(stops, m.detachLocked(id, s))
		}
	}
	return stops
}

// detachLocked removes the session from RPC/event routing but tracks its
// process until onExit confirms exit, even without a known file. Run the
// returned stop function after unlocking; it may block.
func (m *Manager) detachLocked(id string, s *session) func() {
	delete(m.sessions, id)
	closing := closingProcess{path: s.info.File, finished: make(chan struct{})}
	m.closing[s.proc] = closing
	return func() {
		s.proc.close()
		close(closing.finished)
	}
}
