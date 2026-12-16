package app

import (
	"encoding/json"
	"os"
	"path/filepath"
	"slices"
	"testing"

	"brandy-agent/internal/agent"
	"brandy-agent/internal/auth"
	"brandy-agent/internal/permtest"
	"brandy-agent/internal/pitest"
	"brandy-agent/internal/settings"
	"brandy-agent/internal/workspace"
)

func TestRuntimeDiagnosticsEmptyArray(t *testing.T) {
	for _, mgr := range []*agent.Manager{nil, {}} {
		s := New(nil, "", mgr, nil)
		got, err := json.Marshal(s.RuntimeDiagnostics())
		if err != nil || string(got) != "[]" {
			t.Fatalf("expected empty array, got %s (%v)", got, err)
		}
	}
}

func TestRuntimeDiagnosticsPopulatedSnapshot(t *testing.T) {
	f := newPiFixture(t)
	path := f.install("diagnostic-fixture", "1.6.0")
	program := f.programs[path]
	// The final get_state response is a barrier: its successful Start proves
	// that the preceding malformed records were consumed by the owned process.
	steps := []pitest.Step{pitest.Emit("synthetic discarded diagnostic")}
	want := make([]string, 0, 128)
	for range 64 {
		steps = append(steps, pitest.Step{BadResponse: true}, pitest.Emit("synthetic malformed diagnostic"))
		want = append(want, "malformed_response", "malformed_record")
	}
	steps = append(steps, pitest.Reply(`{"sessionId":"$BRANDY_AGENT_SESSION_ID"}`))
	program.Rules = []pitest.Rule{pitest.On("get_state", steps...)}
	f.programs[path] = program
	pitest.Use(t, pitest.Script{Executables: f.programs})
	if status := f.setPath(path); !status.Compatible {
		t.Fatalf("fixture incompatible: %+v", status)
	}
	if _, err := f.start(); err != nil {
		t.Fatal(err)
	}
	wantJSON, err := json.Marshal(want)
	if err != nil {
		t.Fatal(err)
	}
	for range 2 {
		got := f.svc.RuntimeDiagnostics()
		gotJSON, err := json.Marshal(got)
		if err != nil || string(gotJSON) != string(wantJSON) {
			t.Fatalf("snapshot = %s (%v), want %s", gotJSON, err, wantJSON)
		}
		// Both service reads must be independent of the manager and each other.
		got[0] = agent.DiagnosticUnexpectedExit
	}
}

func TestRecentsDeduplicatesSymlinkedPaths(t *testing.T) {
	root := t.TempDir()
	target := filepath.Join(root, "real")
	if err := os.Mkdir(target, 0o755); err != nil {
		t.Fatal(err)
	}
	link := filepath.Join(root, "link")
	if err := os.Symlink(target, link); err != nil {
		t.Skipf("symlinks unavailable: %v", err)
	}

	got := recents(settings.Settings{Recents: []settings.Recent{
		{Path: target},
		{Path: link},
	}})
	if len(got) != 1 {
		t.Fatalf("recents returned %d entries for one workspace: %#v", len(got), got)
	}
	if want := workspace.Canonical(target); got[0].Path != want {
		t.Fatalf("recent path = %q, want %q", got[0].Path, want)
	}
}

func TestBootstrapReportsLoginSupport(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("PI_CODING_AGENT_DIR", filepath.Join(dir, "agent"))
	stubLanguage(t, nil)
	store, err := settings.Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	pi := NewPiResolver(store)
	pi.started = true // Keep pi discovery out of this test.
	s := New(store, dir, nil, pi)
	if got, want := s.Bootstrap().LoginSupported, auth.Supported(); got != want {
		t.Fatalf("Bootstrap().LoginSupported = %v, want auth.Supported() = %v", got, want)
	}
}

