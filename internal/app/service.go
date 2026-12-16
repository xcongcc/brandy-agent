// Package app exposes brandy's desktop services to the frontend. It owns
// workspace selection, app preferences, and pi discovery; agent sessions live
// in internal/agent once Phase 1 lands.
package app

import (
	"brandy-agent/internal/companions"
	"context"
	"errors"
	"fmt"
	"net/url"
	"path/filepath"
	"sort"
	"strings"
	"time"

	"github.com/egoist/mygo"
	"github.com/egoist/mygo/plugins/updater"

	"brandy-agent/internal/agent"
	"brandy-agent/internal/approvals"
	"brandy-agent/internal/auth"
	"brandy-agent/internal/guard"
	"brandy-agent/internal/sessions"
	"brandy-agent/internal/settings"
	"brandy-agent/internal/workspace"
)

// Workspace is a project the user can chat in.
type Workspace struct {
	Path       string    `json:"path"`
	LastOpened time.Time `json:"lastOpened"`
}

// PiStatus is the pi executable status sent to the page.
type PiStatus struct {
	Found      bool   `json:"found"`
	Path       string `json:"path,omitempty"`
	Version    string `json:"version,omitempty"`
	Compatible bool   `json:"compatible"`
	Error      string `json:"error,omitempty"`
	Source     string `json:"source,omitempty"`
	Checking   bool   `json:"checking"`
}

// Bootstrap is the initial state of the app.
type Bootstrap struct {
	AppName    string            `json:"appName"`
	AppVersion string            `json:"appVersion"`
	Platform   string            `json:"platform"`
	Arch       string            `json:"arch"`
	DataDir    string            `json:"dataDir"`
	Settings   settings.Settings `json:"settings"`
	// Language is the interface language shown, "en" or "zh": the settings'
	// preference resolved at launch or at the last language save.
	Language string `json:"language"`
	// SystemLanguage is what the System preference resolves to now, for
	// the Settings label.
	SystemLanguage string      `json:"systemLanguage"`
	Recents        []Workspace `json:"recents"`
	Pi             PiStatus    `json:"pi"`
	Guard          GuardStatus `json:"guard"`
	// LoginSupported is false where the in-app login terminal cannot run.
	LoginSupported bool `json:"loginSupported"`
	// SettingsPath is the app settings file the two fields below refer to.
	SettingsPath string `json:"settingsPath"`
	// SettingsRecovery names the backup of a damaged settings file, if any.
	SettingsRecovery *settings.Recovery `json:"settingsRecovery,omitempty"`
	// SettingsLoadError is set while the settings file cannot be read and
	// brandy refuses to overwrite it.
	SettingsLoadError string `json:"settingsLoadError,omitempty"`
}

// GuardStatus describes the approval extension state. Active is the gate new
// sessions start with; the default permission mode is in the settings.
type GuardStatus struct {
	Detected []string `json:"detected"`
	Active   bool     `json:"active"`
	Force    bool     `json:"force"`
	Disabled bool     `json:"disabled"`
}

// Diagnostics is the local support report. It contains paths and versions,
// never prompts, credentials, or environment values.
type Diagnostics struct {
	AppVersion  string   `json:"appVersion"`
	Platform    string   `json:"platform"`
	Arch        string   `json:"arch"`
	DataDir     string   `json:"dataDir"`
	Settings    string   `json:"settings"`
	Pi          PiStatus `json:"pi"`
	SettingsErr string   `json:"settingsError,omitempty"`
	// SettingsBackup is where a damaged settings file was kept.
	SettingsBackup string   `json:"settingsBackup,omitempty"`
	Notes          []string `json:"notes"`
}

// RuntimeDiagnostics returns the bounded fixed classifications without report metadata.
func (s *Service) RuntimeDiagnostics() []agent.RuntimeDiagnostic {
	if s.agent == nil {
		return []agent.RuntimeDiagnostic{}
	}
	return agent.RuntimeDiagnostics(s.agent)
}

// Service is bound to the page. Methods on it are safe from any goroutine;
// shared mutable state is guarded.
type Service struct {
	store *settings.Store
	dir   string
	agent *agent.Manager
	pi    *PiResolver
	// companions is set by SetCompanions.
	companions *companions.Store
	// grants is set by SetApprovalGrants.
	grants *approvals.Store
}

// New creates the app service. dir is the user data directory. mgr may be nil
// in tests that only exercise preferences. pi must be the resolver that mgr
// launches sessions with.
func New(store *settings.Store, dir string, mgr *agent.Manager, pi *PiResolver) *Service {
	return &Service{store: store, dir: dir, agent: mgr, pi: pi}
}

