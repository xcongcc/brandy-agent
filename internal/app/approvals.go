package app

import (
	"errors"

	"brandy-agent/internal/approvals"
)

// ApprovalGrants is the Settings list of saved "Always allow" grants.
// Damaged explains why none of them apply; the list is then empty.
type ApprovalGrants struct {
	Grants  []approvals.Grant `json:"grants"`
	Damaged string            `json:"damaged,omitempty"`
}

// SetApprovalGrants sets the store that Settings lists and edits; it must be
// the one the session manager passes to the bridge.
func SetApprovalGrants(s *Service, store *approvals.Store) { s.grants = store }

// ApprovalGrants lists the saved grants.
func (s *Service) ApprovalGrants() (ApprovalGrants, error) {
	if s.grants == nil {
		return ApprovalGrants{Grants: []approvals.Grant{}}, nil
	}
	grants, err := s.grants.Load()
	if errors.Is(err, approvals.ErrDamaged) {
		return ApprovalGrants{Grants: []approvals.Grant{}, Damaged: err.Error()}, nil
	}
	if err != nil {
		return ApprovalGrants{}, err
	}
	return ApprovalGrants{Grants: grants}, nil
}

// RevokeApprovalGrant removes one saved grant. Running sessions ask again
// from their next matching call.
func (s *Service) RevokeApprovalGrant(workspace, tool, command string) error {
	if s.grants == nil {
		return errors.New("saved approvals are not available")
	}
	return s.grants.Revoke(workspace, tool, command)
}

// ClearApprovalGrants removes every saved grant. A damaged file is kept as
// approvals.json.corrupt-<time>.
func (s *Service) ClearApprovalGrants() error {
	if s.grants == nil {
		return errors.New("saved approvals are not available")
	}
	return s.grants.Clear()
}
