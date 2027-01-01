package settings

import (
	"encoding/json"
	"errors"
	"maps"
	"math"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"brandy-agent/internal/atomicfile"
	"brandy-agent/internal/permtest"
)

func TestOpenMissingUsesDefaults(t *testing.T) {
	dir := t.TempDir()
	store, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	cfg := store.Snapshot()
	if cfg.Theme != ThemeSystem || cfg.Permissions.Policy != PolicySmart {
		t.Fatalf("unexpected defaults: %+v", cfg)
	}
	if _, err := os.Stat(filepath.Join(dir, "settings.json")); !os.IsNotExist(err) {
		t.Fatalf("Open wrote a file without an update: %v", err)
	}
}

func readFile(t *testing.T, path string) string {
	t.Helper()
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	return string(data)
}

func backups(t *testing.T, dir string) []string {
	t.Helper()
	matches, err := filepath.Glob(filepath.Join(dir, "settings.json.corrupt-*"))
	if err != nil {
		t.Fatal(err)
	}
	return matches
}

func TestCorruptFileIsKeptAtOpen(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "settings.json")
	const damaged = `{"version":5,"trust":{"/p":"trusted"}`
	if err := os.WriteFile(path, []byte(damaged), 0o600); err != nil {
		t.Fatal(err)
	}
	store, err := Open(dir)
	if err != nil {
		t.Fatalf("a recovered file is not an error: %v", err)
	}
	if store.LoadError() != nil {
		t.Fatalf("LoadError = %v", store.LoadError())
	}
	rec := store.Recovery()
	if rec == nil || rec.Reason == "" {
		t.Fatalf("Recovery = %+v", rec)
	}
	if found := backups(t, dir); len(found) != 1 || found[0] != rec.Backup {
		t.Fatalf("backups = %v, recovery = %s", found, rec.Backup)
	}
	if got := readFile(t, rec.Backup); got != damaged {
		t.Fatalf("backup = %q", got)
	}
	var onDisk Settings
	if err := json.Unmarshal([]byte(readFile(t, path)), &onDisk); err != nil {
		t.Fatalf("settings.json must hold defaults: %v", err)
	}
	if onDisk.Version != Version || len(onDisk.Trust) != 0 || store.Snapshot().Theme != ThemeSystem {
		t.Fatalf("settings are not defaults: %+v", onDisk)
	}
	if err := store.Update(func(c *Settings) error { c.Theme = ThemeDark; return nil }); err != nil {
		t.Fatal(err)
	}
	if got := readFile(t, rec.Backup); got != damaged {
		t.Fatal("a later save changed the backup")
	}
}

