// brandy is a desktop coding agent built on mygo with pi as the engine.
package main

import (
	"log"
	"net/url"
	"os"
	"path/filepath"
	"runtime"
	"strings"

	"github.com/egoist/mygo"
	// mygo's own strings (role menu items, dialog buttons) in Simplified Chinese.
	_ "github.com/egoist/mygo/locales/zh-Hans"
	"github.com/egoist/mygo/plugins/updater"

	"brandy-agent/internal/agent"
	"brandy-agent/internal/app"
	"brandy-agent/internal/approvals"
	"brandy-agent/internal/auth"
	"brandy-agent/internal/companions"
	"brandy-agent/internal/files"
	"brandy-agent/internal/gitx"
	"brandy-agent/internal/guard"
	"brandy-agent/internal/mcp"
	"brandy-agent/internal/piconf"
	"brandy-agent/internal/profile"
	"brandy-agent/internal/sessions"
	"brandy-agent/internal/settings"
	"brandy-agent/internal/trust"
)

const (
	appName     = "brandy"
	appDataName = "brandy-agent"
)

func main() {
	mygo.App.SetName(appName)
	// One instance owns the private profile and its pi processes: a second
	// launch hands over to it (OnSecondInstance below) and exits before it
	// touches the profile. The lock is keyed by the app identifier, so the
	// mygo dev build ("<identifier>.dev") still runs beside an installed app.
	if !mygo.App.RequestSingleInstanceLock() {
		return
	}
	home, err := os.UserHomeDir()
	if err != nil {
		log.Fatalf("brandy-agent: home directory: %v", err)
	}
	paths, err := profile.Initialize(home)
	if err != nil {
		log.Fatalf("brandy-agent: initialize private profile: %v", err)
	}
	if err := paths.Apply(); err != nil {
		log.Fatalf("brandy-agent: activate private profile: %v", err)
	}

	configDir, err := os.UserConfigDir()
	if err != nil {
		log.Fatalf("brandy-agent: platform config directory: %v", err)
	}
	appData := filepath.Join(configDir, appDataName)
	if err := os.MkdirAll(appData, 0700); err != nil {
		log.Fatalf("brandy-agent: platform app data directory: %v", err)
	}
	mygo.App.SetPath(mygo.PathUserData, appData)

	if runtime.GOOS == "windows" {
		// An inherited WebView2 path could share drafts with another install.
		if err := os.Setenv("WEBVIEW2_USER_DATA_FOLDER", filepath.Join(paths.Root, "WebView2")); err != nil {
			log.Fatalf("brandy-agent: WebView2 profile: %v", err)
		}
	}
	mygo.Use(updater.Plugin)

	dataDir := paths.Root
	store, err := settings.Open(dataDir)
	if err != nil {
		// An unreadable settings file must not prevent the app from opening.
		log.Printf("brandy-agent: %v (using defaults)", err)
	}
	if rec := store.Recovery(); rec != nil {
		log.Printf("brandy-agent: damaged settings kept as %s (%s); using defaults", rec.Backup, rec.Reason)
	}

	app.ApplyTheme(store.Snapshot().Theme)
	// The page is written in English and Simplified Chinese. Without this,
	// mygo assumes English only and App.Locale (the updater window, the
	// page's mygo-runtime locale) stays English whatever SetLocale chose.
	// CFBundleLocalizations in mygo.config.ts lists the same languages.
	mygo.App.SetLanguages("en", "zh-Hans")
	app.ApplyLanguage(store.Snapshot().Language)
	// One resolver decides which pi every launcher runs: sessions, sign-in,
	// and the model list. None of them fall back to another installation.
	pi := app.NewPiResolver(store)
	mgr := agent.NewManager(store, pi.Resolve, func(ev agent.Event) { AgentEvent.Broadcast(ev) })
	agent.SetDataDir(mgr, dataDir)
	guardGate := app.GuardGate(store.Snapshot(), guard.Detected(sessions.AgentDir()))
	if mygo.IsDev() {
		if override := os.Getenv("BRANDY_AGENT_GUARD_OVERRIDE"); override != "" {
			guardGate = override
		}
	}
	agent.SetGuardGate(mgr, guardGate)
	// Companion files live in the private profile's pi agent directory. The
	// one-time migration from settings.json finishes before anything is
	// bound, so no session can start while it runs.
	comps := companions.New(store, paths.Agent)
	comps.Trash = mygo.Shell.TrashItem
	if err := comps.Migrate(); err != nil {
		log.Printf("brandy-agent: %v", err)
	}
	agent.SetCompanions(mgr, comps)
	// Saved "Always allow" grants: Go writes them, the bridge reads them (ADR-043).
	grants := approvals.New(dataDir)
	agent.SetApprovalGrants(mgr, grants)
	svc := app.New(store, dataDir, mgr, pi)
	app.SetCompanions(svc, comps)
	app.SetApprovalGrants(svc, grants)
	if mygo.IsDev() {
		if open := os.Getenv("BRANDY_AGENT_OPEN"); open != "" {
			if _, err := svc.OpenProject(open); err != nil {
				log.Printf("brandy-agent: open project: %v", err)
			}
		}
	}
	mygo.BindAs("Desktop", svc)
	mygo.BindAs("Agent", mgr)
	mygo.BindAs("Sessions", app.NewSessions(mgr))
	// Repository configuration can run commands, so git runs only in
	// projects the user trusted (ADR-021).
	gitAllowed := func(ws string) bool { return trust.GitAllowed(ws, sessions.AgentDir(), store) }
	mygo.BindAs("Files", files.New(gitAllowed))
	// A review reads the session's own project with the same gate.
	agent.SetReviewGate(mgr, gitx.Gate{Allowed: gitAllowed})
	mygo.BindAs("Git", gitx.New(gitx.Gate{
		Allowed: gitAllowed,
		Inherit: func(from, to string) error { return trust.InheritWorktree(store, from, to, sessions.AgentDir()) },
	}))
	mygo.BindAs("MCP", mcp.New(store))
	mygo.BindAs("PiConfig", piconf.New(store, pi.Executable))
	authMgr := auth.New(pi.Executable, func(o auth.Output) { AuthOutput.Broadcast(o) }, func(e auth.Exit) { AuthExit.Broadcast(e) })
	mygo.BindAs("Auth", authMgr)

	guard := &quitGuard{running: func() int { return agent.RunningCount(mgr) }}
	// The launch menu is built in WhenReady from the locale shown then. The
	// listener fires only when that locale changes later (Settings →
	// Language), and rebuilds the menu so brandy's labels follow.
	mygo.App.OnLocaleChanged(func(locale string) {
		mygo.App.SetMenu(buildMenu(locale))
	})
	// A second instance can hand over before the app is ready; its handler
	// then runs in WhenReady ahead of the launch's, so both reveal the one
	// window instead of opening their own.
	mygo.App.WhenReady(func() {
		mygo.App.SetMenu(buildMenu(mygo.App.Locale()))
		revealWindow(guard, mgr)
	})
	mygo.App.OnSecondInstance(func([]string, string) {
		revealWindow(guard, mgr)
	})
	mygo.App.OnWindowAllClosed(func() {
		mygo.App.Quit()
	})
	mygo.App.OnActivate(func(hasVisibleWindows bool) {
		if !hasVisibleWindows {
			// A minimized window is not visible: restore it, not a second one.
			revealWindow(guard, mgr)
		}
	})
	mygo.App.OnBeforeQuit(func(e *mygo.QuitEvent) {
		if e.SessionEnding {
			// The OS ends the session: the windows close next without a prompt.
			guard.quitting.Store(true)
			return
		}
		guard.request(true, nil, e.PreventDefault)
	})
	mygo.App.OnQuitCanceled(func() {
		guard.quitting.Store(false)
	})
	mygo.App.OnWillQuit(func(*mygo.QuitEvent) {
		auth.Shutdown(authMgr)
		agent.Shutdown(mgr)
	})
	if err := mygo.App.Run(); err != nil {
		log.Fatal(err)
	}
}

