// Package auth runs pi's own login command in a pseudo terminal: a pty on
// macOS and Linux, a ConPTY pseudoconsole on Windows. Output stays in memory
// and is never logged or persisted by the app.
package auth

import (
	"context"
	"errors"
	"fmt"
	"os"
	"regexp"
	"runtime"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"brandy-agent/internal/shellpath"
)

// Info identifies a running login terminal.
type Info struct {
	ID       string `json:"id"`
	Provider string `json:"provider"`
}

// Output is a chunk of terminal output.
type Output struct {
	ID   string `json:"id"`
	Data string `json:"data"`
}

// Exit reports that the login process ended.
type Exit struct {
	ID   string `json:"id"`
	Code int    `json:"code"`
	Err  string `json:"error,omitempty"`
}

type session struct {
	id       string
	provider string
	term     terminal
	// closing is set before Cancel or shutdown closes a ConPTY, so the exit
	// report waits closingDrainLimit for the output instead of drainLimit.
	closing atomic.Bool
	// emitMu orders output against the exit event: once done is closed the
	// reader discards output.
	emitMu   sync.Mutex
	exited   chan struct{} // the login process exited
	readDone chan struct{} // the reader reached the end of the output
	done     chan struct{} // the exit event is about to be sent
	finished chan struct{} // the exit event was sent
}

// Manager owns at most one login terminal at a time.
type Manager struct {
	mu sync.Mutex
	// starting reserves the login slot while Start launches the process, so
	// a second Start fails before it starts anything.
	starting bool
	active   *session
	// quit is set by shutdown; a Start still in flight stops its process.
	quit     bool
	exec     func(context.Context) (string, error)
	emit     func(Output)
	emitExit func(Exit)
}

// New creates a login manager. executable resolves the pi executable that new
// sessions use, or returns why pi is not ready; it may wait, bounded by ctx.
func New(executable func(context.Context) (string, error), emit func(Output), emitExit func(Exit)) *Manager {
	return &Manager{exec: executable, emit: emit, emitExit: emitExit}
}

var errQuitting = errors.New("the app is quitting")

var providerRE = regexp.MustCompile(`^[A-Za-z0-9._-]+$`)

// goos is the platform Supported checks. Tests replace it.
var goos = runtime.GOOS

// ErrUnsupported reports that the in-app login terminal cannot run on this
// platform: Windows before 10 1809 has no ConPTY.
var ErrUnsupported = errors.New("in-app sign-in is not available on this version of Windows; run pi auth login in a terminal")

// Supported reports whether the in-app login terminal can run here.
func Supported() bool {
	return goos != "windows" || pseudoConsoleAvailable()
}

// Start launches `pi auth login <provider>` (account) or with --api-key.
func (m *Manager) Start(ctx context.Context, provider string, apiKey bool) (Info, error) {
	if !Supported() {
		return Info{}, ErrUnsupported
	}
	shellpath.Apply()
	provider = strings.TrimSpace(provider)
	if !providerRE.MatchString(provider) {
		return Info{}, errors.New("provider must be a simple id such as anthropic or openai")
	}
	exe, err := m.exec(ctx)
	if err != nil {
		return Info{}, err
	}
	m.mu.Lock()
	if m.quit {
		m.mu.Unlock()
		return Info{}, errQuitting
	}
	if m.active != nil || m.starting {
		m.mu.Unlock()
		return Info{}, errors.New("a login terminal is already open")
	}
	m.starting = true
	m.mu.Unlock()

	args := []string{exe, "auth", "login", provider}
	if apiKey {
		args = append(args, "--api-key")
	}
	env := append(os.Environ(),
		"TERM=xterm-256color",
		"COLORTERM=truecolor",
		"BRANDY_AGENT=1",
	)
	term, err := startTerminal(exe, args, env)
	if err != nil {
		m.mu.Lock()
		m.starting = false
		m.mu.Unlock()
		return Info{}, fmt.Errorf("start pi auth: %w", err)
	}
	id := fmt.Sprintf("login-%d", time.Now().UnixNano())
	s := &session{
		id: id, provider: provider, term: term,
		exited: make(chan struct{}), readDone: make(chan struct{}),
		done: make(chan struct{}), finished: make(chan struct{}),
	}

	m.mu.Lock()
	m.starting = false
	quit := m.quit
	if !quit {
		m.active = s
	}
	m.mu.Unlock()

	go m.read(s)
	go m.wait(s)
	if quit {
		m.terminate(s)
		return Info{}, errQuitting
	}
	return Info{ID: id, Provider: provider}, nil
}

