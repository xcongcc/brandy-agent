// Package settings stores brandy's own preferences. It never touches pi's
// configuration or session files.
package settings

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"

	"brandy-agent/internal/atomicfile"
)

// Version is the current settings schema version.
const Version = 8

// Theme is the application appearance.
type Theme string

const (
	ThemeSystem Theme = "system"
	ThemeLight  Theme = "light"
	ThemeDark   Theme = "dark"
)

// Palette is the built-in color palette id.
type Palette string

const (
	PaletteAmber    Palette = "amber"
	PaletteGraphite Palette = "graphite"
	PaletteTeal     Palette = "teal"
	PaletteInk      Palette = "ink"
)

// Valid reports whether p is a known built-in palette.
func (p Palette) Valid() bool {
	switch p {
	case PaletteAmber, PaletteGraphite, PaletteTeal, PaletteInk:
		return true
	}
	return false
}

// Language is the interface language preference. System follows the
// operating system's preferred languages; English and Chinese are explicit
// choices.
type Language string

const (
	LanguageSystem  Language = "system"
	LanguageEnglish Language = "en"
	LanguageChinese Language = "zh"
)

// Valid reports whether l is a known language preference.
func (l Language) Valid() bool {
	return l == LanguageSystem || l == LanguageEnglish || l == LanguageChinese
}

// PermissionPolicy is a session's permission mode. The setting holds the
// mode new sessions start with; each session keeps its own mode afterwards.
type PermissionPolicy string

const (
	// PolicySmart ("Default") asks only for risky or out-of-workspace actions.
	PolicySmart PermissionPolicy = "smart"
	// PolicyAuto ("Auto") lets an AI check approve low-risk calls that
	// Default would ask about; the rest still ask.
	PolicyAuto PermissionPolicy = "auto"
	// PolicyAllow ("Full access") shows no built-in approvals.
	PolicyAllow PermissionPolicy = "allow"
)

// Valid reports whether p is a known permission mode.
func (p PermissionPolicy) Valid() bool {
	return p == PolicySmart || p == PolicyAuto || p == PolicyAllow
}

// Recent is a project the user opened before. The page derives its display
// name from Path; a "name" field written by older versions is ignored.
type Recent struct {
	Path       string    `json:"path"`
	LastOpened time.Time `json:"lastOpened"`
}

// TrustDecision is the app's project trust choice. It is not pi's trust store.
type TrustDecision string

const (
	TrustUnknown   TrustDecision = ""
	TrustTrusted   TrustDecision = "trusted"
	TrustUntrusted TrustDecision = "untrusted"
)

