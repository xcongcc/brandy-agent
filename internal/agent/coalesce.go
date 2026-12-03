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
	order     uint64
}

// coalescer is the single ordered delivery path for a manager's UI events. It
// turns pi's token-level message updates into at most one text and one
// thinking event per 16 ms window. Everything else, including status and
// extension UI events, passes through in order, with pending text flushed
// before it.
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

// Push queues one event. Events pushed after Close are dropped.
func (c *coalescer) Push(ev Event) {
	select {
	case c.in <- ev:
	case <-c.stop:
	}
}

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
				Type                  string `json:"type"`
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
			case "text_delta", "thinking_delta":
				kind := "text"
				if ev.Type == "thinking_delta" {
					kind = "thinking"
				}
				key := in.SessionID + "\x00" + kind + "\x00" + strconv.Itoa(ev.ContentIndex)
				item, ok := pending[key]
				if !ok {
					order++
					item = &pendingDelta{sessionID: in.SessionID, kind: kind, index: ev.ContentIndex, order: order}
					pending[key] = item
				}
				item.text += ev.Delta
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