func (m *Manager) read(s *session) {
	defer close(s.readDone)
	buf := make([]byte, 4096)
	for {
		n, err := s.term.Read(buf)
		if n > 0 {
			s.emitMu.Lock()
			select {
			case <-s.done: // The exit was reported; drop late output.
			default:
				m.emit(Output{ID: s.id, Data: string(buf[:n])})
			}
			s.emitMu.Unlock()
		}
		if err != nil {
			_ = s.term.CloseRead()
			return
		}
	}
}

func (m *Manager) wait(s *session) {
	defer close(s.finished)
	code, err := s.term.Wait()
	close(s.exited)
	msg := ""
	if err != nil {
		msg = err.Error()
	}
	limit := drainLimit
	if s.term.CloseBeforeDrain() {
		if s.closing.Load() {
			limit = closingDrainLimit
		}
		// The output only ends once the pseudoconsole is closed. Close can
		// block until conhost exits, so the drain limit below is what bounds
		// the exit report, not Close returning.
		go s.term.Close()
	}
	// The child can exit while the terminal still has the final bytes
	// buffered. Let the reader drain them before telling the UI that the
	// login ended.
	timer := time.NewTimer(limit)
	select {
	case <-s.readDone:
	case <-timer.C:
	}
	timer.Stop()
	// Cancel and shutdown end what the login left running; a normal exit
	// leaves it to pi.
	if err := s.term.finish(s.closing.Load()); err != nil {
		msg = strings.TrimPrefix(msg+"; "+err.Error(), "; ")
	}
	s.emitMu.Lock()
	close(s.done)
	s.emitMu.Unlock()
	m.mu.Lock()
	if m.active == s {
		m.active = nil
	}
	m.mu.Unlock()
	if !s.term.CloseBeforeDrain() {
		_ = s.term.Close()
	}
	m.emitExit(Exit{ID: s.id, Code: code, Err: msg})
}

func (m *Manager) lookup(id string) *session {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.active == nil || m.active.id != id {
		return nil
	}
	return m.active
}

// Write sends terminal input.
func (m *Manager) Write(id, data string) error {
	s := m.lookup(id)
	if s == nil {
		return errors.New("login terminal not found")
	}
	_, err := s.term.Write([]byte(data))
	return err
}

// Resize changes the terminal size.
func (m *Manager) Resize(id string, cols, rows int) error {
	s := m.lookup(id)
	if s == nil {
		return errors.New("login terminal not found")
	}
	if cols <= 0 || rows <= 0 {
		return nil
	}
	return s.term.Resize(cols, rows)
}

// Cancel ends the login. A Unix pty gets Ctrl+C and a kill if pi does not
// exit. A ConPTY is closed instead: Ctrl+C would leave cmd.exe asking
// "Terminate batch job (Y/N)?" when pi runs through pi.cmd.
func (m *Manager) Cancel(id string) error {
	s := m.lookup(id)
	if s == nil {
		return nil
	}
	if s.term.CloseBeforeDrain() {
		go m.stop(s)
		return nil
	}
	_, _ = s.term.Write([]byte{3})
	go func() {
		timer := time.NewTimer(interruptKillLimit)
		defer timer.Stop()
		select {
		case <-s.done:
		case <-timer.C:
			_ = s.term.Kill()
		}
	}()
	return nil
}

// stop closes a ConPTY and force-ends the login process if it is still
// running closeKillLimit later. Closing sends the close event to every
// process attached to the pseudoconsole, including node under pi.cmd; after
// the drain, wait ends the login's console processes that are still running
// and leaves GUI processes such as a browser that sign-in opened alone
// (P-090). It may block for seconds, so callers must not hold m.mu.
func (m *Manager) stop(s *session) {
	timer := time.NewTimer(closeKillLimit)
	s.closing.Store(true)
	_ = s.term.Close()
	defer timer.Stop()
	select {
	case <-s.exited:
	case <-timer.C:
		_ = s.term.Kill()
	}
}

// Shutdown stops a login left open when the app quits. It is a package
// function so the renderer's "Auth" binding cannot call it.
func Shutdown(m *Manager) { m.shutdown() }

// shutdown returns once the exit is reported. On Windows that can take up to
// closeKillLimit for the login process plus closingDrainLimit for conhost,
// plus endTreeLimit if a console process does not end when terminated.
func (m *Manager) shutdown() {
	m.mu.Lock()
	m.quit = true
	s := m.active
	m.active = nil
	m.mu.Unlock()
	if s != nil {
		m.terminate(s)
	}
}

// terminate ends a login and returns once its exit is reported.
func (m *Manager) terminate(s *session) {
	if s.term.CloseBeforeDrain() {
		m.stop(s)
	} else {
		_ = s.term.Kill()
		_ = s.term.Close()
	}
	<-s.finished
}