// Settings is the on-disk shape.
type Settings struct {
	Version       int      `json:"version"`
	Theme         Theme    `json:"theme"`
	Palette       Palette  `json:"palette"`
	LastWorkspace string   `json:"lastWorkspace,omitempty"`
	Recents       []Recent `json:"recents"`
	// Companions is the companion list of versions before 8, kept exactly as
	// it was read. Companions now live in Markdown files (internal/companions);
	// this record is only read once to migrate it and is never changed.
	Companions json.RawMessage `json:"companions,omitempty"`
	// CompanionsMigrated reports that Companions was copied to companion
	// files. Version 8 files without it start false.
	CompanionsMigrated bool                     `json:"companionsMigrated"`
	Trust              map[string]TrustDecision `json:"trust"`
	// TrustSnapshots holds, per trusted workspace, the fingerprint of the
	// trust-requiring resources the user approved. Keys match Trust. A
	// trusted workspace without a snapshot predates version 5; the trust
	// package records its current fingerprint on first use.
	TrustSnapshots map[string]string `json:"trustSnapshots"`
	Permissions    Permissions       `json:"permissions"`
	PiPath         string            `json:"piPath,omitempty"`
	ShowWidgets    bool              `json:"showWidgets"`
	Notifications  bool              `json:"notifications"`
	// AutoTitle lets new sessions ask their model for a title after the
	// first exchange. Each session reads it once when it starts.
	AutoTitle bool `json:"autoTitle"`
	// CompactAt is the share of the model's context window, in percent, at
	// which pi compacts (ADR-046). piconf turns it into a per-model
	// compaction.modelOverrides reserveTokens in pi's settings.json. 0
	// leaves compaction to pi's own limit. Files without the key load as 0,
	// the default.
	CompactAt int `json:"compactAt"`
	// CompactOverrides holds the reserveTokens brandy last wrote to pi's
	// compaction.modelOverrides, keyed by "provider/model". brandy changes
	// or removes an override only while it still holds this value, so a
	// value the user wrote is kept.
	CompactOverrides map[string]int `json:"compactOverrides,omitempty"`
	CodeFontSize     int            `json:"codeFontSize"`
	UIFontSize       int            `json:"uiFontSize"`
	SendOnEnter      bool           `json:"sendOnEnter"`
	// SidebarWidth and RightWidth are the docked panel widths in CSS px,
	// before the interface size zooms them. Files without the keys, or with
	// a width outside its bounds, load the default.
	SidebarWidth int `json:"sidebarWidth"`
	RightWidth   int `json:"rightWidth"`
	// Language is the interface language preference, not the language
	// shown; internal/app resolves System against the operating system.
	Language Language `json:"language"`
	// PiConfigHash records the pi configuration the user confirmed. An empty
	// value means pi's configuration was not reviewed yet.
	PiConfigHash string `json:"piConfigHash,omitempty"`
	// Speech is the speech service that reads replies aloud. It holds no
	// API key: a provider's key stays in pi's models.json, and a separate
	// address names an environment variable.
	Speech Speech `json:"speech"`
}

// Bounds of Settings.CompactAt when it is not 0. Below the minimum pi would
// summarize most of a short context; above the maximum too little room is
// left for the reply.
const (
	CompactAtMin = 50
	CompactAtMax = 95
)

// ValidCompactAt reports whether percent can be stored as CompactAt.
func ValidCompactAt(percent int) bool {
	return percent == 0 || (percent >= CompactAtMin && percent <= CompactAtMax)
}

// Panel width bounds in CSS px. They match SIDEBAR_WIDTH_MIN/MAX and
// RIGHT_WIDTH_MIN/MAX in frontend/src/lib/panel-widths.ts.
const (
	SidebarWidthMin     = 220
	SidebarWidthMax     = 440
	SidebarWidthDefault = 280
	RightWidthMin       = 280
	RightWidthMax       = 640
	RightWidthDefault   = 360
)

// ValidSidebarWidth reports whether px can be stored as SidebarWidth.
func ValidSidebarWidth(px int) bool { return px >= SidebarWidthMin && px <= SidebarWidthMax }

// ValidRightWidth reports whether px can be stored as RightWidth.
func ValidRightWidth(px int) bool { return px >= RightWidthMin && px <= RightWidthMax }

// Speech limits. The speed bounds are the OpenAI speech API's.
const (
	SpeechSpeedMin     = 0.25
	SpeechSpeedMax     = 4.0
	SpeechSpeedDefault = 1.0
	speechFieldMax     = 200
	speechURLMax       = 2048
)

// Speech configures reading replies aloud through an OpenAI-compatible
// speech endpoint (POST <base>/audio/speech).
type Speech struct {
	Enabled bool `json:"enabled"`
	// ProviderID names a provider in pi's models.json whose base URL and key
	// the request uses. Empty means BaseURL and KeyEnv are used instead.
	ProviderID string `json:"providerId,omitempty"`
	// BaseURL is the address of a separate speech service, including /v1.
	BaseURL string `json:"baseUrl,omitempty"`
	// KeyEnv is the name of the environment variable that holds the separate
	// service's key. Empty sends no key.
	KeyEnv string  `json:"keyEnv,omitempty"`
	Model  string  `json:"model,omitempty"`
	Voice  string  `json:"voice,omitempty"`
	Speed  float64 `json:"speed"`
}

