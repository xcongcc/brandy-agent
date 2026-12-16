package agent

import (
	"encoding/json"
	"errors"
	"slices"
	"strings"
	"sync"

	"brandy-agent/internal/approvals"
	"brandy-agent/internal/sessions"
	"brandy-agent/internal/trust"
)

// The bridge's approval protocol (internal/bridge/bridge.ts): the select title
// starts with approvalMarker, and allowAlways is offered only for a call a
// saved grant may cover, in a session started with saved grants.
const (
	approvalMarker = "brandy-agent:approval\n"
	allowAlways    = "Always allow"
	// maxAlwaysOffers bounds the requests remembered per session; pi does
	// not report a select it gave up on, so old entries are dropped.
	maxAlwaysOffers = 32
)

// ErrNotAlwaysAllowable answers "Always allow" for a request the bridge did
// not offer it for.
var ErrNotAlwaysAllowable = errors.New("this request cannot be always allowed")

// alwaysOffer is an approval request the bridge offered "Always allow" for,
// as Go relayed it to the page.
type alwaysOffer struct {
	id      string
	tool    string
	command string
}

// alwaysOffers remembers, per session, the open approval requests that offer
// "Always allow". The grant Go saves comes from the request pi sent, never
// from the page.
type alwaysOffers struct {
	mu     sync.Mutex
	offers []alwaysOffer
}

// note records raw when it is an approval request offering "Always allow".
func (a *alwaysOffers) note(raw []byte) {
	var req struct {
		ID      string   `json:"id"`
		Method  string   `json:"method"`
		Title   string   `json:"title"`
		Options []string `json:"options"`
	}
	if json.Unmarshal(raw, &req) != nil || req.Method != "select" || req.ID == "" {
		return
	}
	if !strings.HasPrefix(req.Title, approvalMarker) || !slices.Contains(req.Options, allowAlways) {
		return
	}
	var body struct {
		Tool    string `json:"tool"`
		Command string `json:"command"`
	}
	if json.Unmarshal([]byte(req.Title[len(approvalMarker):]), &body) != nil {
		return
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	if len(a.offers) == maxAlwaysOffers {
		a.offers = a.offers[1:]
	}
	a.offers = append(a.offers, alwaysOffer{id: req.ID, tool: body.Tool, command: body.Command})
}

// find returns the request id if it offered "Always allow".
func (a *alwaysOffers) find(id string) (alwaysOffer, bool) {
	a.mu.Lock()
	defer a.mu.Unlock()
	for _, offer := range a.offers {
		if offer.id == id {
			return offer, true
		}
	}
	return alwaysOffer{}, false
}

// drop forgets an answered request.
func (a *alwaysOffers) drop(id string) {
	a.mu.Lock()
	defer a.mu.Unlock()
	a.offers = slices.DeleteFunc(a.offers, func(offer alwaysOffer) bool { return offer.id == id })
}

// SetApprovalGrants sets the store of saved "Always allow" grants. Without
// one, sessions start without saved grants and the bridge never offers
// "Always allow".
func SetApprovalGrants(m *Manager, store *approvals.Store) {
	m.mu.Lock()
	m.grants = store
	m.mu.Unlock()
}

// grantsFor returns the grants file and workspace key the bridge gets for a
// session in cwd: both empty unless the user trusted the project explicitly
// (trust.Info.GitAllowed), so an untrusted folder, or one treated as trusted
// only because pi loads nothing from it, gets no saved grants.
func (m *Manager) grantsFor(info trust.Info) (file, workspace string) {
	m.mu.Lock()
	store := m.grants
	m.mu.Unlock()
	if store == nil || !info.GitAllowed {
		return "", ""
	}
	return store.Path(), info.Path
}

// saveAlways saves the grant for an "Always allow" answer. It fails unless
// the bridge offered the option for this request in a session started with
// saved grants, and the project is still explicitly trusted. On failure the
// request stays open, so the user can answer it another way.
func (m *Manager) saveAlways(s *session, id string) error {
	offer, ok := s.always.find(id)
	if !ok || s.grantWorkspace == "" {
		return ErrNotAlwaysAllowable
	}
	m.mu.Lock()
	store := m.grants
	m.mu.Unlock()
	if store == nil {
		return ErrNotAlwaysAllowable
	}
	if !trust.GitAllowed(s.info.Cwd, sessions.AgentDir(), m.settings) {
		return errors.New("this project is no longer trusted, so nothing can be always allowed in it")
	}
	return store.Add(approvals.Grant{Workspace: s.grantWorkspace, Tool: offer.tool, Command: offer.command})
}