// Bootstrap returns the app's initial state and starts pi discovery in the
// background. It never blocks the first paint on a process or the network.
func (s *Service) Bootstrap() Bootstrap {
	cfg := s.store.Snapshot()
	cfg.LastWorkspace = workspace.Canonical(cfg.LastWorkspace)
	// The page reads companions from ListCompanions, not the kept list.
	cfg.Companions = nil
	s.pi.startDiscovery()
	boot := Bootstrap{
		AppName:        mygo.App.Name(),
		AppVersion:     mygo.App.Version(),
		Platform:       osPlatform(),
		Arch:           osArch(),
		DataDir:        s.dir,
		Settings:       cfg,
		Language:       CurrentLanguage(),
		SystemLanguage: SystemLanguage(preferredLanguages()),
		Recents:        recents(cfg),
		Pi:             s.pi.Status(),
		Guard:          s.guardStatus(cfg),
		LoginSupported: auth.Supported(),
		SettingsPath:   s.store.Path(),
	}
	boot.SettingsRecovery = s.store.Recovery()
	if err := s.store.LoadError(); err != nil {
		boot.SettingsLoadError = err.Error()
	}
	return boot
}

func (s *Service) guardStatus(cfg settings.Settings) GuardStatus {
	detected := guard.Detected(sessions.AgentDir())
	return GuardStatus{
		Detected: detected,
		Active:   GuardGate(cfg, detected) == "on",
		Force:    cfg.Permissions.Force,
		Disabled: cfg.Permissions.Disabled,
	}
}

// GuardGate resolves app settings and detected guard packages to the bridge
// gate, "on" or "off". The permission mode does not affect it: Full access is
// a mode of a session, not a gate.
func GuardGate(cfg settings.Settings, detected []string) string {
	if cfg.Permissions.Disabled {
		return "off"
	}
	if len(detected) > 0 && !cfg.Permissions.Force {
		return "off"
	}
	return "on"
}

func (s *Service) refreshGuardGate() {
	if s.agent == nil {
		return
	}
	cfg := s.store.Snapshot()
	agent.SetGuardGate(s.agent, GuardGate(cfg, guard.Detected(sessions.AgentDir())))
}

// Checks the executable again, synchronously, with the configured path.
// A newer check or path change supersedes this one.
func (s *Service) CheckPi() PiStatus {
	return s.pi.Check()
}

// CheckUpdates opens the update window and checks for a new release, as the
// menu item and the Settings button do.
func (s *Service) CheckUpdates() {
	updater.CheckForUpdates()
}

// SetPiPath stores an explicit executable and rechecks it.
func (s *Service) SetPiPath(path string) (PiStatus, error) {
	path = strings.TrimSpace(path)
	if path != "" {
		abs, err := filepath.Abs(path)
		if err != nil {
			return PiStatus{}, err
		}
		path = abs
	}
	if err := s.store.Update(func(c *settings.Settings) error {
		c.PiPath = path
		return nil
	}); err != nil {
		return PiStatus{}, err
	}
	return s.CheckPi(), nil
}

// ChooseProject shows a directory picker and adds the result to recents.
// It returns a zero Workspace when the user cancels.
func (s *Service) ChooseProject(ctx context.Context) (Workspace, error) {
	paths, err := mygo.Dialog.Open(mygo.OpenDialogOptions{
		Parent:            mygo.CallerWindow(ctx),
		Title:             "Open a project",
		ButtonLabel:       "Open",
		Directory:         true,
		CreateDirectories: true,
	})
	if err != nil || len(paths) == 0 {
		return Workspace{}, err
	}
	return s.OpenProject(paths[0])
}

// OpenProject validates and records a workspace.
func (s *Service) OpenProject(path string) (Workspace, error) {
	abs, err := workspace.Normalize(path)
	if err != nil {
		return Workspace{}, err
	}
	ws := Workspace{Path: abs, LastOpened: time.Now()}
	err = s.store.Update(func(c *settings.Settings) error {
		next := c.Recents[:0]
		for _, r := range c.Recents {
			if workspace.Canonical(r.Path) != abs {
				next = append(next, r)
			}
		}
		next = append(next, settings.Recent{Path: abs, LastOpened: ws.LastOpened})
		sort.SliceStable(next, func(i, j int) bool { return next[i].LastOpened.After(next[j].LastOpened) })
		if len(next) > 20 {
			next = next[:20]
		}
		c.Recents = next
		c.LastWorkspace = abs
		return nil
	})
	if err != nil {
		return Workspace{}, err
	}
	return ws, nil
}