// Normalize trims the text fields and returns an error for a value that
// cannot be stored. A speed outside the bounds becomes the default.
func (s Speech) Normalize() (Speech, error) {
	s.ProviderID = strings.TrimSpace(s.ProviderID)
	s.BaseURL = strings.TrimSpace(s.BaseURL)
	s.KeyEnv = strings.TrimSpace(s.KeyEnv)
	s.Model = strings.TrimSpace(s.Model)
	s.Voice = strings.TrimSpace(s.Voice)
	if len(s.ProviderID) > speechFieldMax || len(s.Model) > speechFieldMax ||
		len(s.Voice) > speechFieldMax || len(s.BaseURL) > speechURLMax {
		return Speech{}, errors.New("speech setting is too long")
	}
	if s.KeyEnv != "" && !ValidEnvName(s.KeyEnv) {
		return Speech{}, errors.New("the key must be the name of an environment variable")
	}
	if !(s.Speed >= SpeechSpeedMin && s.Speed <= SpeechSpeedMax) {
		s.Speed = SpeechSpeedDefault
	}
	return s, nil
}

// ValidEnvName reports whether name is an environment variable name: a
// letter or underscore, then letters, digits, or underscores.
func ValidEnvName(name string) bool {
	if name == "" || len(name) > speechFieldMax {
		return false
	}
	for i, r := range name {
		letter := r == '_' || (r >= 'A' && r <= 'Z') || (r >= 'a' && r <= 'z')
		if !letter && (i == 0 || r < '0' || r > '9') {
			return false
		}
	}
	return true
}

// Permissions configures the bundled bridge guard.
type Permissions struct {
	// Policy is the permission mode for new sessions.
	Policy PermissionPolicy `json:"policy"`
	// Disabled lets a user rely on another guard extension.
	Disabled bool `json:"disabled"`
	// Force enables brandy's guard even when another guard is detected.
	Force bool `json:"force"`
}

// Defaults returns the initial settings.
func Defaults() Settings {
	return Settings{
		Version: Version,
		Theme:   ThemeSystem,
		Palette: PaletteAmber,
		Recents: []Recent{},
		// A fresh profile has no companion list to migrate.
		CompanionsMigrated: true,
		Trust:              map[string]TrustDecision{},
		TrustSnapshots:     map[string]string{},
		Permissions:        Permissions{Policy: PolicySmart},
		ShowWidgets:        false,
		Notifications:      true,
		AutoTitle:          true,
		CodeFontSize:       13,
		UIFontSize:         14,
		SendOnEnter:        true,
		SidebarWidth:       SidebarWidthDefault,
		RightWidth:         RightWidthDefault,
		Language:           LanguageSystem,
		Speech:             Speech{Speed: SpeechSpeedDefault},
	}
}

// Store is a concurrency-safe settings file. brandy never replaces a file it
// could not read or parse without keeping its bytes: a damaged file is copied
// to a backup first, and an unreadable file blocks writes.
type Store struct {
	mu   sync.RWMutex
	path string
	// cfg is the last good settings: from the file, or defaults.
	cfg Settings
	// loadErr is the read failure that blocks writes, for diagnostics.
	loadErr  error
	recovery *Recovery
}

// Recovery describes the latest damaged settings file this process kept.
type Recovery struct {
	// Backup is the absolute path of the copy of the damaged file.
	Backup string `json:"backup"`
	// Reason is the parse error.
	Reason string `json:"reason"`
}

// writeFile is replaced in tests to fail a write.
var writeFile = atomicfile.WriteFile

// Open loads settings from dir/settings.json. A missing file gives defaults
// and writes nothing. A file that does not parse is copied to
// settings.json.corrupt-<time> and then replaced with defaults; Open then
// returns no error and Recovery reports the backup. A file that cannot be
// read, or a damaged file that cannot be backed up or replaced, leaves
// defaults in memory, blocks writes, and returns the error.
func Open(dir string) (*Store, error) {
	s := &Store{cfg: Defaults()}
	path, err := filepath.Abs(filepath.Join(dir, "settings.json"))
	if err != nil {
		s.loadErr = fmt.Errorf("resolve settings path: %w", err)
		return s, s.loadErr
	}
	s.path = path
	// Writes are atomic renames, so an unlocked read sees a whole file.
	data, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		return s, nil
	}
	if err != nil {
		return s, s.block(err)
	}
	if cfg, err := parse(data); err == nil {
		s.cfg = cfg
		return s, nil
	}
	err = atomicfile.WithLock(path, func() error {
		data, err := os.ReadFile(path)
		if err != nil {
			return err
		}
		cfg, parseErr := parse(data)
		if parseErr == nil {
			// Another instance repaired it meanwhile.
			s.cfg = cfg
			return nil
		}
		if err := s.keepDamaged(data, parseErr); err != nil {
			return err
		}
		return writeFile(path, encode(Defaults()), 0o600)
	})
	if err != nil {
		return s, s.block(err)
	}
	return s, nil
}

