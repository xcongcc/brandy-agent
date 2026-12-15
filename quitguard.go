package main

import (
	"fmt"
	"sync"
	"sync/atomic"

	"github.com/egoist/mygo"
)

// quitAction is what a window close or an app quit request does.
type quitAction int

const (
	// quitProceed lets the window close or the app quit.
	quitProceed quitAction = iota
	// quitAsk stops the request and asks whether to stop the running sessions.
	quitAsk
	// quitHold stops the request without a second prompt while one is open.
	quitHold
)

// decideQuit returns the action for a close or quit request. quitting is
// set once the user confirmed or the OS ends the session; asking is set
// while the prompt is open; lastWindow is false when another window stays
// open; running is the number of sessions still working.
func decideQuit(quitting, asking, lastWindow bool, running int) quitAction {
	switch {
	case quitting, !lastWindow:
		return quitProceed
	case asking:
		return quitHold
	case running == 0:
		return quitProceed
	default:
		return quitAsk
	}
}

// quitGuard asks once before closing the last window or quitting while
// sessions are running. Closing the last window and the Quit menu share it,
// so a quit started from either path shows a single prompt.
type quitGuard struct {
	quitting atomic.Bool
	asking   atomic.Bool
	running  func() int

	mu sync.Mutex
	// windows holds the ids of brandy's own windows. mygo.Windows() also
	// lists other top-level windows, such as the updater's, which do not
	// keep the app usable once the last brandy window is gone.
	windows map[int]struct{}
}

// track records an open brandy window.
func (g *quitGuard) track(id int) {
	g.mu.Lock()
	defer g.mu.Unlock()
	if g.windows == nil {
		g.windows = map[int]struct{}{}
	}
	g.windows[id] = struct{}{}
}

// untrack forgets a closed brandy window.
func (g *quitGuard) untrack(id int) {
	g.mu.Lock()
	defer g.mu.Unlock()
	delete(g.windows, id)
}

// first returns the id of an open brandy window, or 0 when none is open.
func (g *quitGuard) first() int {
	g.mu.Lock()
	defer g.mu.Unlock()
	first := 0
	for id := range g.windows {
		if first == 0 || id < first {
			first = id
		}
	}
	return first
}

// isLast reports whether no other brandy window stays open besides id.
func (g *quitGuard) isLast(id int) bool {
	g.mu.Lock()
	defer g.mu.Unlock()
	for other := range g.windows {
		if other != id {
			return false
		}
	}
	return true
}

// request handles a close or quit request. It calls prevent when the
// request must stop, and shows the prompt over parent (nil for none).
// Confirming sets quitting and quits the app; Cancel leaves everything open.
func (g *quitGuard) request(lastWindow bool, parent *mygo.Window, prevent func()) {
	n := g.running()
	switch decideQuit(g.quitting.Load(), g.asking.Load(), lastWindow, n) {
	case quitProceed:
		return
	case quitHold:
		prevent()
		return
	}
	prevent()
	if !g.asking.CompareAndSwap(false, true) {
		return
	}
	// The dialog waits for the main thread, so it cannot run inside the
	// close or quit listener.
	go func() {
		defer g.asking.Store(false)
		result, err := mygo.Dialog.Message(mygo.MessageOptions{
			Parent:             parent,
			Type:               mygo.MessageWarning,
			Title:              "Sessions are running",
			Message:            fmt.Sprintf("%d session%s still working. Quit and stop the runs?", n, plural(n)),
			Detail:             appName + " will stop the pi processes. Session files stay on disk and can be resumed.",
			Buttons:            []string{"Cancel", "Quit and Stop"},
			DefaultButton:      0,
			CancelButton:       0,
			DestructiveButtons: []int{1},
		})
		if err != nil || result.Button != 1 {
			return
		}
		g.quitting.Store(true)
		mygo.App.Quit()
	}()
}