func TestBootstrapReportsSettingsRecovery(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("PI_CODING_AGENT_DIR", filepath.Join(dir, "agent"))
	stubLanguage(t, nil)
	open := func() *Service {
		store, _ := settings.Open(dir)
		pi := NewPiResolver(store)
		pi.started = true // Keep pi discovery out of this test.
		return New(store, dir, nil, pi)
	}
	clean := open()
	if boot, diag := clean.Bootstrap(), clean.Diagnostics(); boot.SettingsRecovery != nil || boot.SettingsLoadError != "" || diag.SettingsBackup != "" {
		t.Fatalf("a missing file reports nothing: %+v %+v", boot.SettingsRecovery, diag)
	}
	path := filepath.Join(dir, "settings.json")
	if err := os.WriteFile(path, []byte("{"), 0o600); err != nil {
		t.Fatal(err)
	}
	s := open()
	boot, diag := s.Bootstrap(), s.Diagnostics()
	if boot.SettingsRecovery == nil || boot.SettingsRecovery.Backup == "" || diag.SettingsBackup != boot.SettingsRecovery.Backup {
		t.Fatalf("recovery = %+v, diagnostics backup = %q", boot.SettingsRecovery, diag.SettingsBackup)
	}
	if boot.SettingsPath != path || boot.SettingsLoadError != "" {
		t.Fatalf("path = %q, load error = %q", boot.SettingsPath, boot.SettingsLoadError)
	}
	permtest.DenyRead(t, path)
	if boot := open().Bootstrap(); boot.SettingsLoadError == "" || boot.SettingsRecovery != nil {
		t.Fatalf("an unreadable file must be reported: %+v", boot)
	}
}

func TestSetPreferencesFontSizeBounds(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("PI_CODING_AGENT_DIR", filepath.Join(dir, "agent"))
	stubLanguage(t, nil)
	store, err := settings.Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	pi := NewPiResolver(store)
	pi.started = true // Keep pi discovery out of this test.
	s := New(store, dir, nil, pi)
	size := func(n int) *int { return &n }
	patch := func(code, ui, wantCode, wantUI int) {
		t.Helper()
		if err := s.SetPreferences(Preferences{CodeFontSize: size(code), UIFontSize: size(ui)}); err != nil {
			t.Fatalf("patching code=%d ui=%d: %v", code, ui, err)
		}
		if cfg := store.Snapshot(); cfg.CodeFontSize != wantCode || cfg.UIFontSize != wantUI {
			t.Fatalf("after patching code=%d ui=%d: got code=%d ui=%d, want code=%d ui=%d",
				code, ui, cfg.CodeFontSize, cfg.UIFontSize, wantCode, wantUI)
		}
	}

	// Out-of-range sizes are ignored without an error and keep the previous value.
	patch(10, 11, 10, 11)
	patch(9, 10, 10, 11)
	patch(22, 22, 22, 22)
	patch(23, 23, 22, 22)
}

func TestSetPreferencesPermissionPolicy(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("PI_CODING_AGENT_DIR", filepath.Join(dir, "agent"))
	stubLanguage(t, nil)
	store, err := settings.Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	pi := NewPiResolver(store)
	pi.started = true // Keep pi discovery out of this test.
	s := New(store, dir, nil, pi)
	policy := func(p string) *string { return &p }

	if err := s.SetPreferences(Preferences{Policy: policy("allow")}); err != nil {
		t.Fatalf("allow: %v", err)
	}
	if got := store.Snapshot().Permissions; got.Policy != settings.PolicyAllow || got.Disabled || got.Force {
		t.Fatalf("a policy change touched the gate: %+v", got)
	}
	for _, bad := range []string{"ask", "off", "Auto", ""} {
		if err := s.SetPreferences(Preferences{Policy: policy(bad)}); err == nil {
			t.Fatalf("policy %q was accepted", bad)
		}
		if got := store.Snapshot().Permissions.Policy; got != settings.PolicyAllow {
			t.Fatalf("a rejected policy %q changed the setting to %q", bad, got)
		}
	}
	if err := s.SetPreferences(Preferences{Policy: policy("auto")}); err != nil {
		t.Fatalf("auto: %v", err)
	}
	if got := store.Snapshot().Permissions.Policy; got != settings.PolicyAuto {
		t.Fatalf("auto saved as %q", got)
	}
	if err := s.SetPreferences(Preferences{Policy: policy("smart")}); err != nil {
		t.Fatalf("smart: %v", err)
	}
	if boot := s.Bootstrap(); !boot.Guard.Active || boot.Settings.Permissions.Policy != settings.PolicySmart {
		t.Fatalf("bootstrap = %+v / %+v", boot.Guard, boot.Settings.Permissions)
	}
}

