package agent

import (
	"errors"
	"sync"
)

// companionStartEvents holds renderer events until the launch can return an app
// session ID. Otherwise an unsuccessful launch would leave unclaimed events.
type companionStartEvents struct {
	mu      sync.Mutex
	emit    func(Event)
	pending []Event
	bytes   int
	live    bool
	err     error
}

func (s *companionStartEvents) send(ev Event) {
	s.mu.Lock()
	if s.live {
		s.mu.Unlock()
		s.emit(ev)
		return
	}
	defer s.mu.Unlock()
	if s.err != nil {
		return
	}
	if ev.Kind == "status" && ev.Status == "exited" {
		s.err = ErrNoSession
		s.pending = nil
		return
	}
	// Do not let a noisy extension retain unbounded data while starting.
	s.bytes += len(ev.Raw)
	if len(s.pending) >= 256 || s.bytes > maxRecordBytes {
		s.err = errors.New("the companion session emitted too many startup events")
		s.pending = nil
		return
	}
	s.pending = append(s.pending, ev)
}

func (s *companionStartEvents) publish(ready Event) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.err != nil {
		return s.err
	}
	for _, ev := range s.pending {
		s.emit(ev)
	}
	s.pending = nil
	s.emit(ready)
	s.live = true
	return nil
}

func (s *companionStartEvents) discard() {
	s.mu.Lock()
	defer s.mu.Unlock()
	if !s.live {
		s.err = ErrNoSession
		s.pending = nil
	}
}
