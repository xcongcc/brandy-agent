package app

import (
	"errors"

	"brandy-agent/internal/sessions"
	"brandy-agent/internal/settings"
	"brandy-agent/internal/trust"
	"brandy-agent/internal/workspace"
)

// WorkspaceTrust reports whether project-local pi resources may load. The
// session manager derives --approve from the same state.
func (s *Service) WorkspaceTrust(path string) (trust.Info, error) {
	abs, err := workspace.Normalize(path)
	if err != nil {
		return trust.Info{}, err
	}
	return trust.Resolve(s.store, abs, sessions.AgentDir())
}

// SetTrust persists the app's trust decision for one workspace. Trusting
// records the resources present now; a later change needs a new review.
// Pi's own trust store is never written.
func (s *Service) SetTrust(path, decision string) (trust.Info, error) {
	abs, err := workspace.Normalize(path)
	if err != nil {
		return trust.Info{}, err
	}
	var d settings.TrustDecision
	switch decision {
	case "trusted":
		d = settings.TrustTrusted
	case "untrusted":
		d = settings.TrustUntrusted
	case "undecided", "":
		d = settings.TrustUnknown
	default:
		return trust.Info{}, errors.New("trust decision must be trusted, untrusted, or undecided")
	}
	return trust.Decide(s.store, abs, sessions.AgentDir(), d)
}