func TestCorruptedWhileRunningKeepsCurrentSettings(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "settings.json")
	store, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	if err := store.Update(func(c *Settings) error {
		c.Theme = ThemeDark
		c.Trust["/work"] = TrustTrusted
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte("{"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := store.Update(func(c *Settings) error {
		c.Recents = append(c.Recents, Recent{Path: "/work"})
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	rec := store.Recovery()
	if rec == nil || readFile(t, rec.Backup) != "{" {
		t.Fatalf("damaged file not kept: %+v", rec)
	}
	again, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	cfg := again.Snapshot()
	if cfg.Theme != ThemeDark || cfg.Trust["/work"] != TrustTrusted || len(cfg.Recents) != 1 {
		t.Fatalf("the save must start from the current settings, not defaults: %+v", cfg)
	}
}

// A refused change must not touch a file found damaged during the save: no
// backup is made and settings.json keeps its bytes.
func TestDamagedFileUntouchedWhenChangeIsRefused(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "settings.json")
	store, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte("{"), 0o600); err != nil {
		t.Fatal(err)
	}
	refused := errors.New("refused")
	if err := store.Update(func(*Settings) error { return refused }); !errors.Is(err, refused) {
		t.Fatalf("err = %v", err)
	}
	if got := readFile(t, path); got != "{" {
		t.Fatalf("settings.json = %q", got)
	}
	if found := backups(t, dir); len(found) != 0 || store.Recovery() != nil {
		t.Fatalf("backups = %v, recovery = %+v", found, store.Recovery())
	}
}

// A damaged file stays at its path when the replacement cannot be written:
// the backup exists and is reported, and settings.json still holds the
// damaged bytes, so the next launch does not seed it again from elsewhere.
func TestDamagedFileStaysWhenReplacementFails(t *testing.T) {
	for _, when := range []string{"open", "update"} {
		t.Run(when, func(t *testing.T) {
			dir := t.TempDir()
			path := filepath.Join(dir, "settings.json")
			var store *Store
			if when == "update" {
				var err error
				if store, err = Open(dir); err != nil {
					t.Fatal(err)
				}
			}
			if err := os.WriteFile(path, []byte("{"), 0o600); err != nil {
				t.Fatal(err)
			}
			writeFile = func(string, []byte, os.FileMode) error { return errors.New("disk full") }
			t.Cleanup(func() { writeFile = atomicfile.WriteFile })
			if when == "open" {
				var err error
				if store, err = Open(dir); err == nil {
					t.Fatal("want an error when defaults cannot be written")
				}
			} else if err := store.Update(func(c *Settings) error { c.Theme = ThemeDark; return nil }); err == nil {
				t.Fatal("want the write error")
			}
			if got := readFile(t, path); got != "{" {
				t.Fatalf("settings.json = %q", got)
			}
			found := backups(t, dir)
			rec := store.Recovery()
			if len(found) != 1 || rec == nil || rec.Backup != found[0] || readFile(t, found[0]) != "{" {
				t.Fatalf("backups = %v, recovery = %+v", found, rec)
			}
		})
	}
}

func TestUnreadableFileIsNotOverwritten(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "settings.json")
	const original = `{"version":5,"theme":"dark"}`
	if err := os.WriteFile(path, []byte(original), 0o600); err != nil {
		t.Fatal(err)
	}
	restore := permtest.DenyRead(t, path)
	store, err := Open(dir)
	if err == nil || store.LoadError() == nil {
		t.Fatalf("Open = %v, LoadError = %v", err, store.LoadError())
	}
	if err := store.Update(func(c *Settings) error { c.Theme = ThemeLight; return nil }); err == nil {
		t.Fatal("an unreadable file must not be overwritten")
	}
	restore()
	if got := readFile(t, path); got != original {
		t.Fatalf("file changed: %s", got)
	}
	if found := backups(t, dir); len(found) != 0 {
		t.Fatalf("an unreadable file must not be moved: %v", found)
	}
	if err := store.Update(func(c *Settings) error { c.Palette = PaletteTeal; return nil }); err != nil {
		t.Fatalf("a readable file must heal the store: %v", err)
	}
	if store.LoadError() != nil {
		t.Fatalf("LoadError = %v", store.LoadError())
	}
	cfg := store.Snapshot()
	if cfg.Theme != ThemeDark || cfg.Palette != PaletteTeal {
		t.Fatalf("the save must keep the file's settings: %+v", cfg)
	}
}

func TestTwoStoresKeepEachOthersChanges(t *testing.T) {
	dir := t.TempDir()
	a, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	b, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	if err := a.Update(func(c *Settings) error { c.Trust["/x"] = TrustTrusted; return nil }); err != nil {
		t.Fatal(err)
	}
	if err := b.Update(func(c *Settings) error { c.Trust["/y"] = TrustUntrusted; return nil }); err != nil {
		t.Fatal(err)
	}
	again, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	if trust := again.Snapshot().Trust; trust["/x"] != TrustTrusted || trust["/y"] != TrustUntrusted {
		t.Fatalf("trust = %v", trust)
	}
}

func TestConcurrentUpdatesKeepAll(t *testing.T) {
	dir := t.TempDir()
	store, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	var wg sync.WaitGroup
	errs := make(chan error, 20)
	for i := range 20 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			errs <- store.Update(func(c *Settings) error {
				c.Recents = append(c.Recents, Recent{Path: "/p/" + strconv.Itoa(i)})
				return nil
			})
		}()
	}
	wg.Wait()
	close(errs)
	for err := range errs {
		if err != nil {
			t.Fatal(err)
		}
	}
	again, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	if got := len(again.Snapshot().Recents); got != 20 {
		t.Fatalf("recents = %d, want 20", got)
	}
}

