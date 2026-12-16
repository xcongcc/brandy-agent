package agent

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"brandy-agent/internal/approvals"
	"brandy-agent/internal/bridge"
	"brandy-agent/internal/companions"
	"brandy-agent/internal/gitx"
	"brandy-agent/internal/piinfo"
	"brandy-agent/internal/sessions"
	"brandy-agent/internal/settings"
	"brandy-agent/internal/shellpath"
	"brandy-agent/internal/trust"
)

var errQuitting = errors.New("the app is quitting")

type session struct {
	info  SessionInfo
	proc  *process
	ready bool // under Manager.mu, after successful startup publication
	// grantWorkspace is the key of the project's saved grants, set at start
	// only for an explicitly trusted project; empty means none apply.
	grantWorkspace string
	always         alwaysOffers
}

// Manager owns one pi RPC process per open session.
type Manager struct {
	mu       sync.Mutex
	sessions map[string]*session
	quitting chan struct{} // closed under mu; once closed, no new process may start
	resuming map[string]chan struct{}
	closing  map[*process]closingProcess
	resolve  func(context.Context) (piinfo.Executable, error)
	// dataDir holds the bridge extension, which Start writes (when it
	// differs) before every launch.
	dataDir    string
	guardGate  string
	settings   *settings.Store
	companions *companions.Store
	// grants holds the saved "Always allow" grants (ADR-043); nil means
	// sessions start without them.
	grants      *approvals.Store
	reviewGate  gitx.Gate
	coalesce    *coalescer
	diagnostics runtimeDiagnostics
	// eventCounts, set only by tests, receives the bridge's per-event
	// delivery counts; while it is set, pi gets BRANDY_AGENT_TEST_EVENTS=1.
	eventCounts func(sessionID string, counts map[string]int)
}

// NewManager creates a manager. resolve returns the pi executable and its
// version for a new session, or the reason pi is not ready; it may wait,
// bounded by ctx. emit
// receives every UI event, including coalesced deltas and extension UI
// requests.
func NewManager(store *settings.Store, resolve func(context.Context) (piinfo.Executable, error), emit func(Event)) *Manager {
	m := &Manager{
		sessions: map[string]*session{},
		quitting: make(chan struct{}),
		resuming: map[string]chan struct{}{},
		closing:  map[*process]closingProcess{},
		resolve:  resolve,
		settings: store,
	}
	m.coalesce = newCoalescer(emit)
	return m
}

// The renderer can call every exported Manager method through the "Agent"
// binding, so process configuration and lifecycle stay unexported. main.go and
// the app services reach them through the package functions below.

// SetGuardGate turns the bridge approvals "on" or "off" for new sessions.
func SetGuardGate(m *Manager, gate string) { m.setGuardGate(gate) }

// SetCompanions sets the companion store that new sessions resolve
// companions with. Without one, companion chats cannot start.
func SetCompanions(m *Manager, store *companions.Store) {
	m.mu.Lock()
	m.companions = store
	m.mu.Unlock()
}

// SetDataDir sets the app data directory. Every session loads the bundled
// bridge extension, which Start writes under dir/extensions.
func SetDataDir(m *Manager, dir string) { m.setDataDir(dir) }

// Shutdown prevents further launches and closes every registered session.
func Shutdown(m *Manager) { m.shutdown() }

// CloseAll stops every registered session without ending the manager: new
// sessions can start at once. It detaches the sessions before it returns,
// so a later Start of the same file waits for the old writer to exit; the
// processes are closed in the background. The returned channel closes once
// every close attempt has returned. The main window calls it when its page
// loads again, since the new page cannot reach the old page's sessions.
func CloseAll(m *Manager) <-chan struct{} { return m.closeAll() }

// RunningCount reports sessions with active model or tool work.
func RunningCount(m *Manager) int { return m.runningCount() }

// CloseByFile stops the live process for a session file, if any.
func CloseByFile(m *Manager, path string) { m.closeByFile(path) }

// ExportHtml asks a live session's pi to export HTML into the session's
// working directory and returns the file's absolute path.
func ExportHtml(ctx context.Context, m *Manager, path string) (string, error) {
	return m.exportHtml(ctx, path)
}

func (m *Manager) setGuardGate(gate string) {
	if gate != "on" {
		gate = "off"
	}
	m.mu.Lock()
	m.guardGate = gate
	m.mu.Unlock()
}

func (m *Manager) setDataDir(dir string) {
	m.mu.Lock()
	m.dataDir = dir
	m.mu.Unlock()
}

func (m *Manager) shutdown() {
	m.mu.Lock()
	select {
	case <-m.quitting:
	default:
		close(m.quitting)
	}
	closing := make([]<-chan struct{}, 0, len(m.closing))
	for _, detached := range m.closing {
		closing = append(closing, detached.finished)
	}
	stops := m.detachAllLocked()
	m.mu.Unlock()
	for _, stop := range stops {
		stop()
	}
	for _, finished := range closing {
		<-finished
	}
	m.coalesce.Close()
}

func (m *Manager) closeAll() <-chan struct{} {
	m.mu.Lock()
	stops := m.detachAllLocked()
	m.mu.Unlock()
	done := make(chan struct{})
	var wg sync.WaitGroup
	for _, stop := range stops {
		wg.Go(stop)
	}
	go func() {
		wg.Wait()
		close(done)
	}()
	return done
}

