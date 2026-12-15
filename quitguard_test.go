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

func TestQuitGuardFirstWindow(t *testing.T) {
	var g quitGuard
	if id := g.first(); id != 0 {
		t.Fatalf("first() with no window = %d, want 0", id)
	}
	g.track(3)
	g.track(2)
	if id := g.first(); id != 2 {
		t.Fatalf("first() = %d, want 2", id)
	}
	g.untrack(2)
	g.untrack(3)
	if id := g.first(); id != 0 {
		t.Fatalf("first() after closing every window = %d, want 0", id)
	}
}
