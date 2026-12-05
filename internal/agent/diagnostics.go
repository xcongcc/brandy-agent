package agent

import "sync"

// RuntimeDiagnostic is a fixed classification, with no instance-specific data.
type RuntimeDiagnostic string

const (
	DiagnosticOversizedRecord   RuntimeDiagnostic = "oversized_record"
	DiagnosticMalformedRecord   RuntimeDiagnostic = "malformed_record"
	DiagnosticMalformedResponse RuntimeDiagnostic = "malformed_response"
	DiagnosticResponseDeadline  RuntimeDiagnostic = "response_deadline"
	DiagnosticUnexpectedExit    RuntimeDiagnostic = "unexpected_exit"
)

const diagnosticCapacity = 128

// runtimeDiagnostics retains the most recent classifications in insertion order.
type runtimeDiagnostics struct {
	mu         sync.Mutex
	entries    [diagnosticCapacity]RuntimeDiagnostic
	next, size int
}

func (d *runtimeDiagnostics) record(kind RuntimeDiagnostic) {
	switch kind {
	case DiagnosticOversizedRecord, DiagnosticMalformedRecord, DiagnosticMalformedResponse, DiagnosticResponseDeadline, DiagnosticUnexpectedExit:
	default:
		return
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	d.entries[d.next] = kind
	d.next = (d.next + 1) % diagnosticCapacity
	if d.size < diagnosticCapacity {
		d.size++
	}
}

// RuntimeDiagnostics returns an independent, oldest-first snapshot of the
// manager's recent RPC classifications. Reading does not clear the buffer.
// This package function is deliberately not a renderer-bound Manager method.
func RuntimeDiagnostics(m *Manager) []RuntimeDiagnostic {
	d := &m.diagnostics
	d.mu.Lock()
	defer d.mu.Unlock()
	out := make([]RuntimeDiagnostic, d.size)
	for i := range out {
		out[i] = d.entries[(d.next-d.size+i+diagnosticCapacity)%diagnosticCapacity]
	}
	return out
}