// detachAllLocked detaches every registered session; see detachLocked.
func (m *Manager) detachAllLocked() []func() {
	stops := make([]func(), 0, len(m.sessions))
	for id, s := range m.sessions {
		stops = append(stops, m.detachLocked(id, s))
	}
	return stops
}

// Start opens a pi session and waits until its state is readable.
func (m *Manager) Start(ctx context.Context, req StartRequest) (SessionInfo, error) {
	path := strings.TrimSpace(req.Path)
	mode := settings.PermissionPolicy(req.PermissionMode)
	if mode != "" {
		if path != "" {
			return SessionInfo{}, errors.New("a permission mode can only be set on a new session")
		}
		if !mode.Valid() {
			return SessionInfo{}, fmt.Errorf("unknown permission mode %q", req.PermissionMode)
		}
	} else if m.settings != nil {
		// The default at this moment. The bridge uses it only when the
		// session file has no saved mode, and saves it with the next prompt.
		mode = m.settings.Snapshot().Permissions.Policy
	} else {
		mode = settings.Defaults().Permissions.Policy
	}
	if req.CompanionID != "" {
		if path != "" {
			return SessionInfo{}, errors.New("a companion can only be set on a new session")
		}
		if !settings.ValidCompanionID(req.CompanionID) {
			return SessionInfo{}, companions.ErrNotFound
		}
	}
	if path == "" {
		if err := sessions.CheckNewSessionRoot(); err != nil {
			return SessionInfo{}, fmt.Errorf("new pi session: %w", err)
		}
	} else if !sessions.AllowedPath(path) {
		return SessionInfo{}, errors.New("not a session file in the current pi profile")
	}
	m.mu.Lock()
	dataDir := m.dataDir
	guardGate := m.guardGate
	comps := m.companions
	eventCounts := m.eventCounts
	m.mu.Unlock()
	if req.CompanionID != "" && comps == nil {
		return SessionInfo{}, companions.ErrNotFound
	}
	// The companion of a resumed chat is read from its session file (up to
	// the summary prefix) at most once, and only when it matters.
	resumed, resumedRead := "", false
	resumedCompanion := func() string {
		if !resumedRead && path != "" {
			resumedRead = true
			if sum, err := readSummary(path); err == nil {
				resumed = sum.CompanionID
			}
		}
		return resumed
	}
	// A chat with a companion that the failed migration has not copied yet
	// would run without its role prompt. A finished migration costs nothing.
	if path != "" && comps != nil && comps.MigrationPending() && comps.Unmigrated(resumedCompanion()) {
		return SessionInfo{}, ErrCompanionNotMigrated
	}
	shellpath.Apply()
	// Resolve before taking m.mu: the first discovery can still be running.
	pi, err := m.resolve(ctx)
	if err != nil {
		return SessionInfo{}, err
	}
	// Written on every start, so a failure (a full disk, permissions) never
	// outlives its cause. Without the bridge there are no approvals and no
	// plan mode, so the session does not start.
	bridgePath, err := bridge.Ensure(dataDir)
	if err != nil {
		return SessionInfo{}, fmt.Errorf("brandy's bridge is not available: %v. Free disk space or fix the permissions of %s, then start the chat again", err, filepath.Join(dataDir, "extensions"))
	}
	cwd := strings.TrimSpace(req.Cwd)
	if path != "" {
		abs, err := filepath.Abs(path)
		if err != nil {
			return SessionInfo{}, err
		}
		path = abs
		if _, err := os.Stat(path); err != nil {
			return SessionInfo{}, fmt.Errorf("session file: %w", err)
		}
		if cwd == "" {
			cwd = readSessionCwd(path)
		}
	}
	if cwd == "" {
		return SessionInfo{}, errors.New("a working directory is required")
	}
	absCwd, err := filepath.Abs(cwd)
	if err != nil {
		return SessionInfo{}, err
	}
	info, err := os.Stat(absCwd)
	if err != nil || !info.IsDir() {
		return SessionInfo{}, fmt.Errorf("%s is not a directory", absCwd)
	}
	cwd = absCwd
	// Trust is the app's stored decision for this directory, keyed and
	// checked exactly as the trust dialog does; the caller cannot raise it.
	trusted, err := trust.Resolve(m.settings, cwd, sessions.AgentDir())
	if err != nil {
		return SessionInfo{}, err
	}
	if req.CompanionID != "" {
		if err := comps.Resolve(req.CompanionID, cwd, trusted.Effective); err != nil {
			return SessionInfo{}, err
		}
	}
	// Fixed for the process, like --approve: project companion files load
	// only from a trusted project, and only while they match.
	launch := companions.Launch{ProjectHashes: map[string]string{}}
	if comps != nil {
		launch = comps.LaunchFor(cwd, trusted.Effective, func() string {
			if req.CompanionID != "" {
				return req.CompanionID
			}
			return resumedCompanion()
		})
	}
	projectHashes, _ := json.Marshal(launch.ProjectHashes)
	id := strings.TrimSpace(req.ID)
	if path == "" {
		if id == "" {
			id = newID()
		}
		if !validSessionID(id) {
			return SessionInfo{}, fmt.Errorf("invalid session id %q", id)
		}
	} else {
		id = newID()
	}

	piID := id
	var companionSessionID string
	if req.CompanionID != "" {
		// --session-id can open an existing session; never give Pi the caller's
		// id for a companion launch. The caller id is only for routing events.
		piID = newID()
		companionSessionID = piID
	}
	args := []string{"--mode", "rpc"}
	if path != "" {
		args = append(args, "--session", path)
	} else {
		args = append(args, "--session-id", piID)
		if req.Name != "" {
			args = append(args, "--name", req.Name)
		}
	}
	if trusted.Effective {
		args = append(args, "--approve")
	}
	args = append(args, "-e", bridgePath)
	if guardGate == "" {
		guardGate = "off"
	}
	// Without a settings store no title is generated; the bridge treats
	// anything but "on" as off.
	autoTitle := "off"
	// 0 leaves compaction to pi's own limit (ADR-038).
	compactAt := 0
	if m.settings != nil {
		snap := m.settings.Snapshot()
		if snap.AutoTitle {
			autoTitle = "on"
		}
		compactAt = snap.CompactAt
	}
	// Like --approve, fixed for the process: a trust change applies to
	// sessions started afterwards.
	grantsFile, grantWorkspace := m.grantsFor(trusted)
	testEvents := ""
	if eventCounts != nil {
		testEvents = "1"
	}
	env := append(os.Environ(),
		"BRANDY_AGENT=1",
		"BRANDY_AGENT_SESSION_ID="+id,
		"BRANDY_AGENT_GUARD="+guardGate,
		"BRANDY_AGENT_PERMISSION_MODE="+string(mode),
		"BRANDY_AGENT_WORKSPACE="+cwd,
		"BRANDY_AGENT_COMPANIONS_INDEX="+launch.Index,
		"BRANDY_AGENT_PROJECT_AGENTS="+launch.ProjectDir,
		"BRANDY_AGENT_PROJECT_AGENT_HASHES="+string(projectHashes),
		"BRANDY_AGENT_COMPANION_ID="+req.CompanionID,
		"BRANDY_AGENT_COMPANION_SESSION_ID="+companionSessionID,
		"BRANDY_AGENT_AUTO_TITLE="+autoTitle,
		"BRANDY_AGENT_COMPACT_AT="+strconv.Itoa(compactAt),
		// Always set, so a value in the user's environment never applies
		// grants to an untrusted project.
		"BRANDY_AGENT_GRANTS_FILE="+grantsFile,
		"BRANDY_AGENT_GRANTS_WORKSPACE="+grantWorkspace,
		// Always set, so a value in the user's environment never turns the
		// bridge's test-only event counts on.
		"BRANDY_AGENT_TEST_EVENTS="+testEvents,
	)

	s := &session{info: SessionInfo{
		ID:          id,
		PiSessionID: piID,
		File:        path,
		Cwd:         cwd,
		Name:        req.Name,
		StartedAt:   time.Now(),
	}, grantWorkspace: grantWorkspace}
	// Every event goes through the one ordered coalescer queue, so a status
	// or extension UI event never overtakes records read before it. Only a
	// companion launch holds events back first: it can still reject after
	// the bridge has sent its own startup events.
	emit := m.coalesce.Push
	starting := Event{SessionID: id, Kind: "status", Status: "starting"}
	var startup *companionStartEvents
	if req.CompanionID != "" {
		startup = &companionStartEvents{emit: emit}
		defer startup.discard()
		emit = startup.send
		emit(starting)
	}
	var release func()
	if path != "" {
		release, err = m.prepareResume(ctx, path)
		if err != nil {
			return SessionInfo{}, err
		}
		defer func() {
			if release != nil {
				release()
			}
		}()
		// A deletion may have completed while Start waited for the path.
		if _, err := os.Stat(path); err != nil {
			return SessionInfo{}, fmt.Errorf("session file: %w", err)
		}
	}
	m.mu.Lock()
	if err := m.startError(ctx); err != nil {
		m.mu.Unlock()
		return SessionInfo{}, err
	}
	if m.sessions[id] != nil {
		m.mu.Unlock()
		return SessionInfo{}, errors.New("session id is already in use")
	}
	var companionReady atomic.Bool
	hs := &handshake{bridgePath: bridgePath}
	proc, err := startProcess(processOptions{
		executable: pi.Path,
		cwd:        cwd,
		args:       args,
		env:        env,
		onRecord: func(raw []byte) {
			hs.observe(raw)
			m.observe(id, raw)
			emit(Event{SessionID: id, Kind: "event", Raw: RawJSON(raw)})
		},
		onResponse:   hs.seal,
		onDiagnostic: m.diagnostics.record,
		onUI: func(raw []byte) {
			// The bridge's own status frames are for Go only, at every point
			// in the session's life (fork, clone, and reload start it again).
			switch key, text, ok := statusFrame(raw); {
			case ok && key == bridgeStatusKey:
				hs.receive(text)
				return
			case ok && key == bridgeEventsKey:
				if eventCounts != nil {
					eventCounts(id, decodeCounts(text))
				}
				return
			}
			if req.CompanionID != "" && isCompanionStatus(raw, req.CompanionID) {
				companionReady.Store(true)
			}
			s.always.note(raw)
			emit(Event{SessionID: id, Kind: "extension-ui", Raw: RawJSON(raw)})
		},
		onExit: func(err error, tail string) {
			if !m.sessionExited(id, s) {
				return
			}
			msg := ""
			if err != nil {
				msg = err.Error()
			}
			if tail != "" {
				msg = strings.TrimSpace(msg + "\n" + tail)
			}
			emit(Event{SessionID: id, Kind: "status", Status: "exited", Error: msg})
		},
	})
	if err != nil {
		m.mu.Unlock()
		return SessionInfo{}, err
	}
	s.proc = proc
	m.sessions[id] = s
	m.mu.Unlock()
	if release != nil {
		release()
		release = nil
	}
	if startup == nil {
		emit(starting)
	}

	state, err := s.fetchState(ctx, 20*time.Second)
	// pi runs session_start before it serves RPC, and the bridge sends its
	// handshake last in session_start, so it precedes the get_state answer.
	if err == nil {
		err = hs.check(pi.Version)
	}
	// The companion status frame confirms that the bridge associated this
	// session, even before pi writes it.
	if err == nil && req.CompanionID != "" && (!companionReady.Load() || state.SessionID != piID) {
		err = errors.New("the bridge could not initialize the companion session")
	}
	if err != nil {
		if startup != nil {
			startup.discard()
		}
		// Remove first, as Close does: the exit callback then finds no
		// session and reports no exited for a start that failed.
		m.closeSession(id, s)
		return SessionInfo{}, err
	}
	m.mu.Lock()
	if m.sessions[id] != s {
		m.mu.Unlock()
		return SessionInfo{}, ErrNoSession
	}
	s.applyState(state)
	infoOut := s.info
	m.mu.Unlock()
	ready := Event{SessionID: id, Kind: "status", Status: "ready"}
	if startup == nil {
		emit(ready)
	} else if err := startup.publish(ready); err != nil {
		m.closeSession(id, s)
		return SessionInfo{}, err
	}
	// Publication can fail for companion launches. Commit diagnostic readiness
	// only after publication, and serialize it with the ownership check on exit.
	m.mu.Lock()
	if m.sessions[id] == s {
		s.ready = true
	}
	m.mu.Unlock()
	return infoOut, nil
}

