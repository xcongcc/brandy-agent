package agent

import (
	"context"
	"encoding/json"
	"errors"
	"slices"
	"sync"
	"testing"
	"time"

	"brandy-agent/internal/pitest"
)

func TestRuntimeDiagnosticsRetention(t *testing.T) {
	m := &Manager{}
	if got, err := json.Marshal(RuntimeDiagnostics(m)); err != nil || string(got) != `[]` {
		t.Fatalf("empty snapshot: %s, %v", got, err)
	}
	m.diagnostics.record(DiagnosticMalformedRecord)
	for range diagnosticCapacity - 1 {
		m.diagnostics.record(DiagnosticMalformedResponse)
	}
	m.diagnostics.record(DiagnosticResponseDeadline)
	m.diagnostics.record(RuntimeDiagnostic("synthetic arbitrary value"))
	got := RuntimeDiagnostics(m)
	if len(got) != 128 || got[0] != DiagnosticMalformedResponse || got[127] != DiagnosticResponseDeadline {
		t.Fatalf("retained: %v", got)
	}
	got[0] = DiagnosticOversizedRecord
	if again := RuntimeDiagnostics(m); again[0] != DiagnosticMalformedResponse {
		t.Fatal("snapshot aliases store")
	}
	if len(RuntimeDiagnostics(&Manager{})) != 0 {
		t.Fatal("store is shared across managers")
	}
}

func TestRuntimeDiagnosticsConcurrent(t *testing.T) {
	m := &Manager{}
	var wg sync.WaitGroup
	start := make(chan struct{})
	for range 8 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			<-start
			for range diagnosticCapacity {
				m.diagnostics.record(DiagnosticOversizedRecord)
				got := RuntimeDiagnostics(m)
				if len(got) > diagnosticCapacity {
					t.Error("snapshot exceeds capacity")
				}
				for _, kind := range got {
					if kind != DiagnosticOversizedRecord {
						t.Errorf("unexpected classification: %q", kind)
					}
				}
			}
		}()
	}
	close(start)
	wg.Wait()
	if len(RuntimeDiagnostics(m)) != diagnosticCapacity {
		t.Fatal("buffer not full")
	}
}

func TestRuntimeDiagnosticsOwnedProcess(t *testing.T) {
	m, log := newFakeManager(t, pitest.Script{Sequence: []pitest.Program{{Rules: []pitest.Rule{
		pitest.On("get_state", pitest.Reply(`{"sessionId":"$BRANDY_AGENT_SESSION_ID"}`)),
		pitest.On("diagnostic_probe", pitest.Emit("synthetic malformed payload"), pitest.Step{BadResponse: true}, pitest.Reject("synthetic rejection")),
		pitest.On("deadline_probe", pitest.NoReply()),
		pitest.On("cancel_probe", pitest.Emit(`{"type":"synthetic_cancel_ready"}`), pitest.NoReply()),
	}}}})
	info, err := m.Start(t.Context(), StartRequest{Cwd: workDir(t, m)})
	if err != nil {
		t.Fatal(err)
	}
	if _, err = m.call(t.Context(), info.ID, map[string]any{"type": "diagnostic_probe"}, commandTimeout); err == nil {
		t.Fatal("expected rejection")
	}
	if _, err = m.call(t.Context(), info.ID, map[string]any{"type": "deadline_probe"}, 2*time.Second); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("expected deadline: %v", err)
	}
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	result := make(chan error, 1)
	go func() {
		_, err := m.call(ctx, info.ID, map[string]any{"type": "cancel_probe"}, commandTimeout)
		result <- err
	}()
	log.waitFor(t, "cancel request receipt", isRecord(info.ID, `{"type":"synthetic_cancel_ready"}`))
	cancel()
	select {
	case err := <-result:
		if !errors.Is(err, context.Canceled) {
			t.Fatalf("expected cancellation: %v", err)
		}
	case <-time.After(commandTimeout):
		t.Fatal("cancel did not finish")
	}
	got := RuntimeDiagnostics(m)
	want := []RuntimeDiagnostic{DiagnosticMalformedRecord, DiagnosticMalformedResponse, DiagnosticResponseDeadline}
	if !slices.Equal(got, want) {
		t.Fatalf("diagnostics: %v, want %v", got, want)
	}
	raw, err := json.Marshal(got)
	if err != nil || string(raw) != `["malformed_record","malformed_response","response_deadline"]` {
		t.Fatalf("schema: %s, %v", raw, err)
	}
}

// Exercise the exit ownership boundary independently of the race between
// Start cleanup and the process exit callback.
func TestRuntimeDiagnosticsExitOwnership(t *testing.T) {
	for _, tc := range []struct {
		name         string
		ready, owned bool
	}{
		{"starting", false, true},
		{"detached", true, false},
		{"ready", true, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			m := &Manager{sessions: map[string]*session{}}
			s := &session{ready: tc.ready}
			if tc.owned {
				m.sessions["id"] = s
			} else {
				m.sessions["id"] = &session{ready: true}
			}
			if got := m.sessionExited("id", s); got != tc.owned {
				t.Fatalf("owned exit = %v", got)
			}
			if m.sessionExited("id", s) {
				t.Fatal("repeated exit retained ownership")
			}
			var want []RuntimeDiagnostic
			if tc.ready && tc.owned {
				want = []RuntimeDiagnostic{DiagnosticUnexpectedExit}
			}
			got := RuntimeDiagnostics(m)
			if !slices.Equal(got, want) {
				t.Fatalf("diagnostics = %v, want %v", got, want)
			}
			if tc.ready && tc.owned {
				if raw, err := json.Marshal(got); err != nil || string(raw) != `["unexpected_exit"]` {
					t.Fatalf("exit schema: %s, %v", raw, err)
				}
			}
		})
	}
}