// RemoveRecent forgets a workspace without deleting any files.
func (s *Service) RemoveRecent(path string) error {
	abs, err := workspace.Normalize(path)
	if err != nil {
		return err
	}
	return s.store.Update(func(c *settings.Settings) error {
		next := c.Recents[:0]
		for _, r := range c.Recents {
			if workspace.Canonical(r.Path) != abs {
				next = append(next, r)
			}
		}
		c.Recents = next
		if workspace.Canonical(c.LastWorkspace) == abs {
			c.LastWorkspace = ""
		}
		return nil
	})
}

// SetTheme persists the appearance choice.
func (s *Service) SetTheme(theme string) error {
	t := settings.Theme(theme)
	if t != settings.ThemeSystem && t != settings.ThemeLight && t != settings.ThemeDark {
		return fmt.Errorf("unknown theme %q", theme)
	}
	if err := s.store.Update(func(c *settings.Settings) error {
		c.Theme = t
		return nil
	}); err != nil {
		return err
	}
	ApplyTheme(t)
	return nil
}

// ApplyTheme forces the app appearance. Pages follow it through
// prefers-color-scheme, so CSS needs no separate theme class.
func ApplyTheme(t settings.Theme) {
	switch t {
	case settings.ThemeLight:
		mygo.Theme.SetSource(mygo.ThemeLight)
	case settings.ThemeDark:
		mygo.Theme.SetSource(mygo.ThemeDark)
	default:
		mygo.Theme.SetSource(mygo.ThemeSystem)
	}
}

// SetPreferences persists small UI preferences in one call.
type Preferences struct {
	ShowWidgets   *bool   `json:"showWidgets,omitempty"`
	Notifications *bool   `json:"notifications,omitempty"`
	AutoTitle     *bool   `json:"autoTitle,omitempty"`
	CompactAt     *int    `json:"compactAt,omitempty"`
	Palette       *string `json:"palette,omitempty"`
	CodeFontSize  *int    `json:"codeFontSize,omitempty"`
	UIFontSize    *int    `json:"uiFontSize,omitempty"`
	SendOnEnter   *bool   `json:"sendOnEnter,omitempty"`
	SidebarWidth  *int    `json:"sidebarWidth,omitempty"`
	RightWidth    *int    `json:"rightWidth,omitempty"`
	Language      *string `json:"language,omitempty"`
	Policy        *string `json:"policy,omitempty"`
	GuardDisabled *bool   `json:"guardDisabled,omitempty"`
	GuardForce    *bool   `json:"guardForce,omitempty"`
	PiConfigHash  *string `json:"piConfigHash,omitempty"`
	// Speech replaces the whole speech record.
	Speech *settings.Speech `json:"speech,omitempty"`
}

// SetPreferences applies non-nil preference fields.
func (s *Service) SetPreferences(p Preferences) error {
	err := s.store.Update(func(c *settings.Settings) error {
		if p.ShowWidgets != nil {
			c.ShowWidgets = *p.ShowWidgets
		}
		if p.Notifications != nil {
			c.Notifications = *p.Notifications
		}
		if p.AutoTitle != nil {
			c.AutoTitle = *p.AutoTitle
		}
		if p.CompactAt != nil {
			if !settings.ValidCompactAt(*p.CompactAt) {
				return fmt.Errorf("compactAt must be 0 or %d to %d", settings.CompactAtMin, settings.CompactAtMax)
			}
			c.CompactAt = *p.CompactAt
		}
		if p.Palette != nil {
			pal := settings.Palette(*p.Palette)
			if !pal.Valid() {
				return fmt.Errorf("unknown palette %q", *p.Palette)
			}
			c.Palette = pal
		}
		// Out-of-range sizes are ignored. The bounds match CODE_FONT_MIN/MAX
		// and UI_SIZE_MIN/MAX in frontend/src/lib/types.ts.
		if p.CodeFontSize != nil && *p.CodeFontSize >= 10 && *p.CodeFontSize <= 22 {
			c.CodeFontSize = *p.CodeFontSize
		}
		if p.UIFontSize != nil && *p.UIFontSize >= 11 && *p.UIFontSize <= 22 {
			c.UIFontSize = *p.UIFontSize
		}
		if p.SendOnEnter != nil {
			c.SendOnEnter = *p.SendOnEnter
		}
		if p.SidebarWidth != nil {
			if !settings.ValidSidebarWidth(*p.SidebarWidth) {
				return fmt.Errorf("sidebarWidth must be %d to %d", settings.SidebarWidthMin, settings.SidebarWidthMax)
			}
			c.SidebarWidth = *p.SidebarWidth
		}
		if p.RightWidth != nil {
			if !settings.ValidRightWidth(*p.RightWidth) {
				return fmt.Errorf("rightWidth must be %d to %d", settings.RightWidthMin, settings.RightWidthMax)
			}
			c.RightWidth = *p.RightWidth
		}
		if p.Language != nil {
			lang := settings.Language(*p.Language)
			if !lang.Valid() {
				return fmt.Errorf("unknown language %q", *p.Language)
			}
			c.Language = lang
		}
		if p.Policy != nil {
			pol := settings.PermissionPolicy(*p.Policy)
			if !pol.Valid() {
				return fmt.Errorf("unknown permission policy %q", *p.Policy)
			}
			c.Permissions.Policy = pol
		}
		if p.GuardDisabled != nil {
			c.Permissions.Disabled = *p.GuardDisabled
		}
		if p.GuardForce != nil {
			c.Permissions.Force = *p.GuardForce
		}
		if p.PiConfigHash != nil {
			c.PiConfigHash = *p.PiConfigHash
		}
		if p.Speech != nil {
			speech, err := p.Speech.Normalize()
			if err != nil {
				return err
			}
			c.Speech = speech
		}
		return nil
	})
	if err == nil {
		s.refreshGuardGate()
		// Only a language save resolves again: in System mode a later read
		// of the OS list could switch the shell while the page keeps the
		// language it started with.
		if p.Language != nil {
			ApplyLanguage(s.store.Snapshot().Language)
		}
	}
	return err
}