// AgentEvent carries pi session events, coalesced deltas, and status changes.
var AgentEvent = mygo.NewEvent[agent.Event]("agentEvent")

// AuthOutput and AuthExit carry the in-app login terminal.
var (
	AuthOutput = mygo.NewEvent[auth.Output]("authOutput")
	AuthExit   = mygo.NewEvent[auth.Exit]("authExit")
)

// revealWindow restores and shows brandy's window, or opens it when none is
// open. A window still loading shows itself when ready.
func revealWindow(guard *quitGuard, mgr *agent.Manager) {
	id, action := guard.reveal()
	switch action {
	case revealOpen:
		openWindow(guard, mgr)
	case revealShow:
		win := mygo.WindowByID(id)
		if win == nil {
			// Closed meanwhile; OnClosed untracks it.
			openWindow(guard, mgr)
			return
		}
		if win.IsMinimized() {
			win.Restore()
		}
		win.Show()
	}
}

func openWindow(guard *quitGuard, mgr *agent.Manager) {
	pageURL := "/"
	if mygo.IsDev() {
		if session := os.Getenv("BRANDY_AGENT_OPEN_SESSION"); session != "" {
			pageURL = "/?session=" + url.QueryEscape(session)
		}
		if prompt := os.Getenv("BRANDY_AGENT_DEV_PROMPT"); prompt != "" {
			sep := "?"
			if strings.Contains(pageURL, "?") {
				sep = "&"
			}
			pageURL += sep + "prompt=" + url.QueryEscape(prompt)
		}
	}
	win := mygo.NewWindow(mygo.WindowOptions{
		Title:                appName,
		URL:                  pageURL,
		Width:                1320,
		Height:               860,
		MinWidth:             960,
		MinHeight:            620,
		TitleBarStyle:        mygo.TitleBarHiddenInset,
		TrafficLightPosition: &mygo.Point{X: 16, Y: 19},
		BackgroundColor:      "light-dark(#f7f6f3, #141413)",
		StateKey:             "main",
		Hidden:               true,
		Page:                 mygo.PageOptions{DevTools: mygo.DevToolsAuto},
	})
	win.OnReadyToShow(func() {
		guard.shown(win.ID())
		win.Show()
	})
	// A reload (View → Reload, the error screen's Reload window) starts a
	// page that knows none of the old page's sessions. Their pi processes
	// would run on unseen, so every page load after the first stops them.
	loads := &pageLoads{closeAll: func() { agent.CloseAll(mgr) }}
	win.Page().OnDidNavigate(func(string) { loads.committed() })
	guard.track(win.ID())
	win.OnClosed(func() { guard.untrack(win.ID()) })
	// Ask before the window is destroyed, so Cancel keeps it and its state.
	win.OnClose(func(e *mygo.CloseEvent) {
		guard.request(guard.isLast(win.ID()), win, e.PreventDefault)
	})
}

func plural(n int) string {
	if n == 1 {
		return ""
	}
	return "s are"
}
