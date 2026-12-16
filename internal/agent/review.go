package agent

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"time"

	"brandy-agent/internal/gitx"
)

// reviewCommand is the bridge command that starts review mode (ADR-044).
// Only StartReview sends it: Prompt refuses it, so the diff a review shows
// pi is always the one Go read.
const reviewCommand = "/brandy-agent-review"

// ReviewRequest asks for a read-only review of changes in a session's
// project. Target is "uncommitted", "staged", or "branch"; Base names the
// branch or commit a branch review compares with.
type ReviewRequest struct {
	SessionID string `json:"sessionId"`
	Target    string `json:"target"`
	Base      string `json:"base,omitempty"`
}

// ReviewStarted describes the review StartReview sent to pi.
type ReviewStarted struct {
	ID           string `json:"id"`
	Files        int    `json:"files"`
	OmittedCount int    `json:"omittedCount"`
	SkippedCount int    `json:"skippedCount"`
	Truncated    bool   `json:"truncated"`
}

// reviewPayload is the JSON after `/brandy-agent-review start`; the bridge
// checks the same shape (parseReviewRequest).
type reviewPayload struct {
	ID string `json:"id"`
	gitx.ReviewDiff
}

// SetReviewGate sets where review diffs may run git: the projects the user
// trusted (ADR-021). Without one, reviews are refused.
func SetReviewGate(m *Manager, gate gitx.Gate) {
	m.mu.Lock()
	m.reviewGate = gate
	m.mu.Unlock()
}

// StartReview reads the chosen changes of the session's project with Go's
// hardened git and starts a read-only review run in the session through the
// bridge. The session must be idle. The project is the session's own
// directory, never one the page names.
func (m *Manager) StartReview(ctx context.Context, req ReviewRequest) (ReviewStarted, error) {
	m.mu.Lock()
	s := m.sessions[req.SessionID]
	gate := m.reviewGate
	var cwd string
	busy := false
	if s != nil {
		cwd = s.info.Cwd
		busy = s.info.Streaming || s.info.Compacting
	}
	m.mu.Unlock()
	if s == nil {
		return ReviewStarted{}, ErrNoSession
	}
	if busy {
		return ReviewStarted{}, errors.New("wait for the current run to finish before starting a review")
	}
	diff, err := gitx.Review(ctx, gate, cwd, req.Target, req.Base)
	if err != nil {
		return ReviewStarted{}, err
	}
	payload := reviewPayload{ID: newID(), ReviewDiff: diff}
	data, err := json.Marshal(payload)
	if err != nil {
		return ReviewStarted{}, err
	}
	message := reviewCommand + " start " + string(data)
	resp, err := m.call(ctx, req.SessionID, map[string]any{"type": "prompt", "message": message}, 30*time.Second)
	if err != nil {
		return ReviewStarted{}, err
	}
	if promptDisposition(resp) != "handled" {
		return ReviewStarted{}, errors.New("pi did not run brandy's review command")
	}
	return ReviewStarted{
		ID:           payload.ID,
		Files:        len(diff.Files),
		OmittedCount: diff.OmittedCount,
		SkippedCount: diff.SkippedCount,
		Truncated:    diff.Truncated,
	}, nil
}

// isReviewCommand reports a prompt that may run the bridge's review
// command, which only StartReview may send. Any name it begins is refused,
// whatever follows it.
func isReviewCommand(message string) bool {
	return strings.HasPrefix(strings.TrimLeft(message, " \t\r\n"), reviewCommand)
}

// CancelReview ends the session's review once pi is idle, recording it as
// cancelled: a review whose run never started stays on until then. It never
// changes the tools of a run in progress; Abort stops a running review, and
// the bridge records that as cancelled too.
func (m *Manager) CancelReview(ctx context.Context, id string) error {
	resp, err := m.call(ctx, id, map[string]any{"type": "prompt", "message": reviewCommand + " cancel"}, 30*time.Second)
	if err != nil {
		return err
	}
	if promptDisposition(resp) != "handled" {
		return errors.New("pi did not run brandy's review command")
	}
	return nil
}
