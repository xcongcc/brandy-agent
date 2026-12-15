package main

import "testing"

func TestDecideQuit(t *testing.T) {
	tests := []struct {
		name       string
		quitting   bool
		asking     bool
		lastWindow bool
		running    int
		want       quitAction
	}{
		{name: "last window with runs asks", lastWindow: true, running: 2, want: quitAsk},
		{name: "last window without runs closes", lastWindow: true, running: 0, want: quitProceed},
		{name: "other windows stay open", lastWindow: false, running: 1, want: quitProceed},
		{name: "confirmed quit closes", quitting: true, lastWindow: true, running: 1, want: quitProceed},
		{name: "open prompt holds a second request", asking: true, lastWindow: true, running: 1, want: quitHold},
		{name: "open prompt holds after runs end", asking: true, lastWindow: true, running: 0, want: quitHold},
		{name: "confirmed quit wins over open prompt", quitting: true, asking: true, lastWindow: true, running: 1, want: quitProceed},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if got := decideQuit(tt.quitting, tt.asking, tt.lastWindow, tt.running); got != tt.want {
				t.Fatalf("decideQuit(%v, %v, %v, %d) = %d, want %d", tt.quitting, tt.asking, tt.lastWindow, tt.running, got, tt.want)
			}
		})
	}
}

func TestQuitGuardCountsOnlyAppWindows(t *testing.T) {
	var g quitGuard
	const mainWindow = 1
	g.track(mainWindow)
	// Another top-level window, such as the updater's, is open but not
	// tracked: the main window is still the last app window.
	if !g.isLast(mainWindow) {
		t.Fatal("isLast(main) = false with only untracked windows besides it")
	}
	if got := decideQuit(false, false, g.isLast(mainWindow), 1); got != quitAsk {
		t.Fatalf("closing the last app window during a run = %d, want quitAsk", got)
	}

	const second = 2
	g.track(second)
	if g.isLast(mainWindow) {
		t.Fatal("isLast(main) = true while a second app window is open")
	}
	g.untrack(second)
	if !g.isLast(mainWindow) {
		t.Fatal("isLast(main) = false after the second app window closed")
	}
}

func TestQuitGuardReveal(t *testing.T) {
	var g quitGuard
	if id, action := g.reveal(); id != 0 || action != revealOpen {
		t.Fatalf("reveal() with no window = %d, %d; want open", id, action)
	}
	// A second instance that handed over during startup runs its handler
	// first and opens the window; the launch's own reveal then waits for it.
	g.track(1)
	if id, action := g.reveal(); id != 1 || action != revealWait {
		t.Fatalf("reveal() while the window loads = %d, %d; want wait on 1", id, action)
	}
	g.shown(1)
	if id, action := g.reveal(); id != 1 || action != revealShow {
		t.Fatalf("reveal() after the window showed = %d, %d; want show 1", id, action)
	}
	g.track(3)
	if id, action := g.reveal(); id != 1 || action != revealShow {
		t.Fatalf("reveal() with two windows = %d, %d; want show the oldest, 1", id, action)
	}
	g.untrack(1)
	if id, action := g.reveal(); id != 3 || action != revealWait {
		t.Fatalf("reveal() after closing 1 = %d, %d; want wait on 3", id, action)
	}
	g.shown(7) // not tracked: ignored
	g.untrack(3)
	if id, action := g.reveal(); id != 0 || action != revealOpen {
		t.Fatalf("reveal() after closing every window = %d, %d; want open", id, action)
	}
}