func TestSetPreferencesAutoTitle(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("PI_CODING_AGENT_DIR", filepath.Join(dir, "agent"))
	stubLanguage(t, nil)
	store, err := settings.Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	pi := NewPiResolver(store)
	pi.started = true // Keep pi discovery out of this test.
	s := New(store, dir, nil, pi)
	flag := func(v bool) *bool { return &v }
	if !store.Snapshot().AutoTitle {
		t.Fatal("auto titles must default to on")
	}
	if err := s.SetPreferences(Preferences{AutoTitle: flag(false)}); err != nil {
		t.Fatal(err)
	}
	if store.Snapshot().AutoTitle {
		t.Fatal("SetPreferences did not turn auto titles off")
	}
	if err := s.SetPreferences(Preferences{Notifications: flag(false)}); err != nil {
		t.Fatal(err)
	}
	if store.Snapshot().AutoTitle {
		t.Fatal("an unrelated preference changed auto titles")
	}
	if err := s.SetPreferences(Preferences{AutoTitle: flag(true)}); err != nil {
		t.Fatal(err)
	}
	if !store.Snapshot().AutoTitle {
		t.Fatal("SetPreferences did not turn auto titles on")
	}
}

func TestSetPreferencesCompactAt(t *testing.T) {
	s, store, _ := newLanguageTestService(t, nil)
	percent := func(v int) *int { return &v }
	if got := store.Snapshot().CompactAt; got != 0 {
		t.Fatalf("CompactAt defaults to %d, want 0", got)
	}
	if err := s.SetPreferences(Preferences{CompactAt: percent(80)}); err != nil {
		t.Fatal(err)
	}
	if got := store.Snapshot().CompactAt; got != 80 {
		t.Fatalf("CompactAt = %d, want 80", got)
	}
	for _, bad := range []int{-1, 1, 49, 96, 100} {
		if err := s.SetPreferences(Preferences{CompactAt: percent(bad)}); err == nil {
			t.Fatalf("CompactAt %d was accepted", bad)
		}
	}
	if got := store.Snapshot().CompactAt; got != 80 {
		t.Fatalf("a refused value changed CompactAt to %d", got)
	}
	if err := s.SetPreferences(Preferences{CompactAt: percent(0)}); err != nil {
		t.Fatal(err)
	}
	if got := store.Snapshot().CompactAt; got != 0 {
		t.Fatalf("CompactAt = %d after turning it off, want 0", got)
	}
}

func TestSetPreferencesPanelWidths(t *testing.T) {
	s, store, _ := newLanguageTestService(t, nil)
	px := func(v int) *int { return &v }
	if got := store.Snapshot(); got.SidebarWidth != 280 || got.RightWidth != 360 {
		t.Fatalf("widths default to %d, %d, want 280, 360", got.SidebarWidth, got.RightWidth)
	}
	if err := s.SetPreferences(Preferences{SidebarWidth: px(320)}); err != nil {
		t.Fatal(err)
	}
	if err := s.SetPreferences(Preferences{RightWidth: px(480)}); err != nil {
		t.Fatal(err)
	}
	if got := store.Snapshot(); got.SidebarWidth != 320 || got.RightWidth != 480 {
		t.Fatalf("widths = %d, %d, want 320, 480", got.SidebarWidth, got.RightWidth)
	}
	for _, bad := range []int{0, 219, 441} {
		if err := s.SetPreferences(Preferences{SidebarWidth: px(bad)}); err == nil {
			t.Fatalf("sidebar width %d was accepted", bad)
		}
	}
	for _, bad := range []int{0, 279, 641} {
		if err := s.SetPreferences(Preferences{RightWidth: px(bad)}); err == nil {
			t.Fatalf("right width %d was accepted", bad)
		}
	}
	if got := store.Snapshot(); got.SidebarWidth != 320 || got.RightWidth != 480 {
		t.Fatalf("a refused width changed the widths to %d, %d", got.SidebarWidth, got.RightWidth)
	}
}