// Notify shows a native completion notification when the user enabled them.
// id groups notifications by session; title and body are truncated by the
// platform, but are bounded here so a long session name cannot bloat state.
func (s *Service) Notify(id, title, body string) error {
	if !s.store.Snapshot().Notifications {
		return nil
	}
	title = strings.TrimSpace(title)
	body = strings.TrimSpace(body)
	if title == "" {
		title = mygo.App.Name()
	}
	if len([]rune(title)) > 120 {
		title = string([]rune(title)[:119]) + "…"
	}
	if len([]rune(body)) > 240 {
		body = string([]rune(body)[:239]) + "…"
	}
	if !mygo.NotificationsSupported() {
		return errors.New("desktop notifications are not available in this build")
	}
	return mygo.NewNotification(mygo.NotificationOptions{
		ID:    "session:" + strings.TrimSpace(id),
		Title: title,
		Body:  body,
		Group: mygo.App.Name() + " sessions",
	}).Show()
}

// Reveal shows a path in the file manager. It never opens the file with its
// default application, which could execute a script or app bundle.
func (s *Service) Reveal(path string) error {
	if path == "" {
		return errors.New("empty path")
	}
	mygo.Shell.ShowItemInFolder(path)
	return nil
}

// OpenExternal opens an http(s) URL in the browser.
func (s *Service) OpenExternal(raw string) error {
	u, err := url.Parse(raw)
	if err != nil {
		return err
	}
	if u.Scheme != "http" && u.Scheme != "https" {
		return fmt.Errorf("refusing to open scheme %q", u.Scheme)
	}
	return mygo.Shell.OpenExternal(u.String())
}

// Diagnostics returns paths and versions for a support report.
func (s *Service) Diagnostics() Diagnostics {
	d := Diagnostics{
		AppVersion: mygo.App.Version(),
		Platform:   osPlatform(),
		Arch:       osArch(),
		DataDir:    s.dir,
		Settings:   filepath.Join(s.dir, "settings.json"),
		Pi:         s.pi.Status(),
	}
	if err := s.store.LoadError(); err != nil {
		d.SettingsErr = err.Error()
	}
	if rec := s.store.Recovery(); rec != nil {
		d.SettingsBackup = rec.Backup
	}
	d.Notes = []string{
		"Logs contain operational metadata only; prompts and credentials are never written.",
		"pi owns sessions, auth, models, and its own settings.",
	}
	return d
}

func recents(cfg settings.Settings) []Workspace {
	out := make([]Workspace, 0, len(cfg.Recents))
	seen := map[string]bool{}
	for _, r := range cfg.Recents {
		path := workspace.Canonical(r.Path)
		if path == "" || seen[path] {
			continue
		}
		seen[path] = true
		out = append(out, Workspace{Path: path, LastOpened: r.LastOpened})
	}
	sort.SliceStable(out, func(i, j int) bool { return out[i].LastOpened.After(out[j].LastOpened) })
	return out
}
