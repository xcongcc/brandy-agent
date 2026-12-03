package agent

import (
	"encoding/json"
	"strconv"
	"strings"
	"testing"
	"time"
)

// recordEvent wraps a pi record as the manager pushes it.
func recordEvent(sessionID string, raw []byte) Event {
	return Event{SessionID: sessionID, Kind: "event", Raw: RawJSON(raw)}
}

func updateEvent(t *testing.T, typ string, index int, delta string) []byte {
	t.Helper()
	raw, err := json.Marshal(map[string]any{
		"type": "message_update",
		"assistantMessageEvent": map[string]any{
			"type":         typ,
			"contentIndex": index,
			"delta":        delta,
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	return raw
}

// collect waits for want events. The timeout only bounds a hang: no
// assertion depends on how long the coalescer takes.
func collect(t *testing.T, ch <-chan Event, want int) []Event {
	t.Helper()
	var out []Event
	deadline := time.After(10 * time.Second)
	for len(out) < want {
		select {
		case ev := <-ch:
			out = append(out, ev)
		case <-deadline:
			t.Fatalf("got %d events, want %d: %+v", len(out), want, out)
		}
	}
	return out
}

// startCoalescer returns a coalescer whose flush window ends only when the
// test sends on the returned channel.
func startCoalescer(t *testing.T) (*coalescer, <-chan Event, chan<- time.Time) {
	t.Helper()
	ch := make(chan Event, 16)
	ticks := make(chan time.Time)
	c := newCoalescerTicks(func(ev Event) { ch <- ev }, ticks, func() {})
	t.Cleanup(c.Close)
	return c, ch, ticks
}

func TestCoalescerMergesTextDeltas(t *testing.T) {
	c, ch, _ := startCoalescer(t)
	c.Push(recordEvent("s1", updateEvent(t, "text_delta", 0, "hel")))
	c.Push(recordEvent("s1", updateEvent(t, "text_delta", 0, "lo")))
	// No tick: the status flushes both deltas in one window.
	c.Push(Event{SessionID: "s1", Kind: "status", Status: "idle"})
	evs := collect(t, ch, 2)
	if evs[0].Kind != "text" || evs[0].Delta != "hello" || evs[0].SessionID != "s1" {
		t.Fatalf("unexpected: %+v", evs)
	}
	if evs[1].Kind != "status" || evs[1].Status != "idle" {
		t.Fatalf("status not after the merged text: %+v", evs)
	}
}

func TestCoalescerTickFlushesPending(t *testing.T) {
	c, ch, ticks := startCoalescer(t)
	c.Push(recordEvent("s1", updateEvent(t, "text_delta", 0, "tick")))
	// The run loop may take a tick before the queued delta, so keep ticking
	// until the delta comes out. Nothing else is pending, so it is the only
	// event.
	deadline := time.After(10 * time.Second)
	for {
		select {
		case ticks <- time.Time{}:
		case ev := <-ch:
			if ev.Kind != "text" || ev.Delta != "tick" || ev.SessionID != "s1" {
				t.Fatalf("unexpected: %+v", ev)
			}
			return
		case <-deadline:
			t.Fatal("a tick never flushed the pending delta")
		}
	}
}

func TestCoalescerFlushesBeforeMessageEnd(t *testing.T) {
	c, ch, _ := startCoalescer(t)
	c.Push(recordEvent("s1", updateEvent(t, "text_delta", 0, "a")))
	c.Push(recordEvent("s1", []byte(`{"type":"message_end","message":{"role":"assistant"}}`)))
	evs := collect(t, ch, 2)
	if evs[0].Kind != "text" || evs[0].Delta != "a" {
		t.Fatalf("delta not first: %+v", evs)
	}
	if evs[1].Kind != "event" || evs[1].Raw == nil {
		t.Fatalf("raw event missing: %+v", evs[1])
	}
}

func TestCoalescerSeparatesThinkingAndIndices(t *testing.T) {
	c, ch, _ := startCoalescer(t)
	c.Push(recordEvent("s1", updateEvent(t, "thinking_delta", 0, "think")))
	c.Push(recordEvent("s1", updateEvent(t, "text_delta", 1, "answer")))
	c.Push(recordEvent("s1", toolcallEvent(t, 2, `{"path"`, "")))
	c.Push(recordEvent("s1", updateEvent(t, "text_delta", 1, "!")))
	c.Push(recordEvent("s1", toolcallEvent(t, 3, `{}`, "")))
	c.Push(recordEvent("s1", toolcallEvent(t, 2, `:"a"}`, "")))
	c.Push(Event{SessionID: "s1", Kind: "status", Status: "idle"})
	evs := collect(t, ch, 5)
	seen := map[string]string{}
	for _, ev := range evs[:4] {
		if ev.Kind == "event" {
			got := decodeToolcall(t, ev)
			seen["toolcall"+strconv.Itoa(got.AssistantMessageEvent.ContentIndex)] = got.AssistantMessageEvent.Delta
			continue
		}
		seen[ev.Kind] = ev.Delta
	}
	if seen["thinking"] != "think" || seen["text"] != "answer!" || seen["toolcall2"] != `{"path":"a"}` || seen["toolcall3"] != `{}` {
		t.Fatalf("unexpected: %+v", evs)
	}
	if evs[4].Kind != "status" {
		t.Fatalf("status not last: %+v", evs)
	}
}

func TestCoalescerFlushesBeforeStatus(t *testing.T) {
	c, ch, _ := startCoalescer(t)
	c.Push(recordEvent("s1", updateEvent(t, "text_delta", 0, "last ")))
	c.Push(recordEvent("s1", updateEvent(t, "text_delta", 0, "words")))
	c.Push(Event{SessionID: "s1", Kind: "status", Status: "exited", Error: "exit status 3"})
	c.Push(Event{SessionID: "s2", Kind: "extension-ui", Raw: RawJSON(`{"type":"extension_ui_request","id":"ui-1"}`)})
	evs := collect(t, ch, 3)
	if evs[0].Kind != "text" || evs[0].Delta != "last words" || evs[0].SessionID != "s1" {
		t.Fatalf("pending text must be flushed before the status: %+v", evs)
	}
	if evs[1].Kind != "status" || evs[1].Status != "exited" || evs[1].Error != "exit status 3" {
		t.Fatalf("status not passed through as is: %+v", evs)
	}
	if evs[2].Kind != "extension-ui" || evs[2].SessionID != "s2" || string(evs[2].Raw) != `{"type":"extension_ui_request","id":"ui-1"}` {
		t.Fatalf("extension UI not passed through in order: %+v", evs)
	}
}

func TestCoalescerPushAfterCloseDoesNotBlock(t *testing.T) {
	c := newCoalescer(func(Event) {})
	c.Close()
	returned := make(chan struct{})
	go func() {
		defer close(returned)
		// More than the queue holds: a Push that ignored the stop signal
		// would block once the queue is full.
		for range 2 * cap(c.in) {
			c.Push(Event{SessionID: "s1", Kind: "status", Status: "exited"})
		}
	}()
	select {
	case <-returned:
	case <-time.After(10 * time.Second):
		t.Fatal("Push blocked after Close")
	}
}

// toolcallEvent is pi's message_update record for one tool-call argument
// delta. usage is the raw top-level usage, or empty for none.
func toolcallEvent(t *testing.T, index int, delta, usage string) []byte {
	t.Helper()
	ev := map[string]any{
		"type": "message_update",
		"assistantMessageEvent": map[string]any{
			"type":         "toolcall_delta",
			"contentIndex": index,
			"delta":        delta,
		},
	}
	if usage != "" {
		ev["usage"] = json.RawMessage(usage)
	}
	raw, err := json.Marshal(ev)
	if err != nil {
		t.Fatal(err)
	}
	return raw
}

func toolcallEnd(index int) []byte {
	return []byte(`{"type":"message_update","assistantMessageEvent":{"type":"toolcall_end","contentIndex":` + strconv.Itoa(index) + `}}`)
}

type mergedToolcall struct {
	Type                  string          `json:"type"`
	Usage                 json.RawMessage `json:"usage"`
	AssistantMessageEvent struct {
		Type         string `json:"type"`
		ContentIndex int    `json:"contentIndex"`
		Delta        string `json:"delta"`
	} `json:"assistantMessageEvent"`
}

func decodeToolcall(t *testing.T, ev Event) mergedToolcall {
	t.Helper()
	var got mergedToolcall
	if ev.Kind != "event" || json.Unmarshal(ev.Raw, &got) != nil ||
		got.Type != "message_update" || got.AssistantMessageEvent.Type != "toolcall_delta" {
		t.Fatalf("not a tool-call delta: %+v", ev)
	}
	return got
}

// With no tick, each tool-call block's argument deltas come out as exactly
// one event in pi's shape, before that block's toolcall_end.
func TestCoalescerMergesToolcallDeltas(t *testing.T) {
	c, ch, _ := startCoalescer(t)
	var want [2]strings.Builder
	for block := range 2 {
		index := block + 1
		for i := range 1000 {
			delta := strconv.Itoa(i) + ","
			want[block].WriteString(delta)
			c.Push(recordEvent("s1", toolcallEvent(t, index, delta, `{"input":1,"output":`+strconv.Itoa(i)+`}`)))
		}
		c.Push(recordEvent("s1", toolcallEnd(index)))
	}
	evs := collect(t, ch, 4)
	for block := range 2 {
		index := block + 1
		got := decodeToolcall(t, evs[2*block])
		if got.AssistantMessageEvent.ContentIndex != index || got.AssistantMessageEvent.Delta != want[block].String() {
			t.Fatalf("block %d merged to index %d, delta %q", index, got.AssistantMessageEvent.ContentIndex, got.AssistantMessageEvent.Delta)
		}
		if string(got.Usage) != `{"input":1,"output":999}` {
			t.Fatalf("usage = %s, want the last delta's", got.Usage)
		}
		if end := evs[2*block+1]; end.Kind != "event" || string(end.Raw) != string(toolcallEnd(index)) {
			t.Fatalf("toolcall_end of block %d not after its merged delta: %+v", index, end)
		}
	}
	select {
	case ev := <-ch:
		t.Fatalf("unexpected extra event: %+v", ev)
	default:
	}
}

// A merged tool-call delta never says "usage":null: it keeps the last usage
// pi sent and omits the field when pi sent none.
func TestCoalescerToolcallUsageNeverNull(t *testing.T) {
	c, ch, _ := startCoalescer(t)
	c.Push(recordEvent("s1", toolcallEvent(t, 0, "a", "")))
	c.Push(recordEvent("s1", toolcallEvent(t, 0, "b", "null")))
	c.Push(recordEvent("s1", toolcallEnd(0)))
	c.Push(recordEvent("s1", toolcallEvent(t, 1, "c", `{"output":2}`)))
	c.Push(recordEvent("s1", toolcallEvent(t, 1, "d", "")))
	c.Push(recordEvent("s1", toolcallEnd(1)))
	evs := collect(t, ch, 4)
	if strings.Contains(string(evs[0].Raw), `"usage"`) {
		t.Fatalf("usage field without a usage: %s", evs[0].Raw)
	}
	if got := decodeToolcall(t, evs[0]); got.AssistantMessageEvent.Delta != "ab" {
		t.Fatalf("delta = %q", got.AssistantMessageEvent.Delta)
	}
	if got := decodeToolcall(t, evs[2]); string(got.Usage) != `{"output":2}` || got.AssistantMessageEvent.Delta != "cd" {
		t.Fatalf("usage %s, delta %q: want the last usage sent", got.Usage, got.AssistantMessageEvent.Delta)
	}
}

// The queue and its backpressure are shared: while one session fills the
// queue, another session's Push blocks too. Once emit moves again, every
// event arrives, in push order.
func TestCoalescerBackpressureIsShared(t *testing.T) {
	gate := make(chan struct{})
	entered := make(chan struct{}, 1)
	out := make(chan Event, 4096)
	c := newCoalescerTicks(func(ev Event) {
		select {
		case entered <- struct{}{}:
		default:
		}
		<-gate
		out <- ev
	}, make(chan time.Time), func() {})
	t.Cleanup(c.Close)
	t.Cleanup(func() {
		select {
		case <-gate:
		default:
			close(gate)
		}
	})

	status := func(id string, i int) Event {
		return Event{SessionID: id, Kind: "status", Status: "s" + strconv.Itoa(i)}
	}
	// The run loop takes A's first event and holds in emit.
	c.Push(status("A", 0))
	select {
	case <-entered:
	case <-time.After(10 * time.Second):
		t.Fatal("emit was never called")
	}
	// Then A fills the whole queue, so more than cap(c.in) events of A
	// are in flight.
	for i := 1; i <= cap(c.in); i++ {
		c.Push(status("A", i))
	}
	if len(c.in) != cap(c.in) {
		t.Fatalf("queue holds %d of %d", len(c.in), cap(c.in))
	}
	bDone := make(chan struct{})
	go func() {
		defer close(bDone)
		c.Push(status("B", 0))
	}()
	// The queue is full and the run loop is held in emit, so B's Push
	// cannot return. A correct Push never fails this wait; a Push that
	// dropped or bypassed the full queue returns within it.
	select {
	case <-bDone:
		t.Fatal("B's Push returned while the queue was full")
	case <-time.After(200 * time.Millisecond):
	}
	close(gate)
	select {
	case <-bDone:
	case <-time.After(10 * time.Second):
		t.Fatal("B's Push still blocked after emit moved again")
	}
	evs := collect(t, out, cap(c.in)+2)
	for i, ev := range evs[:cap(c.in)+1] {
		if want := status("A", i); ev.SessionID != want.SessionID || ev.Status != want.Status {
			t.Fatalf("event %d = %+v, want A's event %d", i, ev, i)
		}
	}
	if last := evs[len(evs)-1]; last.SessionID != "B" || last.Status != "s0" {
		t.Fatalf("last event = %+v, want B's", last)
	}
}
