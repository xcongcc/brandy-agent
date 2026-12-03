package agent

import (
	"encoding/json"
	"sort"
	"strconv"
	"sync"
	"time"
)

const coalesceInterval = 16 * time.Millisecond

type pendingDelta struct {
	sessionID string
	kind      string
	index     int
	text      string
	// usage is the latest usage a tool-call delta carried; empty when none did.
	usage json.RawMessage
	order uint64
}

// toolcallUpdate is pi's message_update record for a tool-call argument
// delta. A merged delta keeps this shape so the page reads it like pi's own.
type toolcallUpdate struct {
	Type                  string          `json:"type"`
	Usage                 json.RawMessage `json:"usage,omitempty"`
	AssistantMessageEvent toolcallDelta   `json:"assistantMessageEvent"`
}

type toolcallDelta struct {
	Type         string `json:"type"`
	ContentIndex int    `json:"contentIndex"`
	Delta        string `json:"delta"`
}

// coalescer is the single ordered delivery path for a manager's UI events. It
// merges pi's token-level text, thinking, and tool-call argument deltas per
// content block between flush points: the 16 ms tick, or any other event from
// any session. Everything else, including status and extension UI events,
// passes through in order, with pending deltas flushed before it, so a burst
// of other events also raises the delta rate.
type coalescer struct {
	emit      func(Event)
	in        chan Event
	ticks     <-chan time.Time
	stopTicks func()
	stop      chan struct{}
	done      chan struct{}
	once      sync.Once
}

// newCoalescer flushes pending deltas every coalesceInterval.
func newCoalescer(emit func(Event)) *coalescer {
	ticker := time.NewTicker(coalesceInterval)
	return newCoalescerTicks(emit, ticker.C, ticker.Stop)
}

// newCoalescerTicks flushes pending deltas on each value from ticks and
// calls stopTicks when it stops. Tests drive the window with their own
// channel.
func newCoalescerTicks(emit func(Event), ticks <-chan time.Time, stopTicks func()) *coalescer {
	c := &coalescer{
		emit:      emit,
		in:        make(chan Event, 2048),
		ticks:     ticks,
		stopTicks: stopTicks,
		stop:      make(chan struct{}),
		done:      make(chan struct{}),
	}
	go c.run()
	return c
}

// Push queues one event. It blocks while the queue is full, which holds up
// every session's reader, not only the sender's. Events pushed after Close
// are dropped.
func (c *coalescer) Push(ev Event) {
	select {
	case c.in <- ev:
	case <-c.stop:
	}
}

// Close flushes the pending deltas and stops. Events still queued in the
// channel are dropped.
func (c *coalescer) Close() {
	c.once.Do(func() {
		close(c.stop)
		<-c.done
	})
}

func (c *coalescer) run() {
	defer close(c.done)
	defer c.stopTicks()

	pending := map[string]*pendingDelta{}
	var order uint64
	flushAll := func() {
		if len(pending) == 0 {
			return
		}
		items := make([]*pendingDelta, 0, len(pending))
		for _, item := range pending {
			items = append(items, item)
		}
		sort.Slice(items, func(i, j int) bool { return items[i].order < items[j].order })
		for _, item := range items {
			if item.kind == "toolcall" {
				c.emitToolcall(item)
				continue
			}
			c.emit(Event{
				SessionID: item.sessionID,
				Kind:      item.kind,
				Index:     item.index,
				Delta:     item.text,
			})
		}
		clear(pending)
	}

	for {
		select {
		case in := <-c.in:
			if in.Kind != "event" {
				flushAll()
				c.emit(in)
				continue
			}
			var env struct {
				Type                  string          `json:"type"`
				Usage                 json.RawMessage `json:"usage"`
				AssistantMessageEvent struct {
					Type         string `json:"type"`
					ContentIndex int    `json:"contentIndex"`
					Delta        string `json:"delta"`
				} `json:"assistantMessageEvent"`
			}
			if err := json.Unmarshal(in.Raw, &env); err != nil {
				c.emit(in)
				continue
			}
			if env.Type != "message_update" {
				flushAll()
				c.emit(in)
				continue
			}
			ev := env.AssistantMessageEvent
			switch ev.Type {
			case "text_delta", "thinking_delta", "toolcall_delta":
				kind := "text"
				switch ev.Type {
				case "thinking_delta":
					kind = "thinking"
				case "toolcall_delta":
					kind = "toolcall"
				}
				key := in.SessionID + "\x00" + kind + "\x00" + strconv.Itoa(ev.ContentIndex)
				item, ok := pending[key]
				if !ok {
					order++
					item = &pendingDelta{sessionID: in.SessionID, kind: kind, index: ev.ContentIndex, order: order}
					pending[key] = item
				}
				item.text += ev.Delta
				if len(env.Usage) > 0 && string(env.Usage) != "null" {
					item.usage = env.Usage
				}
			case "text_end", "thinking_end":
				flushAll()
				c.emit(in)
			case "toolcall_start", "toolcall_end":
				flushAll()
				c.emit(in)
			default:
				flushAll()
				c.emit(in)
			}
		case <-c.ticks:
			flushAll()
		case <-c.stop:
			flushAll()
			return
		}
	}
}

// emitToolcall sends a merged tool-call argument delta in pi's own
// message_update shape, with the latest usage, or none when no delta had one.
func (c *coalescer) emitToolcall(item *pendingDelta) {
	raw, err := json.Marshal(toolcallUpdate{
		Type:  "message_update",
		Usage: item.usage,
		AssistantMessageEvent: toolcallDelta{
			Type:         "toolcall_delta",
			ContentIndex: item.index,
			Delta:        item.text,
		},
	})
	if err != nil {
		// item.usage came from a decoded record, so it is valid JSON.
		panic(err)
	}
	c.emit(Event{SessionID: item.sessionID, Kind: "event", Raw: RawJSON(raw)})
}