func TestUpdateRoundTripAndValidation(t *testing.T) {
	dir := t.TempDir()
	store, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	if err := store.Update(func(c *Settings) error {
		c.Theme = ThemeDark
		c.CodeFontSize = 999
		c.Permissions.Policy = PolicyAllow
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	again, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	cfg := again.Snapshot()
	if cfg.Theme != ThemeDark || cfg.Permissions.Policy != PolicyAllow {
		t.Fatalf("round trip lost values: %+v", cfg)
	}
	if cfg.CodeFontSize < 10 || cfg.CodeFontSize > 22 {
		t.Fatalf("merge should clamp code font size, got %d", cfg.CodeFontSize)
	}
}

func TestAutoPolicyLoadsFromFile(t *testing.T) {
	dir := t.TempDir()
	raw := `{"version":6,"permissions":{"policy":"auto","disabled":false,"force":false}}`
	if err := os.WriteFile(filepath.Join(dir, "settings.json"), []byte(raw), 0o600); err != nil {
		t.Fatal(err)
	}
	store, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	if got := store.Snapshot().Permissions.Policy; got != PolicyAuto {
		t.Fatalf("a stored \"auto\" policy loaded as %q, want %q", got, PolicyAuto)
	}
}

func TestAskPolicyLoadsAsSmart(t *testing.T) {
	dir := t.TempDir()
	raw := `{"version":5,"permissions":{"policy":"ask","disabled":false,"force":false}}`
	if err := os.WriteFile(filepath.Join(dir, "settings.json"), []byte(raw), 0o600); err != nil {
		t.Fatal(err)
	}
	store, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	if got := store.Snapshot().Permissions.Policy; got != PolicySmart {
		t.Fatalf("a stored \"ask\" policy loaded as %q, want %q", got, PolicySmart)
	}
}

func TestFontSizeBoundsOnLoad(t *testing.T) {
	cases := []struct {
		name             string
		code, ui         int
		wantCode, wantUI int
	}{
		{"minimum is kept", 10, 11, 10, 11},
		{"below minimum resets to defaults", 9, 10, 13, 14},
		{"maximum is kept", 22, 22, 22, 22},
		{"above maximum resets to defaults", 23, 23, 13, 14},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			dir := t.TempDir()
			store, err := Open(dir)
			if err != nil {
				t.Fatal(err)
			}
			if err := store.Update(func(c *Settings) error {
				c.CodeFontSize = tc.code
				c.UIFontSize = tc.ui
				return nil
			}); err != nil {
				t.Fatal(err)
			}
			again, err := Open(dir)
			if err != nil {
				t.Fatal(err)
			}
			cfg := again.Snapshot()
			if cfg.CodeFontSize != tc.wantCode || cfg.UIFontSize != tc.wantUI {
				t.Fatalf("after reload code=%d ui=%d, want code=%d ui=%d",
					cfg.CodeFontSize, cfg.UIFontSize, tc.wantCode, tc.wantUI)
			}
		})
	}
}

func TestSendOnEnterDefaultsForOldFile(t *testing.T) {
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "settings.json"), []byte(`{"version":1,"theme":"dark"}`), 0o600); err != nil {
		t.Fatal(err)
	}
	store, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	cfg := store.Snapshot()
	if !cfg.SendOnEnter {
		t.Fatal("a version 1 file must keep Enter as the send key")
	}
	if cfg.Version != Version {
		t.Fatalf("version = %d, want %d", cfg.Version, Version)
	}
}

