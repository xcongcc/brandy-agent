package agent

import (
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"slices"
	"strings"
	"testing"
)

func TestReadRecordsSkipsOversizedLine(t *testing.T) {
	var lines []string
	var long int
	readRecords(strings.NewReader("ok\n123456789\nafter\n"), 8,
		func(line []byte) { lines = append(lines, string(line)) },
		func() { long++ },
	)
	if strings.Join(lines, "|") != "ok|after" {
		t.Fatalf("lines = %v", lines)
	}
	if long != 1 {
		t.Fatalf("tooLong = %d, want 1", long)
	}
}

func TestReadRecordsKeepsFinalLineWithoutNewline(t *testing.T) {
	var lines []string
	readRecords(strings.NewReader("one\ntail"), 16,
		func(line []byte) { lines = append(lines, string(line)) },
		nil,
	)
	if strings.Join(lines, "|") != "one|tail" {
		t.Fatalf("lines = %v", lines)
	}
}

func TestReadRecordsDropsLineCutByClose(t *testing.T) {
	var lines []string
	r := io.MultiReader(strings.NewReader("one\n{\"type\":\"cut"), closedReader{})
	readRecords(r, 64,
		func(line []byte) { lines = append(lines, string(line)) },
		nil,
	)
	if strings.Join(lines, "|") != "one" {
		t.Fatalf("lines = %v", lines)
	}
}

// closedReader fails the way a pipe read end does after exit handling
// closes it.
type closedReader struct{}

func (closedReader) Read([]byte) (int, error) { return 0, os.ErrClosed }

func TestAwaitPrefersDeliveredResponseOverExit(t *testing.T) {
	p := &process{done: make(chan struct{}), waitErr: errors.New("exit status 1")}
	close(p.done)
	// Both select cases are ready on every attempt; only the pre-check makes
	// the delivered response win each time.
	for i := range 64 {
		ch := make(chan Response, 1)
		ch <- Response{Type: "response", Command: "get_state", Success: true}
		resp, err := p.await(context.Background(), ch, func() {})
		if err != nil || !resp.Success {
			t.Fatalf("attempt %d: a delivered response lost to the exit: %+v, %v", i, resp, err)
		}
	}
}

func TestNothingIsDeliveredAfterExit(t *testing.T) {
	var delivered []string
	m := &Manager{}
	record := func(raw []byte) { delivered = append(delivered, string(raw)) }
	p := &process{
		done:    make(chan struct{}),
		pending: map[string]pendingResponse{},
		opts:    processOptions{onRecord: record, onUI: record, onDiagnostic: m.diagnostics.record},
	}
	close(p.done)
	p.dispatch([]byte(`{"type":"agent_settled"}`))
	p.dispatch([]byte(`{"type":"extension_ui_request","id":"ui-1"}`))
	p.dispatch([]byte(`{"type":"cut`))
	p.dispatch([]byte(`{"type":"response","success":"invalid"}`))
	p.rejectRecord(DiagnosticOversizedRecord, []byte(`{"type":"error","error":"pi record exceeded limit"}`))
	if got := RuntimeDiagnostics(m); len(got) != 0 {
		t.Fatalf("diagnostics recorded after exit: %v", got)
	}
	if len(delivered) != 0 {
		t.Fatalf("records delivered after exit: %q", delivered)
	}
}

func TestStderrTailSkipsOverlongLine(t *testing.T) {
	r, w, err := os.Pipe()
	if err != nil {
		t.Fatal(err)
	}
	p := &process{stderr: r, stderrDone: make(chan struct{})}
	written := make(chan error, 1)
	go func() {
		var b strings.Builder
		for i := range 300 {
			fmt.Fprintf(&b, "line %d\n", i)
		}
		b.WriteString(strings.Repeat("x", stderrLineBytes+1) + "\n")
		b.WriteString("\n\r\n")
		b.WriteString(strings.Repeat("y", stderrLineBytes) + "\n")
		b.WriteString("last words\n")
		_, err := io.WriteString(w, b.String())
		_ = w.Close()
		written <- err
	}()
	p.readStderr()
	_ = r.Close()
	if err := <-written; err != nil {
		t.Fatal(err)
	}
	lines := strings.Split(p.StderrTail(), "\n")
	if len(lines) != stderrLines {
		t.Fatalf("tail has %d lines, want %d", len(lines), stderrLines)
	}
	want := []string{stderrTooLong, strings.Repeat("y", stderrLineBytes), "last words"}
	if got := lines[len(lines)-3:]; !slices.Equal(got, want) {
		t.Fatalf("tail ends with lines of %d, %d and %d bytes; want the marker, the line at the limit, and the last line", len(got[0]), len(got[1]), len(got[2]))
	}
	if lines[0] != "line 103" {
		t.Fatalf("oldest kept line = %q, want %q", lines[0], "line 103")
	}
	for i, line := range lines {
		if line == "" {
			t.Fatalf("blank stderr line kept at %d", i)
		}
		if len(line) > stderrLineBytes {
			t.Fatalf("line %d has %d bytes, over the %d-byte limit", i, len(line), stderrLineBytes)
		}
	}
}