func (m *Manager) sessionExited(id string, s *session) bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	delete(m.closing, s.proc)
	if m.sessions[id] != s {
		return false
	}
	delete(m.sessions, id)
	if s.ready {
		m.diagnostics.record(DiagnosticUnexpectedExit)
	}
	return true
}

func isCompanionStatus(raw []byte, companionID string) bool {
	var status struct {
		Method     string `json:"method"`
		StatusKey  string `json:"statusKey"`
		StatusText string `json:"statusText"`
	}
	return json.Unmarshal(raw, &status) == nil && status.Method == "setStatus" &&
		status.StatusKey == "brandy-agent:companion" && status.StatusText == companionID
}

// readSummary is sessions.ReadSummary; tests count its calls.
var readSummary = sessions.ReadSummary

func readSessionCwd(path string) string {
	f, err := os.Open(path)
	if err != nil {
		return ""
	}
	defer f.Close()
	buf := make([]byte, 64*1024)
	n, _ := f.Read(buf)
	line := strings.SplitN(string(buf[:n]), "\n", 2)[0]
	var head struct {
		Cwd string `json:"cwd"`
	}
	if json.Unmarshal([]byte(line), &head) == nil {
		return head.Cwd
	}
	return ""
}

func (m *Manager) fetchState(ctx context.Context, id string, timeout time.Duration) (SessionState, error) {
	m.mu.Lock()
	s := m.sessions[id]
	m.mu.Unlock()
	if s == nil {
		return SessionState{}, ErrNoSession
	}
	return s.fetchState(ctx, timeout)
}