func newLanguageTestService(t *testing.T, preferred []string) (*Service, *settings.Store, *[]string) {
	t.Helper()
	dir := t.TempDir()
	t.Setenv("PI_CODING_AGENT_DIR", filepath.Join(dir, "agent"))
	set := stubLanguage(t, preferred)
	store, err := settings.Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	pi := NewPiResolver(store)
	pi.started = true // Keep pi discovery out of this test.
	return New(store, dir, nil, pi), store, set
}

func TestSetPreferencesLanguage(t *testing.T) {
	s, store, set := newLanguageTestService(t, []string{"zh-Hant-TW"})
	lang := func(l string) *string { return &l }

	if err := s.SetPreferences(Preferences{Language: lang("en")}); err != nil {
		t.Fatalf("en: %v", err)
	}
	if err := s.SetPreferences(Preferences{Language: lang("system")}); err != nil {
		t.Fatalf("system: %v", err)
	}
	if got := store.Snapshot().Language; got != settings.LanguageSystem {
		t.Fatalf("system saved as %q", got)
	}
	if !slices.Equal(*set, []string{"en", "zh-Hans"}) {
		t.Fatalf("SetLocale calls = %q, want [en zh-Hans]", *set)
	}
	for _, bad := range []string{"fr", "zh-Hans", "System", ""} {
		if err := s.SetPreferences(Preferences{Language: lang(bad)}); err == nil {
			t.Fatalf("language %q was accepted", bad)
		}
	}
	if got := store.Snapshot().Language; got != settings.LanguageSystem {
		t.Fatalf("a rejected language changed the setting to %q", got)
	}
	if len(*set) != 2 {
		t.Fatalf("a rejected language applied a locale: %q", *set)
	}
}

func TestSetPreferencesOtherFieldsKeepTheLanguage(t *testing.T) {
	s, _, set := newLanguageTestService(t, []string{"en-US"})
	reads := 0
	preferredLanguages = func() []string { reads++; return []string{"zh-Hans"} }
	flag := func(v bool) *bool { return &v }
	if err := s.SetPreferences(Preferences{ShowWidgets: flag(true)}); err != nil {
		t.Fatal(err)
	}
	if len(*set) != 0 || reads != 0 {
		t.Fatalf("saving another preference resolved the language again: SetLocale %q, %d OS reads", *set, reads)
	}
}

func TestBootstrapReportsLanguages(t *testing.T) {
	s, _, _ := newLanguageTestService(t, []string{"fr-FR", "zh-Hans-CN"})
	ApplyLanguage(settings.LanguageEnglish)
	boot := s.Bootstrap()
	if boot.Settings.Language != settings.LanguageSystem {
		t.Fatalf("settings.language = %q, want the stored preference system", boot.Settings.Language)
	}
	if boot.Language != "en" || boot.SystemLanguage != "zh" {
		t.Fatalf("language = %q, systemLanguage = %q, want en and zh", boot.Language, boot.SystemLanguage)
	}
	ApplyLanguage(settings.LanguageSystem)
	if boot := s.Bootstrap(); boot.Language != "zh" {
		t.Fatalf("language after System = %q, want zh", boot.Language)
	}
}