// block records a read failure. Update reads the file again before every
// write, so the store refuses writes only until the file is readable.
func (s *Store) block(err error) error {
	s.loadErr = fmt.Errorf("settings file could not be read; brandy will not overwrite it: %w", err)
	return s.loadErr
}

// keepDamaged copies the damaged bytes, read under the file lock, to a new
// backup file. The damaged settings.json stays in place until the caller
// replaces it, so a failed or interrupted save never leaves the path empty
// (which would let the next launch seed it again from the legacy file).
// Recovery reports the backup as soon as it exists, even if the replacement
// then fails.
func (s *Store) keepDamaged(data []byte, parseErr error) error {
	backup := s.path + ".corrupt-" + time.Now().UTC().Format("20060102T150405.000000000Z")
	if err := atomicfile.CreateFile(backup, data, 0o600); err != nil {
		return fmt.Errorf("keep damaged settings: %w", err)
	}
	s.recovery = &Recovery{Backup: backup, Reason: parseErr.Error()}
	return nil
}

func parse(data []byte) (Settings, error) {
	var cfg Settings
	if err := json.Unmarshal(data, &cfg); err != nil {
		return Settings{}, fmt.Errorf("parse settings: %w", err)
	}
	return merge(Defaults(), cfg), nil
}

func encode(cfg Settings) []byte {
	// Settings holds only strings, numbers, bools, slices, and maps with
	// string keys, so encoding cannot fail.
	data, _ := json.MarshalIndent(cfg, "", "  ")
	return append(data, '\n')
}

// merge fills missing fields and keeps valid values. A zero version is an
// older/unknown file; defaults win for safety.
func merge(def, cfg Settings) Settings {
	if cfg.Version < Version {
		// sendOnEnter arrived in version 2; older files must keep sending.
		if cfg.Version < 2 {
			cfg.SendOnEnter = def.SendOnEnter
		}
		// palettes arrived in version 3; older files keep the amber default.
		if cfg.Version < 3 {
			cfg.Palette = def.Palette
		}
		// trust snapshots arrived in version 5. Older trusted decisions keep
		// no snapshot here; the trust package adopts the resources present
		// at their next use instead of prompting again.
		if cfg.Version < 5 {
			cfg.TrustSnapshots = map[string]string{}
		}
		// autoTitle arrived in version 6; older files get the default (on)
		// instead of the zero value.
		if cfg.Version < 6 {
			cfg.AutoTitle = def.AutoTitle
		}
		// "system" arrived in version 7. Older files wrote the language
		// whether or not the user chose it, so they keep the language they
		// showed: Chinese stays Chinese, anything else stays English.
		if cfg.Version < 7 && cfg.Language != LanguageChinese {
			cfg.Language = LanguageEnglish
		}
		// Companion files arrived in version 8; the list in this file still
		// needs to be migrated.
		if cfg.Version < 8 {
			cfg.CompanionsMigrated = false
		}
		cfg.Version = Version
	}
	if cfg.Theme != ThemeLight && cfg.Theme != ThemeDark {
		cfg.Theme = def.Theme
	}
	if !cfg.Palette.Valid() {
		cfg.Palette = def.Palette
	}
	// Unknown modes, including the removed "ask", load as the default.
	if !cfg.Permissions.Policy.Valid() {
		cfg.Permissions.Policy = def.Permissions.Policy
	}
	// Font size bounds match CODE_FONT_MIN/MAX and UI_SIZE_MIN/MAX in
	// frontend/src/lib/types.ts.
	if cfg.CodeFontSize < 10 || cfg.CodeFontSize > 22 {
		cfg.CodeFontSize = def.CodeFontSize
	}
	if cfg.UIFontSize < 11 || cfg.UIFontSize > 22 {
		cfg.UIFontSize = def.UIFontSize
	}
	if !ValidSidebarWidth(cfg.SidebarWidth) {
		cfg.SidebarWidth = def.SidebarWidth
	}
	if !ValidRightWidth(cfg.RightWidth) {
		cfg.RightWidth = def.RightWidth
	}
	if !cfg.Language.Valid() {
		cfg.Language = def.Language
	}
	if !ValidCompactAt(cfg.CompactAt) {
		cfg.CompactAt = def.CompactAt
	}
	// Files written before speech existed have no speech record; it loads
	// as off with the default speed. A stored record that cannot be kept
	// loads as off too.
	if speech, err := cfg.Speech.Normalize(); err == nil {
		cfg.Speech = speech
	} else {
		cfg.Speech = def.Speech
	}
	if cfg.Recents == nil {
		cfg.Recents = []Recent{}
	}
	if cfg.Trust == nil {
		cfg.Trust = map[string]TrustDecision{}
	}
	if cfg.TrustSnapshots == nil {
		cfg.TrustSnapshots = map[string]string{}
	}
	return cfg
}

