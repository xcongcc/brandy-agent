package agent

import (
	"encoding/json"
	"fmt"
	"path/filepath"
	"runtime"
	"strings"
	"sync"

	"brandy-agent/internal/bridge"
	"brandy-agent/internal/piinfo"
)

// The bridge's status keys that Go consumes (BRIDGE_STATUS_KEY and
// BRIDGE_EVENTS_KEY in internal/bridge/bridge.ts).
const (
	bridgeStatusKey = "brandy-agent:bridge"
	bridgeEventsKey = "brandy-agent:bridge-events"
)

// handshake collects what a starting pi says about the bridge before its
// first response: the handshake status and the bridge's first
// extension_error, which explains a missing handshake. pi runs
// session_start before it serves RPC, so a handshake that arrives later does
// not count. Errors from the user's other extensions are not the bridge's
// and never explain its failure.
type handshake struct {
	// bridgePath is the path Start passes with -e; pi reports it as the
	// extensionPath of the bridge's errors.
	bridgePath string
	mu         sync.Mutex
	sealed     bool
	received   bool
	missing    []string
	malformed  string
	extError   string
}

func (h *handshake) receive(text string) {
	var frame struct {
		Missing []string `json:"missing"`
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.sealed || h.received {
		return
	}
	h.received = true
	if err := json.Unmarshal([]byte(text), &frame); err != nil || frame.Missing == nil {
		h.malformed = text
		return
	}
	h.missing = frame.Missing
}

func (h *handshake) observe(raw []byte) {
	var rec struct {
		Type          string `json:"type"`
		ExtensionPath string `json:"extensionPath"`
		Event         string `json:"event"`
		Error         string `json:"error"`
	}
	if json.Unmarshal(raw, &rec) != nil || rec.Type != "extension_error" || !samePath(rec.ExtensionPath, h.bridgePath) {
		return
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	if !h.sealed && h.extError == "" {
		h.extError = strings.TrimSpace(rec.Error)
		if h.extError == "" {
			h.extError = "an extension failed"
		}
		if rec.Event != "" {
			h.extError += " (in " + rec.Event + ")"
		}
	}
}

// seal ends the handshake at pi's first response.
func (h *handshake) seal() {
	h.mu.Lock()
	h.sealed = true
	h.mu.Unlock()
}

// check reports why the session must not start, or nil when the bridge
// started completely.
func (h *handshake) check(piVersion string) error {
	h.mu.Lock()
	defer h.mu.Unlock()
	switch {
	case !h.received:
		detail := h.extError
		if detail == "" {
			detail = "no handshake before get_state"
		}
		return fmt.Errorf("brandy's bridge did not start in pi %s (bridge %s): %s. Update pi to a supported version or start the chat again; Settings → Diagnostics shows the pi in use", piVersion, bridge.Version, detail)
	case h.malformed != "":
		return fmt.Errorf("brandy's bridge did not start in pi %s (bridge %s): malformed handshake %q. Update pi to a supported version or start the chat again; Settings → Diagnostics shows the pi in use", piVersion, bridge.Version, h.malformed)
	case len(h.missing) > 0:
		return fmt.Errorf("pi %s lacks APIs brandy's bridge needs: %s (bridge %s). Install a pi version brandy supports (>=%s, <%d.0.0) and check it again in Settings", piVersion, strings.Join(h.missing, ", "), bridge.Version, piinfo.Min, piinfo.MaxMajor)
	}
	return nil
}

// samePath compares pi's extensionPath with the path Go passed: pi resolves
// it with Node's path.resolve, which only cleans an absolute path, and
// Windows paths ignore case.
func samePath(reported, passed string) bool {
	if reported == "" || passed == "" {
		return false
	}
	a, b := filepath.Clean(reported), filepath.Clean(passed)
	if runtime.GOOS == "windows" {
		return strings.EqualFold(a, b)
	}
	return a == b
}

// statusFrame returns the key and text of an extension setStatus request.
func statusFrame(raw []byte) (key, text string, ok bool) {
	var req struct {
		Method     string  `json:"method"`
		StatusKey  string  `json:"statusKey"`
		StatusText *string `json:"statusText"`
	}
	if json.Unmarshal(raw, &req) != nil || req.Method != "setStatus" {
		return "", "", false
	}
	if req.StatusText != nil {
		text = *req.StatusText
	}
	return req.StatusKey, text, true
}

func decodeCounts(text string) map[string]int {
	counts := map[string]int{}
	_ = json.Unmarshal([]byte(text), &counts)
	return counts
}