func TestLanguageDefaultsAndMigration(t *testing.T) {
	for _, tc := range []struct {
		name, file string
		want       Language
	}{
		{"missing file", "", LanguageSystem},
		{"corrupt file", `{"language":`, LanguageSystem},
		{"version 0 without the key", `{}`, LanguageEnglish},
		{"version 0 with zh", `{"language":"zh"}`, LanguageChinese},
		{"version 6 with en", `{"version":6,"language":"en"}`, LanguageEnglish},
		{"version 6 with zh", `{"version":6,"language":"zh"}`, LanguageChinese},
		{"version 6 without the key", `{"version":6}`, LanguageEnglish},
		{"version 6 with an invalid value", `{"version":6,"language":"fr"}`, LanguageEnglish},
		{"version 6 with system", `{"version":6,"language":"system"}`, LanguageEnglish},
		{"version 7 with system", `{"version":7,"language":"system"}`, LanguageSystem},
		{"version 7 with en", `{"version":7,"language":"en"}`, LanguageEnglish},
		{"version 7 with zh", `{"version":7,"language":"zh"}`, LanguageChinese},
		{"version 7 without the key", `{"version":7}`, LanguageSystem},
		{"version 7 with an invalid value", `{"version":7,"language":"fr"}`, LanguageSystem},
	} {
		t.Run(tc.name, func(t *testing.T) {
			dir := t.TempDir()
			path := filepath.Join(dir, "settings.json")
			if tc.file != "" {
				if err := os.WriteFile(path, []byte(tc.file), 0o600); err != nil {
					t.Fatal(err)
				}
			}
			store, err := Open(dir)
			if err != nil {
				t.Fatal(err)
			}
			if got := store.Snapshot().Language; got != tc.want {
				t.Fatalf("language = %q, want %q", got, tc.want)
			}
			if tc.file == "" {
				if _, err := os.Stat(path); !os.IsNotExist(err) {
					t.Fatalf("Open wrote a file without an update: %v", err)
				}
			}
		})
	}
	t.Run("missing file, then another setting is saved", func(t *testing.T) {
		dir := t.TempDir()
		store, err := Open(dir)
		if err != nil {
			t.Fatal(err)
		}
		if err := store.Update(func(c *Settings) error {
			c.ShowWidgets = true
			return nil
		}); err != nil {
			t.Fatal(err)
		}
		var onDisk struct {
			Version  int    `json:"version"`
			Language string `json:"language"`
		}
		if err := json.Unmarshal([]byte(readFile(t, filepath.Join(dir, "settings.json"))), &onDisk); err != nil {
			t.Fatal(err)
		}
		if onDisk.Version != Version || onDisk.Language != "system" {
			t.Fatalf("written version %d, language %q; want %d and system", onDisk.Version, onDisk.Language, Version)
		}
		again, err := Open(dir)
		if err != nil {
			t.Fatal(err)
		}
		if got := again.Snapshot().Language; got != LanguageSystem {
			t.Fatalf("reopened language = %q, want system", got)
		}
	})
}

