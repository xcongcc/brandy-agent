package app

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"

	"github.com/egoist/mygo"

	"brandy-agent/internal/agent"
	"brandy-agent/internal/sessions"
)

// SessionsService exposes pi's session files for display and management.
// It never writes session content; deletion goes through the system trash.
type SessionsService struct {
	agent *agent.Manager
	trash func(string) error
}

// NewSessions creates the session service. mgr may be nil in tests.
func NewSessions(mgr *agent.Manager) *SessionsService {
	return &SessionsService{agent: mgr, trash: mygo.Shell.TrashItem}
}

// List returns recent sessions for a workspace.
func (s *SessionsService) List(workspace string, limit int) ([]sessions.Summary, error) {
	if strings.TrimSpace(workspace) == "" {
		return nil, errors.New("empty workspace")
	}
	return sessions.List(workspace, limit)
}

// Search returns session text matches for the command palette.
func (s *SessionsService) Search(ctx context.Context, workspace, query string, limit int) ([]sessions.SearchHit, error) {
	if strings.TrimSpace(workspace) == "" {
		return nil, errors.New("empty workspace")
	}
	return sessions.Search(ctx, workspace, query, limit)
}

// Read returns the newest page of a session file's active branch. The page
// aborts the read when the session closes or is replaced.
func (s *SessionsService) Read(ctx context.Context, path string) (sessions.Transcript, error) {
	if !sessions.AllowedPath(path) {
		return sessions.Transcript{}, errors.New("not a pi session file")
	}
	return sessions.Read(ctx, path)
}

// ReadAt returns the newest page of the active branch ending at a specific leaf.
func (s *SessionsService) ReadAt(ctx context.Context, path, leafID string) (sessions.Transcript, error) {
	if !sessions.AllowedPath(path) {
		return sessions.Transcript{}, errors.New("not a pi session file")
	}
	return sessions.ReadAt(ctx, path, leafID)
}

// ReadEarlier returns the page of the active branch before cursor, or fails
// with "session history changed" when the file no longer matches it.
func (s *SessionsService) ReadEarlier(ctx context.Context, path string, cursor sessions.Cursor) (sessions.Page, error) {
	if !sessions.AllowedPath(path) {
		return sessions.Page{}, errors.New("not a pi session file")
	}
	return sessions.ReadEarlier(ctx, path, cursor)
}

// Summary returns one session's sidebar metadata.
func (s *SessionsService) Summary(path string) (sessions.Summary, error) {
	if !sessions.AllowedPath(path) {
		return sessions.Summary{}, errors.New("not a pi session file")
	}
	return sessions.ReadSummary(path)
}

// Delete waits for known writers to exit, then moves the file to the trash.
func (s *SessionsService) Delete(ctx context.Context, path string) error {
	if !sessions.AllowedPath(path) {
		return errors.New("not a pi session file")
	}
	abs, err := filepath.Abs(path)
	if err != nil {
		return err
	}
	if s.agent != nil {
		return agent.TrashSessionFile(ctx, s.agent, abs, s.trash)
	}
	if err := context.Cause(ctx); err != nil {
		return err
	}
	return s.trash(abs)
}

// Reveal shows a session file in the file manager.
func (s *SessionsService) Reveal(path string) error {
	if !sessions.AllowedPath(path) {
		return errors.New("not a pi session file")
	}
	if _, err := os.Stat(path); err != nil {
		return err
	}
	return mygo.Shell.OpenPath(filepath.Dir(path))
}

// ExportHtml asks pi to export a session, returning the absolute output path.
func (s *SessionsService) ExportHtml(ctx context.Context, path string) (string, error) {
	if !sessions.AllowedPath(path) {
		return "", errors.New("not a pi session file")
	}
	if s.agent == nil {
		return "", errors.New("agent is not available")
	}
	return agent.ExportHtml(ctx, s.agent, path)
}
