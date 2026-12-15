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
	// A window maps to true once it has shown itself (OnReadyToShow).
	windows map[int]bool
}

// track records an open brandy window.
func (g *quitGuard) track(id int) {
	g.mu.Lock()
	defer g.mu.Unlock()
	if g.windows == nil {
		g.windows = map[int]bool{}
	}
	g.windows[id] = false
}

// untrack forgets a closed brandy window.
func (g *quitGuard) untrack(id int) {
	g.mu.Lock()
	defer g.mu.Unlock()
	delete(g.windows, id)
}

// shown records that a tracked window has shown itself.
func (g *quitGuard) shown(id int) {
	g.mu.Lock()
	defer g.mu.Unlock()
	if _, ok := g.windows[id]; ok {
		g.windows[id] = true
	}
}

// first returns the id of the oldest open brandy window and whether it has
// shown itself, or 0 when none is open.
func (g *quitGuard) first() (id int, shown bool) {
	g.mu.Lock()
	defer g.mu.Unlock()
	for other, s := range g.windows {
		if id == 0 || other < id {
			id, shown = other, s
		}
	}
	return id, shown
}

// revealAction is what bringing brandy's window forward does.
type revealAction int

const (
	// revealOpen opens the window: none is open.
	revealOpen revealAction = iota
	// revealWait does nothing: the window is loading and shows itself when ready.
	revealWait
	// revealShow restores and shows the open window.
	revealShow
)

// reveal decides how to bring brandy's window forward. brandy keeps one
// window, since a reload in any window stops every session (ADR-039): the
// launch, a second instance, and a Dock click all go through here.
func (g *quitGuard) reveal() (int, revealAction) {
	id, shown := g.first()
	switch {
	case id == 0:
		return 0, revealOpen
	case !shown:
		return id, revealWait
	default:
		return id, revealShow
	}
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