func (s *session) fetchState(ctx context.Context, timeout time.Duration) (SessionState, error) {
	resp, err := s.proc.call(ctx, map[string]any{"type": "get_state", "_timeout": timeout})
	if err != nil {
		return SessionState{}, err
	}
	return decodeData[SessionState](resp)
}

func (m *Manager) applyState(id string, state SessionState) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if s := m.sessions[id]; s != nil {
		s.applyState(state)
	}
}

func (s *session) applyState(state SessionState) {
	if state.Model != nil {
		model := *state.Model
		s.info.Model = &model
	}
	s.info.Thinking = state.ThinkingLevel
	s.info.Streaming = state.IsStreaming
	s.info.Compacting = state.IsCompacting
	s.info.AutoCompaction = state.AutoCompaction
	s.info.MessageCount = state.MessageCount
	if state.SessionFile != "" {
		s.info.File = state.SessionFile
	}
	if state.SessionID != "" {
		s.info.PiSessionID = state.SessionID
	}
	// get_state always reports the name; an absent one means the session is
	// unnamed, for example after a fork whose path has no rename.
	s.info.Name = state.SessionName
}

// observe updates session bookkeeping from pi's event stream. It never logs
// event contents.
func (m *Manager) observe(id string, raw []byte) {
	var head struct {
		Type string `json:"type"`
		Name string `json:"name"`
	}
	if json.Unmarshal(raw, &head) != nil {
		return
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	s := m.sessions[id]
	if s == nil {
		return
	}
	switch head.Type {
	case "agent_start", "turn_start":
		s.info.Streaming = true
	case "agent_settled":
		s.info.Streaming = false
	case "compaction_start":
		s.info.Compacting = true
	case "compaction_end":
		s.info.Compacting = false
	case "session_info_changed":
		s.info.Name = head.Name
	case "model_select":
		// The next get_state fills the full model. A short refresh is enough
		// for the UI to stop showing a stale name after a switch.
		var ev struct {
			Model *Model `json:"model"`
		}
		if json.Unmarshal(raw, &ev) == nil && ev.Model != nil {
			model := *ev.Model
			s.info.Model = &model
		}
	}
}

// info returns one session.
func (m *Manager) info(id string) SessionInfo {
	m.mu.Lock()
	defer m.mu.Unlock()
	if s := m.sessions[id]; s != nil {
		return s.info
	}
	return SessionInfo{}
}

func (m *Manager) runningCount() int {
	m.mu.Lock()
	defer m.mu.Unlock()
	n := 0
	for _, s := range m.sessions {
		if s.info.Streaming || s.info.Compacting {
			n++
		}
	}
	return n
}

// GetCommands returns pi's extension commands, prompt templates, and skills.
func (m *Manager) GetCommands(ctx context.Context, id string) (RawJSON, error) {
	resp, err := m.call(ctx, id, map[string]any{"type": "get_commands"}, 20*time.Second)
	if err != nil {
		return nil, err
	}
	return RawJSON(resp.Data), nil
}

// GetStats returns token, cost, and context usage.
func (m *Manager) GetStats(ctx context.Context, id string) (RawJSON, error) {
	resp, err := m.call(ctx, id, map[string]any{"type": "get_session_stats"}, 20*time.Second)
	if err != nil {
		return nil, err
	}
	return RawJSON(resp.Data), nil
}

// GetTree returns the session tree.
func (m *Manager) GetTree(ctx context.Context, id string) (RawJSON, error) {
	resp, err := m.call(ctx, id, map[string]any{"type": "get_tree"}, 30*time.Second)
	if err != nil {
		return nil, err
	}
	return RawJSON(resp.Data), nil
}

// GetEntries returns the append-only entries and the active leaf.
func (m *Manager) GetEntries(ctx context.Context, id string) (RawJSON, error) {
	resp, err := m.call(ctx, id, map[string]any{"type": "get_entries"}, 30*time.Second)
	if err != nil {
		return nil, err
	}
	return RawJSON(resp.Data), nil
}

// Fork creates a new independent session from an earlier user message.
func (m *Manager) Fork(ctx context.Context, id, entryID string) (SessionInfo, error) {
	if entryID == "" {
		return SessionInfo{}, errors.New("empty entry id")
	}
	resp, err := m.call(ctx, id, map[string]any{"type": "fork", "entryId": entryID}, 60*time.Second)
	if rejected, ok := commandRejection(err); ok {
		return SessionInfo{Rejected: rejected}, nil
	}
	if err != nil {
		return SessionInfo{}, err
	}
	if cancelled(resp) {
		return SessionInfo{Cancelled: true}, nil
	}
	return m.refreshInfo(ctx, id)
}

// Clone duplicates the active branch into a new session.
func (m *Manager) Clone(ctx context.Context, id string) (SessionInfo, error) {
	resp, err := m.call(ctx, id, map[string]any{"type": "clone"}, 60*time.Second)
	if rejected, ok := commandRejection(err); ok {
		return SessionInfo{Rejected: rejected}, nil
	}
	if err != nil {
		return SessionInfo{}, err
	}
	if cancelled(resp) {
		return SessionInfo{Cancelled: true}, nil
	}
	return m.refreshInfo(ctx, id)
}

// cancelled reports pi's "an extension stopped this" result for fork/clone.
func cancelled(resp Response) bool {
	var data struct {
		Cancelled bool `json:"cancelled"`
	}
	return json.Unmarshal(resp.Data, &data) == nil && data.Cancelled
}

// commandRejection reports pi's explicit success:false answer. Unlike a
// timeout or an exit, it means pi did not switch the session.
func commandRejection(err error) (string, bool) {
	var cmdErr *ErrCommand
	if !errors.As(err, &cmdErr) {
		return "", false
	}
	if cmdErr.Message != "" {
		return cmdErr.Message, true
	}
	return cmdErr.Error(), true
}

// NavigateTree moves the active leaf through the bridge extension.
func (m *Manager) NavigateTree(ctx context.Context, id, entryID string, summarize bool) error {
	if entryID == "" {
		return errors.New("empty entry id")
	}
	message := "/brandy-agent-navigate " + entryID
	if summarize {
		message += " summarize"
	}
	resp, err := m.call(ctx, id, map[string]any{"type": "prompt", "message": message}, 120*time.Second)
	if err != nil {
		return err
	}
	var data struct {
		Disposition string `json:"disposition"`
	}
	_ = json.Unmarshal(resp.Data, &data)
	if data.Disposition != "handled" {
		return errors.New("pi did not run brandy's tree navigation command")
	}
	return nil
}

// entryIDPattern matches pi entry ids; the bridge checks the same pattern.
var entryIDPattern = regexp.MustCompile(`^[A-Za-z0-9_-]{1,64}$`)

// DeleteMessages removes a message from the model context through the bridge
// (ADR-037): a user message with its whole turn, an assistant message with
// its tool results. The bridge refuses while a run is active and reports a
// refusal as a notification; the session file keeps the messages.
func (m *Manager) DeleteMessages(ctx context.Context, id, entryID string) error {
	return m.runDelete(ctx, id, "delete", []string{entryID})
}

// RestoreMessages undoes the deletions that hold entryIDs, which the bridge
// allows only until pi has applied them.
func (m *Manager) RestoreMessages(ctx context.Context, id string, entryIDs []string) error {
	return m.runDelete(ctx, id, "restore", entryIDs)
}

func (m *Manager) runDelete(ctx context.Context, id, verb string, entryIDs []string) error {
	if len(entryIDs) == 0 || len(entryIDs) > 512 {
		return errors.New("invalid entry ids")
	}
	for _, entryID := range entryIDs {
		if !entryIDPattern.MatchString(entryID) {
			return fmt.Errorf("invalid entry id %q", entryID)
		}
	}
	message := "/brandy-agent-delete " + verb + " " + strings.Join(entryIDs, " ")
	resp, err := m.call(ctx, id, map[string]any{"type": "prompt", "message": message}, 30*time.Second)
	if err != nil {
		return err
	}
	if promptDisposition(resp) != "handled" {
		return errors.New("pi did not run brandy's delete command")
	}
	return nil
}

// Bounds of the turns SlimContext keeps; the bridge checks the same range.
const (
	slimKeepMin = 1
	slimKeepMax = 100
)

// SlimContext replaces old tool outputs and images with placeholders and
// drops old thinking in the model context through the bridge (ADR-040),
// keeping the most recent keep turns intact. It calls no model. The bridge
// refuses while a run is active and reports a refusal, or that nothing was
// old enough, as a notification; the session file keeps the messages.
func (m *Manager) SlimContext(ctx context.Context, id string, keep int) error {
	if keep < slimKeepMin || keep > slimKeepMax {
		return fmt.Errorf("invalid number of turns to keep: %d", keep)
	}
	message := "/brandy-agent-slim " + strconv.Itoa(keep)
	resp, err := m.call(ctx, id, map[string]any{"type": "prompt", "message": message}, 30*time.Second)
	if err != nil {
		return err
	}
	if promptDisposition(resp) != "handled" {
		return errors.New("pi did not run brandy's slim command")
	}
	return nil
}

func (m *Manager) refreshInfo(ctx context.Context, id string) (SessionInfo, error) {
	state, err := m.fetchState(ctx, id, 20*time.Second)
	if err != nil {
		return SessionInfo{}, err
	}
	m.applyState(id, state)
	return m.info(id), nil
}

// Prompt sends a message and returns pi's disposition.
func (m *Manager) Prompt(ctx context.Context, req PromptRequest) (PromptResult, error) {
	if strings.TrimSpace(req.Message) == "" && len(req.Images) == 0 {
		return PromptResult{}, errors.New("empty prompt")
	}
	if isReviewCommand(req.Message) {
		return PromptResult{}, errors.New("start a review from the Changes panel")
	}
	command := map[string]any{"type": "prompt", "message": req.Message}
	if len(req.Images) > 0 {
		command["images"] = req.Images
	}
	if req.Behavior != "" {
		command["streamingBehavior"] = req.Behavior
	}
	m.mu.Lock()
	s := m.sessions[req.SessionID]
	m.mu.Unlock()
	if s == nil {
		return PromptResult{}, ErrNoSession
	}
	command["_timeout"] = 30 * time.Second
	resp, err := s.proc.callObserved(ctx, command, func(resp Response) {
		if !resp.Success {
			return
		}
		disposition := promptDisposition(resp)
		if disposition == "started" || disposition == "queued" {
			m.mu.Lock()
			if m.sessions[req.SessionID] == s {
				s.info.Streaming = true
			}
			m.mu.Unlock()
		}
	})
	if err != nil {
		return PromptResult{}, err
	}
	return PromptResult{Disposition: promptDisposition(resp)}, nil
}

func promptDisposition(resp Response) string {
	var data struct {
		Disposition string `json:"disposition"`
	}
	_ = json.Unmarshal(resp.Data, &data)
	return data.Disposition
}

// Abort stops the current operation.
func (m *Manager) Abort(ctx context.Context, id string) error {
	_, err := m.call(ctx, id, map[string]any{"type": "abort"}, 60*time.Second)
	return err
}

// ClearQueue removes every queued steering and follow-up message and returns
// their text. pi has no command that removes a single queued message.
func (m *Manager) ClearQueue(ctx context.Context, id string) (QueuedMessages, error) {
	resp, err := m.call(ctx, id, map[string]any{"type": "clear_queue"}, 15*time.Second)
	if err != nil {
		return QueuedMessages{}, err
	}
	var out QueuedMessages
	if len(resp.Data) > 0 {
		if err := json.Unmarshal(resp.Data, &out); err != nil {
			return QueuedMessages{}, err
		}
	}
	if out.Steering == nil {
		out.Steering = []string{}
	}
	if out.FollowUp == nil {
		out.FollowUp = []string{}
	}
	return out, nil
}

// AbortRetry cancels a pending automatic retry. pi then reports the end of
// the retry with "Retry cancelled".
func (m *Manager) AbortRetry(ctx context.Context, id string) error {
	_, err := m.call(ctx, id, map[string]any{"type": "abort_retry"}, 15*time.Second)
	return err
}

// GetModels returns the models pi can currently use.
func (m *Manager) GetModels(ctx context.Context, id string) ([]Model, error) {
	resp, err := m.call(ctx, id, map[string]any{"type": "get_available_models"}, 30*time.Second)
	if err != nil {
		return nil, err
	}
	var data struct {
		Models []Model `json:"models"`
	}
	if err := json.Unmarshal(resp.Data, &data); err != nil {
		return nil, err
	}
	if data.Models == nil {
		data.Models = []Model{}
	}
	return data.Models, nil
}

// RefreshModels reloads models.json into the live pi session and returns the
// updated model list.
func (m *Manager) RefreshModels(ctx context.Context, id string) ([]Model, error) {
	resp, err := m.call(ctx, id, map[string]any{
		"type":    "prompt",
		"message": "/brandy-agent-refresh-models",
	}, 30*time.Second)
	if err != nil {
		return nil, err
	}
	var data struct {
		Disposition string `json:"disposition"`
	}
	_ = json.Unmarshal(resp.Data, &data)
	if data.Disposition != "handled" {
		return nil, errors.New("pi did not run brandy's model refresh command")
	}
	return m.GetModels(ctx, id)
}

// GetThinkingLevels returns the levels the current model supports.
func (m *Manager) GetThinkingLevels(ctx context.Context, id string) ([]string, error) {
	resp, err := m.call(ctx, id, map[string]any{"type": "get_available_thinking_levels"}, 15*time.Second)
	if err != nil {
		return nil, err
	}
	var data struct {
		Levels []string `json:"levels"`
	}
	if err := json.Unmarshal(resp.Data, &data); err != nil {
		return nil, err
	}
	return data.Levels, nil
}

// SetAutoCompaction turns automatic context compaction on or off.
func (m *Manager) SetAutoCompaction(ctx context.Context, id string, enabled bool) error {
	_, err := m.call(ctx, id, map[string]any{"type": "set_auto_compaction", "enabled": enabled}, 15*time.Second)
	return err
}

// SetModel switches the session model.
func (m *Manager) SetModel(ctx context.Context, id, provider, model string) (Model, error) {
	resp, err := m.call(ctx, id, map[string]any{
		"type": "set_model", "provider": provider, "modelId": model,
	}, 20*time.Second)
	if err != nil {
		return Model{}, err
	}
	var out Model
	if err := json.Unmarshal(resp.Data, &out); err != nil {
		return Model{}, err
	}
	m.mu.Lock()
	if s := m.sessions[id]; s != nil {
		mcopy := out
		s.info.Model = &mcopy
	}
	m.mu.Unlock()
	return out, nil
}

// SetThinking switches the reasoning level.
func (m *Manager) SetThinking(ctx context.Context, id, level string) error {
	_, err := m.call(ctx, id, map[string]any{"type": "set_thinking_level", "level": level}, 15*time.Second)
	if err == nil {
		m.mu.Lock()
		if s := m.sessions[id]; s != nil {
			s.info.Thinking = level
		}
		m.mu.Unlock()
	}
	return err
}

// SetName renames the current pi session.
func (m *Manager) SetName(ctx context.Context, id, name string) error {
	if strings.TrimSpace(name) == "" {
		return errors.New("empty session name")
	}
	_, err := m.call(ctx, id, map[string]any{"type": "set_session_name", "name": strings.TrimSpace(name)}, 15*time.Second)
	if err == nil {
		m.mu.Lock()
		if s := m.sessions[id]; s != nil {
			s.info.Name = strings.TrimSpace(name)
		}
		m.mu.Unlock()
	}
	return err
}

// MaxCompactFocus is the most runes of focus text Compact sends to pi. The
// page's COMPACT_FOCUS_LIMIT (frontend/src/lib/compact-focus.ts) matches it.
const MaxCompactFocus = 4000

// Compact compacts the context manually. A focus that is not blank goes to pi
// as the compact command's customInstructions, which pi appends to its
// summary prompt. The focus is trimmed and cut to MaxCompactFocus characters
// (runes).
func (m *Manager) Compact(ctx context.Context, id, focus string) (RawJSON, error) {
	command := map[string]any{"type": "compact"}
	if focus := compactFocus(focus); focus != "" {
		command["customInstructions"] = focus
	}
	resp, err := m.call(ctx, id, command, 180*time.Second)
	if err != nil {
		return nil, err
	}
	return RawJSON(resp.Data), nil
}

// compactFocus trims focus, replaces invalid UTF-8, and keeps at most
// MaxCompactFocus runes, so a cut never splits a character. The page counts
// the same limit in code points and refuses longer text; the cut guards the
// IPC boundary against other callers.
func compactFocus(focus string) string {
	focus = strings.TrimSpace(strings.ToValidUTF8(focus, "\uFFFD"))
	n := 0
	for i := range focus {
		if n == MaxCompactFocus {
			return strings.TrimSpace(focus[:i])
		}
		n++
	}
	return focus
}

// Close stops one session.
func (m *Manager) Close(id string) { m.closeSession(id, nil) }

func (m *Manager) closeSession(id string, expected *session) {
	m.mu.Lock()
	s := m.sessions[id]
	if s == nil || (expected != nil && s != expected) {
		m.mu.Unlock()
		return
	}
	stop := m.detachLocked(id, s)
	m.mu.Unlock()
	stop()
}

// call sends one command to a session's pi. timeout is passed to
// process.call as the command's _timeout, so the deadline starts after the
// frame is encoded; no outer deadline is set here, since an earlier one
// would win. When it expires the error reads "pi <type> timed out after
// <timeout>" and wraps context.DeadlineExceeded.
func (m *Manager) call(ctx context.Context, id string, command map[string]any, timeout time.Duration) (Response, error) {
	m.mu.Lock()
	s := m.sessions[id]
	m.mu.Unlock()
	if s == nil {
		return Response{}, ErrNoSession
	}
	command["_timeout"] = timeout
	return s.proc.call(ctx, command)
}

func newID() string {
	var b [16]byte
	if _, err := rand.Read(b[:]); err != nil {
		return fmt.Sprintf("s%d", time.Now().UnixNano())
	}
	return hex.EncodeToString(b[:])
}

func validSessionID(id string) bool {
	if len(id) < 2 || len(id) > 128 {
		return false
	}
	for _, r := range id {
		if (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9') || r == '.' || r == '_' || r == '-' {
			continue
		}
		return false
	}
	return true
}

// RespondUI answers an extension dialog. Fire-and-forget requests should not
// be answered.
func (m *Manager) RespondUI(ctx context.Context, sessionID string, resp UIResponse) error {
	if resp.ID == "" {
		return errors.New("empty extension UI id")
	}
	m.mu.Lock()
	s := m.sessions[sessionID]
	m.mu.Unlock()
	if s == nil {
		return ErrNoSession
	}
	// "Always allow" to a request the bridge offered it for saves the grant
	// before pi hears the answer, so the next identical call already matches
	// it; a failure leaves the request open. Any other answer, including the
	// same text to another select, goes to pi unchanged; the bridge denies
	// an "Always allow" it did not offer.
	var undo func() error
	if resp.Value != nil && *resp.Value == allowAlways {
		if offer, ok := s.always.find(resp.ID); ok {
			var err error
			if undo, err = m.saveAlways(s, offer); err != nil {
				return err
			}
		}
	}
	command := map[string]any{"type": "extension_ui_response", "id": resp.ID}
	if resp.Value != nil {
		command["value"] = *resp.Value
	}
	if resp.Confirmed != nil {
		command["confirmed"] = *resp.Confirmed
	}
	if resp.Cancelled != nil {
		command["cancelled"] = *resp.Cancelled
	}
	frame, err := encodeFrame(command)
	if err != nil {
		return err
	}
	wctx, cancel := context.WithTimeout(ctx, commandTimeout)
	defer cancel()
	if err := s.proc.write(wctx, frame); err != nil {
		// pi did not get the answer, so the call did not run: take back a
		// grant this answer added, and leave the request open.
		if undo != nil {
			if undoErr := undo(); undoErr != nil {
				return fmt.Errorf("%w; the command was still saved as always allowed (remove it in Settings → Approvals): %v", err, undoErr)
			}
		}
		return err
	}
	s.always.drop(resp.ID)
	return nil
}

func (m *Manager) closeByFile(path string) {
	abs, err := filepath.Abs(path)
	if err != nil {
		return
	}
	m.closeFile(abs)
}

// closeFile stops every process registered for an absolute session file.
func (m *Manager) closeFile(abs string) {
	m.mu.Lock()
	stops := m.detachFileLocked(abs)
	m.mu.Unlock()
	for _, stop := range stops {
		stop()
	}
}

func (m *Manager) exportHtml(ctx context.Context, path string) (string, error) {
	abs, err := filepath.Abs(path)
	if err != nil {
		return "", err
	}
	m.mu.Lock()
	var target, cwd string
	for id, s := range m.sessions {
		if s.info.File == abs {
			target, cwd = id, s.info.Cwd
			break
		}
	}
	m.mu.Unlock()
	if target == "" {
		return "", errors.New("open the session before exporting it")
	}
	resp, err := m.call(ctx, target, map[string]any{"type": "export_html"}, 60*time.Second)
	if err != nil {
		return "", err
	}
	var data struct {
		Path string `json:"path"`
	}
	if err := json.Unmarshal(resp.Data, &data); err != nil {
		return "", err
	}
	return exportPath(cwd, data.Path)
}

// exportPath makes pi's export_html result absolute. pi writes the file
// relative to its process working directory, which is the session's Cwd,
// and returns that relative name; a path pi already made absolute is kept.
func exportPath(cwd, p string) (string, error) {
	if p == "" {
		return "", errors.New("pi did not report where it wrote the export; update pi and try again")
	}
	if filepath.IsAbs(p) {
		return p, nil
	}
	return filepath.Join(cwd, p), nil
}