// Snapshot returns a copy for the UI.
func (s *Store) Snapshot() Settings {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return copySettings(s.cfg)
}

func copySettings(cfg Settings) Settings {
	cfg.Recents = slices.Clone(cfg.Recents)
	cfg.Companions = bytes.Clone(cfg.Companions)
	cfg.Trust = maps.Clone(cfg.Trust)
	cfg.TrustSnapshots = maps.Clone(cfg.TrustSnapshots)
	cfg.CompactOverrides = maps.Clone(cfg.CompactOverrides)
	return cfg
}

// Path returns the absolute brandy settings file path.
func (s *Store) Path() string { return s.path }

// LoadError reports why the settings file could not be read. It is non-nil
// exactly while the store refuses to write; a later successful save clears it.
func (s *Store) LoadError() error {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.loadErr
}

// Recovery returns the latest damaged file this process kept, or nil.
func (s *Store) Recovery() *Recovery {
	s.mu.RLock()
	defer s.mu.RUnlock()
	if s.recovery == nil {
		return nil
	}
	r := *s.recovery
	return &r
}

// Update applies fn and writes atomically. Under the file lock it first reads
// the file again, so a change saved by another brandy process or by hand is
// kept. A file deleted meanwhile starts from the current settings; a file
// damaged meanwhile is kept as a backup and also starts from the current
// settings. An unreadable file is not overwritten. The snapshot changes only
// after a successful write.
func (s *Store) Update(fn func(*Settings) error) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.path == "" {
		return s.loadErr
	}
	if err := os.MkdirAll(filepath.Dir(s.path), 0o755); err != nil {
		return fmt.Errorf("create settings directory: %w", err)
	}
	return atomicfile.WithLock(s.path, func() error {
		base := s.cfg
		var damaged error
		data, err := os.ReadFile(s.path)
		switch {
		case errors.Is(err, os.ErrNotExist):
		case err != nil:
			return s.block(err)
		default:
			cfg, parseErr := parse(data)
			if parseErr != nil {
				damaged = parseErr
			} else {
				base = cfg
			}
		}
		cfg := copySettings(base)
		if err := fn(&cfg); err != nil {
			// The change was refused; the file, damaged or not, is untouched.
			return err
		}
		if cfg.Version == 0 {
			cfg.Version = Version
		}
		if damaged != nil {
			if err := s.keepDamaged(data, damaged); err != nil {
				return err
			}
		}
		if err := writeFile(s.path, encode(cfg), 0o600); err != nil {
			return err
		}
		s.cfg = cfg
		s.loadErr = nil
		return nil
	})
}
