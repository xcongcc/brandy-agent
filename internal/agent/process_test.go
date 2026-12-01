package agent

import (
	"context"
	"errors"
	"io"
	"os"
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
	record := func(raw []byte) { delivered = append(delivered, string(raw)) }
	p := &process{
		done:    make(chan struct{}),
		pending: map[string]chan Response{},
		opts:    processOptions{onRecord: record, onUI: record},
	}
	close(p.done)
	p.dispatch([]byte(`{"type":"agent_settled"}`))
	p.dispatch([]byte(`{"type":"extension_ui_request","id":"ui-1"}`))
	p.dispatch([]byte(`{"type":"cut`))
	p.deliver(p.opts.onRecord, []byte(`{"type":"error","error":"pi record exceeded limit"}`))
	if len(delivered) != 0 {
		t.Fatalf("records delivered after exit: %q", delivered)
	}
}