func TestLanguageRoundTrip(t *testing.T) {
	dir := t.TempDir()
	store, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	for _, lang := range []Language{LanguageChinese, LanguageSystem, LanguageEnglish} {
		if err := store.Update(func(c *Settings) error {
			c.Language = lang
			return nil
		}); err != nil {
			t.Fatal(err)
		}
		again, err := Open(dir)
		if err != nil {
			t.Fatal(err)
		}
		if got := again.Snapshot().Language; got != lang {
			t.Fatalf("saved %q, loaded %q", lang, got)
		}
	}
	if err := store.Update(func(c *Settings) error {
		c.Language = "fr"
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	again, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	if got := again.Snapshot().Language; got != LanguageSystem {
		t.Fatalf("invalid language = %q, want system", got)
	}
}

func TestSnapshotCopiesMapsAndSlices(t *testing.T) {
	store := &Store{cfg: Defaults()}
	store.cfg.Trust["/x"] = TrustTrusted
	store.cfg.Recents = append(store.cfg.Recents, Recent{Path: "/x"})
	snap := store.Snapshot()
	snap.Trust["/x"] = TrustUntrusted
	snap.Recents[0].Path = "/changed"
	if store.cfg.Trust["/x"] != TrustTrusted || store.cfg.Recents[0].Path != "/x" {
		t.Fatal("Snapshot leaked mutable state")
	}
}

func TestPaletteDefaultsMigratesAndValidates(t *testing.T) {
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "settings.json"), []byte(`{"version":2,"theme":"dark"}`), 0o600); err != nil {
		t.Fatal(err)
	}
	store, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	cfg := store.Snapshot()
	if cfg.Palette != PaletteAmber {
		t.Fatalf("palette = %q, want amber", cfg.Palette)
	}
	if cfg.Version != Version {
		t.Fatalf("version = %d, want %d", cfg.Version, Version)
	}
	if err := store.Update(func(c *Settings) error {
		c.Palette = PaletteTeal
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	again, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	if got := again.Snapshot().Palette; got != PaletteTeal {
		t.Fatalf("palette = %q, want teal", got)
	}
	if err := os.WriteFile(filepath.Join(dir, "settings.json"), []byte(`{"version":3,"palette":"neon"}`), 0o600); err != nil {
		t.Fatal(err)
	}
	invalid, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	if got := invalid.Snapshot().Palette; got != PaletteAmber {
		t.Fatalf("invalid palette = %q, want amber", got)
	}
}

func TestTrustSnapshotsMigrateFromVersion4(t *testing.T) {
	dir := t.TempDir()
	const old = `{"version":4,"trust":{"/work/a":"trusted","/work/b":"untrusted"}}`
	if err := os.WriteFile(filepath.Join(dir, "settings.json"), []byte(old), 0o600); err != nil {
		t.Fatal(err)
	}
	store, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	cfg := store.Snapshot()
	if cfg.Version != Version {
		t.Fatalf("version = %d, want %d", cfg.Version, Version)
	}
	if cfg.Trust["/work/a"] != TrustTrusted || cfg.Trust["/work/b"] != TrustUntrusted || len(cfg.Trust) != 2 {
		t.Fatalf("an older file must keep its trust decisions: %v", cfg.Trust)
	}
	if cfg.TrustSnapshots == nil || len(cfg.TrustSnapshots) != 0 {
		t.Fatalf("an older file has no snapshots yet: %v", cfg.TrustSnapshots)
	}
	if got, err := os.ReadFile(filepath.Join(dir, "settings.json")); err != nil || string(got) != old {
		t.Fatalf("Open rewrote the older file: %q, %v", got, err)
	}
	if err := store.Update(func(c *Settings) error {
		c.TrustSnapshots["/work/a"] = "v1:abc"
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	again, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	if got := again.Snapshot().TrustSnapshots["/work/a"]; got != "v1:abc" {
		t.Fatalf("snapshot round trip = %q", got)
	}
}

func TestAutoTitleDefaultsOnForOlderFiles(t *testing.T) {
	for _, tc := range []struct {
		name, file string
		want       bool
	}{
		{"missing file", "", true},
		{"version 5 without the key", `{"version":5,"theme":"dark"}`, true},
		{"version 5 with false", `{"version":5,"autoTitle":false}`, true},
		{"version 6 with false", `{"version":6,"autoTitle":false}`, false},
		{"version 6 with true", `{"version":6,"autoTitle":true}`, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			dir := t.TempDir()
			if tc.file != "" {
				if err := os.WriteFile(filepath.Join(dir, "settings.json"), []byte(tc.file), 0o600); err != nil {
					t.Fatal(err)
				}
			}
			store, err := Open(dir)
			if err != nil {
				t.Fatal(err)
			}
			if got := store.Snapshot().AutoTitle; got != tc.want {
				t.Fatalf("AutoTitle = %v, want %v", got, tc.want)
			}
		})
	}
}

func TestAutoTitleRoundTrip(t *testing.T) {
	dir := t.TempDir()
	store, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	if err := store.Update(func(c *Settings) error {
		c.AutoTitle = false
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	again, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	if again.Snapshot().AutoTitle {
		t.Fatal("a saved false must load as false")
	}
}

func TestRecentWithOldNameFieldLoads(t *testing.T) {
	dir := t.TempDir()
	data := `{"version":` + strconv.Itoa(Version) + `,"recents":[{"path":"/work","name":"work","lastOpened":"2026-01-02T03:04:05Z"}]}`
	if err := os.WriteFile(filepath.Join(dir, "settings.json"), []byte(data), 0o600); err != nil {
		t.Fatal(err)
	}
	store, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	if store.Recovery() != nil {
		t.Fatalf("a recent with a name field was treated as damaged: %+v", store.Recovery())
	}
	got := store.Snapshot().Recents
	want := time.Date(2026, 1, 2, 3, 4, 5, 0, time.UTC)
	if len(got) != 1 || got[0].Path != "/work" || !got[0].LastOpened.Equal(want) {
		t.Fatalf("recents = %+v", got)
	}
}

func TestSpeechDefaultsAndNormalizesOnLoad(t *testing.T) {
	off := Speech{Speed: SpeechSpeedDefault}
	for _, tc := range []struct {
		name, file string
		want       Speech
	}{
		{"missing file", "", off},
		{"file without speech", `{"version":8,"theme":"dark"}`, off},
		{"speed out of range", `{"version":8,"speech":{"enabled":true,"model":"tts-1","voice":"alloy","speed":9}}`,
			Speech{Enabled: true, Model: "tts-1", Voice: "alloy", Speed: SpeechSpeedDefault}},
		{"fields are trimmed", `{"version":8,"speech":{"baseUrl":" http://127.0.0.1:18124/v1 ","keyEnv":" TTS_KEY ","speed":1.5}}`,
			Speech{BaseURL: "http://127.0.0.1:18124/v1", KeyEnv: "TTS_KEY", Speed: 1.5}},
		{"a literal key is not kept", `{"version":8,"speech":{"enabled":true,"keyEnv":"sk-live-123","speed":1}}`, off},
	} {
		t.Run(tc.name, func(t *testing.T) {
			dir := t.TempDir()
			if tc.file != "" {
				if err := os.WriteFile(filepath.Join(dir, "settings.json"), []byte(tc.file), 0o600); err != nil {
					t.Fatal(err)
				}
			}
			store, err := Open(dir)
			if err != nil {
				t.Fatal(err)
			}
			if got := store.Snapshot().Speech; got != tc.want {
				t.Fatalf("Speech = %+v, want %+v", got, tc.want)
			}
		})
	}
}

func TestSpeechNormalizeRejectsWhatCannotBeStored(t *testing.T) {
	for _, name := range []string{"sk-live-123", "$TTS_KEY", "1KEY", "A B", "KEY!"} {
		if _, err := (Speech{KeyEnv: name, Speed: 1}).Normalize(); err == nil {
			t.Errorf("KeyEnv %q was accepted", name)
		}
	}
	for _, name := range []string{"TTS_KEY", "_key2", "OPENAI_API_KEY"} {
		if _, err := (Speech{KeyEnv: name, Speed: 1}).Normalize(); err != nil {
			t.Errorf("KeyEnv %q was refused: %v", name, err)
		}
	}
	if _, err := (Speech{Model: strings.Repeat("m", speechFieldMax+1)}).Normalize(); err == nil {
		t.Error("an overlong model was accepted")
	}
	for _, speed := range []float64{0, 0.1, 4.5, math.NaN()} {
		got, err := (Speech{Speed: speed}).Normalize()
		if err != nil || got.Speed != SpeechSpeedDefault {
			t.Errorf("speed %v became %v, %v", speed, got.Speed, err)
		}
	}
}

func TestSpeechRoundTrip(t *testing.T) {
	dir := t.TempDir()
	store, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	want := Speech{Enabled: true, ProviderID: "my-openai", Model: "tts-1", Voice: "alloy", Speed: 1.25}
	if err := store.Update(func(c *Settings) error {
		c.Speech = want
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	again, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	if got := again.Snapshot().Speech; got != want {
		t.Fatalf("Speech = %+v, want %+v", got, want)
	}
}

func TestCompactAtDefaultsAndBounds(t *testing.T) {
	for _, tc := range []struct {
		name, file string
		want       int
	}{
		{"missing file", "", 0},
		{"older file without the key", `{"version":7,"theme":"dark"}`, 0},
		{"current file without the key", `{"version":8}`, 0},
		{"off", `{"version":8,"compactAt":0}`, 0},
		{"minimum", `{"version":8,"compactAt":50}`, 50},
		{"maximum", `{"version":8,"compactAt":95}`, 95},
		{"below the minimum", `{"version":8,"compactAt":49}`, 0},
		{"above the maximum", `{"version":8,"compactAt":96}`, 0},
		{"negative", `{"version":8,"compactAt":-80}`, 0},
	} {
		t.Run(tc.name, func(t *testing.T) {
			dir := t.TempDir()
			if tc.file != "" {
				if err := os.WriteFile(filepath.Join(dir, "settings.json"), []byte(tc.file), 0o600); err != nil {
					t.Fatal(err)
				}
			}
			store, err := Open(dir)
			if err != nil {
				t.Fatal(err)
			}
			if got := store.Snapshot().CompactAt; got != tc.want {
				t.Fatalf("CompactAt = %d, want %d", got, tc.want)
			}
		})
	}
}

func TestCompactAtRoundTrip(t *testing.T) {
	dir := t.TempDir()
	store, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	if err := store.Update(func(c *Settings) error {
		c.CompactAt = 80
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	again, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	if got := again.Snapshot().CompactAt; got != 80 {
		t.Fatalf("CompactAt after reload = %d, want 80", got)
	}
}

func TestCompactOverridesRoundTrip(t *testing.T) {
	dir := t.TempDir()
	store, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	want := map[string]int{"anthropic/claude-big": 300_000, "lab/model:free": 60_000}
	if err := store.Update(func(c *Settings) error {
		c.CompactAt = 70
		c.CompactOverrides = maps.Clone(want)
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	// A snapshot is a copy: changing it does not change the store.
	store.Snapshot().CompactOverrides["lab/model:free"] = 1
	again, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	for name, got := range map[string]map[string]int{
		"the store": store.Snapshot().CompactOverrides,
		"a reload":  again.Snapshot().CompactOverrides,
	} {
		if !maps.Equal(got, want) {
			t.Fatalf("CompactOverrides in %s = %v, want %v", name, got, want)
		}
	}

	// Without overrides the key leaves the file.
	if err := again.Update(func(c *Settings) error {
		c.CompactAt = 0
		c.CompactOverrides = nil
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	data, err := os.ReadFile(filepath.Join(dir, "settings.json"))
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(data), "compactOverrides") {
		t.Fatalf("settings.json still has compactOverrides: %s", data)
	}
	cleared, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	if got := cleared.Snapshot().CompactOverrides; got != nil {
		t.Fatalf("CompactOverrides after clearing = %v", got)
	}
}

func TestPanelWidthsDefaultsAndBounds(t *testing.T) {
	for _, tc := range []struct {
		name, file     string
		sidebar, right int
	}{
		{"missing file", "", 280, 360},
		{"older file without the keys", `{"version":7,"theme":"dark"}`, 280, 360},
		{"current file without the keys", `{"version":8}`, 280, 360},
		{"minimums", `{"version":8,"sidebarWidth":220,"rightWidth":280}`, 220, 280},
		{"maximums", `{"version":8,"sidebarWidth":440,"rightWidth":640}`, 440, 640},
		{"below the minimums", `{"version":8,"sidebarWidth":219,"rightWidth":279}`, 280, 360},
		{"above the maximums", `{"version":8,"sidebarWidth":441,"rightWidth":641}`, 280, 360},
		{"zero and negative", `{"version":8,"sidebarWidth":0,"rightWidth":-360}`, 280, 360},
	} {
		t.Run(tc.name, func(t *testing.T) {
			dir := t.TempDir()
			if tc.file != "" {
				if err := os.WriteFile(filepath.Join(dir, "settings.json"), []byte(tc.file), 0o600); err != nil {
					t.Fatal(err)
				}
			}
			store, err := Open(dir)
			if err != nil {
				t.Fatal(err)
			}
			got := store.Snapshot()
			if got.SidebarWidth != tc.sidebar || got.RightWidth != tc.right {
				t.Fatalf("widths = %d, %d, want %d, %d", got.SidebarWidth, got.RightWidth, tc.sidebar, tc.right)
			}
		})
	}
}
