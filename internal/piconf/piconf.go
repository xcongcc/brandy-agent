// Package piconf reads and edits pi's user configuration: settings.json
// (defaults and resources) and models.json (providers and models). It writes
// only on explicit user actions, keeps unknown fields, and never returns a
// stored API key.
package piconf

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"slices"
	"sort"
	"strings"
	"sync"
	"time"
	"unicode"

	"brandy-agent/internal/atomicfile"
	"brandy-agent/internal/jsonx"
	"brandy-agent/internal/mcp"
	"brandy-agent/internal/sessions"
	"brandy-agent/internal/settings"
	"brandy-agent/internal/trust"
)

// Service is the bound pi configuration API.
type Service struct {
	store   *settings.Store
	resolve func(context.Context) (string, error)
	// compactMu makes SetCompactAt calls run one at a time.
	compactMu sync.Mutex
}

// New creates a pi configuration service. resolve returns the compatible pi
// executable that sessions use, or why pi is not ready.
func New(store *settings.Store, resolve func(context.Context) (string, error)) *Service {
	return &Service{store: store, resolve: resolve}
}

// modelsWaitDelay bounds how long the model list waits for its output pipe
// after pi exits. A wrapper script can leave a descendant holding it open.
const modelsWaitDelay = 500 * time.Millisecond

func agentDir() (string, error) {
	dir := sessions.AgentDir()
	if dir == "" {
		return "", errors.New("pi's agent directory is not known")
	}
	return dir, nil
}

// Defaults are pi's startup model choices.
type Defaults struct {
	Provider string `json:"provider,omitempty"`
	Model    string `json:"model,omitempty"`
	Thinking string `json:"thinking,omitempty"`
}

// Provider is one entry in models.json. APIKeySet reports a stored key; the
// key itself is never sent to the page.
type Provider struct {
	ID        string            `json:"id"`
	Name      string            `json:"name,omitempty"`
	API       string            `json:"api,omitempty"`
	BaseURL   string            `json:"baseUrl,omitempty"`
	APIKeySet bool              `json:"apiKeySet"`
	APIKeyEnv bool              `json:"apiKeyEnv,omitempty"`
	Models    []ConfiguredModel `json:"models"`
	// EntryHash identifies the provider entry this view was read from. An
	// edit sends it back, and SaveProvider refuses the edit when the entry
	// has changed since.
	EntryHash string `json:"entryHash"`
}

// ProviderModel is the editable part of one model under a configured
// provider.
type ProviderModel struct {
	ID            string `json:"id"`
	Name          string `json:"name,omitempty"`
	ContextWindow int    `json:"contextWindow,omitempty"`
	MaxTokens     int    `json:"maxTokens,omitempty"`
	Reasoning     bool   `json:"reasoning"`
	// Input is pi's input modalities for the model: "text" and/or "image".
	// A missing field means pi's default, text only.
	Input []string `json:"input,omitempty"`
	// ThinkingLevelMap holds pi's thinkingLevelMap for the seven thinking
	// levels: a string is the value sent to the provider, nil (JSON null)
	// hides the level (for "off": thinking cannot be turned off), and a
	// missing level uses pi's default for it. Other keys and values in the
	// file are not shown and stay as written.
	ThinkingLevelMap map[string]*string `json:"thinkingLevelMap,omitempty"`
	// PrevID is the id the model had when the page loaded it, empty for a
	// model the page added. A renamed model keeps its other fields through it.
	PrevID string `json:"prevId,omitempty"`
}

// ConfiguredModel is a model as models.json holds it: the editable fields
// plus the sampling parameters, which the page shows but does not edit.
type ConfiguredModel struct {
	ProviderModel
	SamplingParams                json.RawMessage `json:"samplingParams,omitempty"`
	SamplingParamsByThinkingLevel json.RawMessage `json:"samplingParamsByThinkingLevel,omitempty"`
}

// ProviderInput is a create or edit request. An empty APIKey keeps the stored
// key; ClearAPIKey removes it. EntryHash is the loaded Provider's EntryHash
// for an edit.
type ProviderInput struct {
	ID        string          `json:"id"`
	Create    bool            `json:"create"`
	Name      string          `json:"name"`
	API       string          `json:"api"`
	BaseURL   string          `json:"baseUrl"`
	APIKey    string          `json:"apiKey"`
	ClearKey  bool            `json:"clearKey"`
	EntryHash string          `json:"entryHash"`
	Models    []ProviderModel `json:"models"`
}

// ErrProviderChanged is returned when models.json changed the edited
// provider after the page loaded it. The page matches its text.
var ErrProviderChanged = errors.New("models.json changed since this provider was loaded; reload it and try again")

// Resource is a skill or extension pi can load.
type Resource struct {
	Name        string `json:"name"`
	Description string `json:"description,omitempty"`
	Path        string `json:"path"`
	Source      string `json:"source"` // user | project | agents | configured
	Project     bool   `json:"project,omitempty"`
	Active      bool   `json:"active"`
	// Ref is the exact settings.json entry that created a configured resource.
	// Path may be resolved; removing must target Ref.
	Ref string `json:"ref,omitempty"`
	// UserRef is the user settings.json entry that declares this resource, so
	// the page can remove it. A declaration of a path pi already discovers is
	// attached to the discovered row instead of adding a second row.
	UserRef string `json:"userRef,omitempty"`
	// StillDiscovered reports that removing UserRef keeps the resources
	// loaded, because pi also finds them another way.
	StillDiscovered bool `json:"stillDiscovered,omitempty"`
}

// Package is one configured pi package source.
type Package struct {
	Source  string `json:"source"`
	Project bool   `json:"project"`
	Active  bool   `json:"active"`
}

// Snapshot is the configuration shown in the page.
type Snapshot struct {
	AgentDir   string       `json:"agentDir"`
	Defaults   Defaults     `json:"defaults"`
	Providers  []Provider   `json:"providers"`
	Skills     []Resource   `json:"skills"`
	Extensions []Resource   `json:"extensions"`
	Packages   []Package    `json:"packages"`
	MCP        []mcp.Server `json:"mcp"`
	// UserMCP is the personal mcp.json without project entries. The
	// fingerprint and the empty-configuration check use it.
	UserMCP []mcp.Server `json:"userMcp"`
	Trusted bool         `json:"trusted"`
	// ProjectDefaults is set when a trusted project overrides the startup
	// model. Defaults stay the user defaults that the dialog edits.
	ProjectDefaults *Defaults `json:"projectDefaults,omitempty"`
	Fingerprint     string    `json:"fingerprint"`
	Warnings        []string  `json:"warnings,omitempty"`
}

// AvailableModel is one row from `pi --list-models`.
type AvailableModel struct {
	Provider string `json:"provider"`
	ID       string `json:"id"`
	Context  string `json:"context,omitempty"`
}

// Inspect reads pi's user configuration and the workspace's project
// configuration. Before project trust, project-configured paths are listed
// without reading them; Active reports whether pi would load a resource.
func (s *Service) Inspect(workspace string) (Snapshot, error) {
	agentDir, err := agentDir()
	if err != nil {
		return Snapshot{}, err
	}
	snap := Snapshot{AgentDir: agentDir}
	user, warn := readObject(filepath.Join(agentDir, "settings.json"))
	if warn != nil {
		snap.Warnings = append(snap.Warnings, fmt.Sprintf("settings.json: %v", warn))
	}
	snap.Defaults = defaultsFrom(user)
	snap.Providers, snap.Warnings = providersFrom(filepath.Join(agentDir, "models.json"), snap.Warnings)

	ws := strings.TrimSpace(workspace)
	var project map[string]any
	trusted := false
	if ws != "" {
		abs, err := filepath.Abs(ws)
		if err == nil {
			ws = abs
			trusted = trust.Trusted(ws, agentDir, s.store)
			p, err := readProjectObject(filepath.Join(ws, ".pi", "settings.json"))
			if err != nil {
				snap.Warnings = append(snap.Warnings, fmt.Sprintf(".pi/settings.json: %v", err))
			}
			project = p
		}
	}

	snap.Skills = discoverSkills(user, project, agentDir, ws, trusted)
	snap.Extensions = discoverExtensions(user, project, agentDir, ws, trusted)
	snap.Packages = packagesFrom(user, project, trusted)
	snap.Trusted = trusted
	if trusted && len(project) > 0 {
		overrides := defaultsFrom(project)
		if overrides.Provider != "" || overrides.Model != "" || overrides.Thinking != "" {
			snap.ProjectDefaults = &overrides
		}
	}
	if servers, err := mcp.List(ws, trusted); err != nil {
		snap.Warnings = append(snap.Warnings, fmt.Sprintf("mcp.json: %v", err))
	} else {
		snap.MCP = servers
	}
	// The confirmation covers personal configuration only. A trusted project
	// override replaces a personal row in MCP, so read the personal file
	// separately.
	snap.UserMCP = []mcp.Server{}
	if ws == "" {
		if snap.MCP != nil {
			snap.UserMCP = snap.MCP
		}
	} else if servers, err := mcp.List("", false); err == nil {
		snap.UserMCP = servers
	}
	snap.Fingerprint = fingerprint(snap)
	return snap, nil
}

// Models lists the models pi can use. It runs the installed pi, so the list
// includes built-in, configured, and signed-in providers.
func (s *Service) Models() ([]AvailableModel, error) {
	output, err := s.listModelsOutput()
	if err != nil {
		return nil, err
	}
	return parseModels(output), nil
}

// listModelsOutput returns what `pi --list-models` printed.
func (s *Service) listModelsOutput() (string, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	exe, err := s.resolve(ctx)
	if err != nil {
		return "", err
	}
	dir, err := os.MkdirTemp("", "brandy-agent-models-")
	if err != nil {
		dir = os.TempDir()
	} else {
		defer os.RemoveAll(dir)
	}
	cmd := exec.CommandContext(ctx, exe, "--list-models")
	cmd.WaitDelay = modelsWaitDelay
	// List user-level models; a project .pi in the launch directory must not
	// change the list or load project extensions.
	cmd.Dir = dir
	out, err := cmd.Output()
	// ErrWaitDelay means pi exited cleanly but a descendant kept stdout open;
	// the list it printed has already been read.
	if err != nil && !errors.Is(err, exec.ErrWaitDelay) {
		var exitErr *exec.ExitError
		if errors.As(err, &exitErr) && len(exitErr.Stderr) > 0 {
			return "", fmt.Errorf("pi --list-models: %s", strings.TrimSpace(string(exitErr.Stderr)))
		}
		return "", fmt.Errorf("pi --list-models: %w", err)
	}
	return string(out), nil
}

// SetDefaults writes pi's startup model choices. Empty values remove the key
// so pi falls back to its automatic choice.
func (s *Service) SetDefaults(provider, model, thinking string) error {
	provider = strings.TrimSpace(provider)
	model = strings.TrimSpace(model)
	thinking = strings.TrimSpace(thinking)
	if !validThinking(thinking) {
		return fmt.Errorf("unknown thinking level %q", thinking)
	}
	if len(provider) > 200 || len(model) > 200 {
		return errors.New("provider or model name is too long")
	}
	if (provider == "") != (model == "") {
		return errors.New("set both the default provider and model, or neither")
	}
	return s.updateSettings(func(root map[string]any) error {
		setOrDelete(root, "defaultProvider", provider)
		setOrDelete(root, "defaultModel", model)
		setOrDelete(root, "defaultThinkingLevel", thinking)
		return nil
	})
}

// SetDefaultModel remembers an explicitly selected model without changing the
// startup thinking level or other personal settings.
func (s *Service) SetDefaultModel(provider, model string) error {
	if strings.TrimSpace(provider) == "" || strings.TrimSpace(model) == "" {
		return errors.New("both provider and model are required")
	}
	if len(provider) > 200 || len(model) > 200 {
		return errors.New("provider or model name is too long")
	}
	return s.updateSettings(func(root map[string]any) error {
		root["defaultProvider"] = provider
		root["defaultModel"] = model
		return nil
	})
}

// SaveProvider creates or updates a provider in models.json.
func (s *Service) SaveProvider(in ProviderInput) error {
	in.ID = strings.TrimSpace(in.ID)
	in.Name = strings.TrimSpace(in.Name)
	in.API = strings.TrimSpace(in.API)
	in.BaseURL = strings.TrimSpace(in.BaseURL)
	in.APIKey = strings.TrimSpace(in.APIKey)
	if !validProviderID(in.ID) {
		return fmt.Errorf("invalid provider id %q", in.ID)
	}
	if len(in.Name) > 200 || len(in.API) > 80 || len(in.BaseURL) > 2048 || len(in.APIKey) > 8192 {
		return errors.New("provider field is too long")
	}
	if in.BaseURL != "" && !strings.HasPrefix(in.BaseURL, "http://") && !strings.HasPrefix(in.BaseURL, "https://") {
		return errors.New("base URL must start with http:// or https://")
	}
	if in.ClearKey && in.APIKey != "" {
		return errors.New("type a new key or remove the stored key, not both")
	}
	if len(in.Models) > 500 {
		return errors.New("too many models")
	}
	models := make([]ProviderModel, 0, len(in.Models))
	seen, prev := map[string]bool{}, map[string]bool{}
	for _, m := range in.Models {
		m.ID = strings.TrimSpace(m.ID)
		m.Name = strings.TrimSpace(m.Name)
		if m.ID == "" {
			return errors.New("every model needs an id")
		}
		if seen[m.ID] {
			return fmt.Errorf("duplicate model %q", m.ID)
		}
		seen[m.ID] = true
		if m.ContextWindow < 0 || m.MaxTokens < 0 {
			return fmt.Errorf("model %q has a negative token count", m.ID)
		}
		seenInput := map[string]bool{}
		for _, input := range m.Input {
			if input != "text" && input != "image" {
				return fmt.Errorf("model %q has an invalid input %q", m.ID, input)
			}
			if seenInput[input] {
				return fmt.Errorf("model %q has a duplicate input", m.ID)
			}
			seenInput[input] = true
		}
		if m.PrevID != "" {
			if prev[m.PrevID] {
				return fmt.Errorf("two models were loaded as %q", m.PrevID)
			}
			prev[m.PrevID] = true
		}
		for level := range m.ThinkingLevelMap {
			if !slices.Contains(thinkingLevels, level) {
				return fmt.Errorf("model %q: %q is not a thinking level", m.ID, level)
			}
		}
		models = append(models, m)
	}
	dir, err := agentDir()
	if err != nil {
		return err
	}
	return withModelsLock(dir, func(path string) error {
		return saveProvider(path, in, models)
	})
}

// withModelsLock runs a read-modify-write of models.json under its lock.
// Two saves at once would otherwise both read the old file and one would
// lose its change.
func withModelsLock(dir string, fn func(path string) error) error {
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return fmt.Errorf("create config directory: %w", err)
	}
	path := filepath.Join(dir, "models.json")
	return atomicfile.WithLock(path, func() error { return fn(path) })
}

// saveProvider changes only what the page changed: a field whose value
// equals the loaded view is left as written, so an unchanged save writes
// nothing and odd values pi accepts (128000.5, "reasoning": false) stay.
func saveProvider(path string, in ProviderInput, models []ProviderModel) error {
	root, data, err := readModels(path)
	if err != nil {
		return err
	}
	rawProviders, ok := root["providers"]
	if !ok {
		rawProviders = map[string]any{}
		root["providers"] = rawProviders
	}
	providers, ok := rawProviders.(map[string]any)
	if !ok {
		return errors.New("models.json has an unexpected providers shape; edit it by hand")
	}
	entry, _ := providers[in.ID].(map[string]any)
	if in.Create && entry != nil {
		return fmt.Errorf("provider %q already exists", in.ID)
	}
	if !in.Create && (entry == nil || entryHash(entry) != in.EntryHash) {
		return ErrProviderChanged
	}
	if entry == nil {
		if in.BaseURL == "" || len(models) == 0 {
			return errors.New("a new provider needs a base URL and at least one model")
		}
		entry = map[string]any{}
	}
	setChanged(entry, "name", in.Name)
	setChanged(entry, "api", in.API)
	setChanged(entry, "baseUrl", in.BaseURL)
	if in.APIKey != "" {
		entry["apiKey"] = in.APIKey
	}
	if in.ClearKey {
		delete(entry, "apiKey")
	}
	if err := applyModels(entry, models); err != nil {
		return err
	}
	providers[in.ID] = entry
	root["providers"] = providers
	return writeModels(path, data, root)
}

// setChanged sets or deletes key unless value equals what the page was shown.
func setChanged(entry map[string]any, key, value string) {
	if strings.TrimSpace(stringValue(entry[key])) != value {
		setOrDelete(entry, key, value)
	}
}

// applyModels makes the provider's models list follow models. A model with a
// PrevID edits the file entry loaded under that id, so a rename keeps its
// other fields; a model without one takes the entry with its id when no other
// model claimed it, and otherwise starts empty.
func applyModels(entry map[string]any, models []ProviderModel) error {
	var oldList []map[string]any
	if raw, exists := entry["models"]; exists {
		list, ok := raw.([]any)
		if !ok {
			return errors.New("models.json has an unexpected models shape; edit it by hand")
		}
		for _, item := range list {
			m, ok := item.(map[string]any)
			if !ok {
				return errors.New("models.json has an unexpected model entry; edit it by hand")
			}
			if id, ok := m["id"].(string); !ok || id == "" {
				return errors.New("models.json has a model without a string id; edit it by hand")
			}
			oldList = append(oldList, m)
		}
	}
	if len(models) == 0 {
		if len(oldList) > 0 {
			delete(entry, "models")
		}
		return nil
	}
	byID := make(map[string]map[string]any, len(oldList))
	for _, m := range oldList {
		byID[m["id"].(string)] = m
	}
	claimed := map[string]bool{}
	sources := make([]map[string]any, len(models))
	for i, m := range models {
		if m.PrevID == "" {
			continue
		}
		if byID[m.PrevID] == nil {
			return fmt.Errorf("model %q: %q is not in models.json; reload the provider", m.ID, m.PrevID)
		}
		sources[i] = byID[m.PrevID]
		claimed[m.PrevID] = true
	}
	for i, m := range models {
		if m.PrevID == "" && byID[m.ID] != nil && !claimed[m.ID] {
			sources[i] = byID[m.ID]
			claimed[m.ID] = true
		}
	}
	next := make([]any, 0, len(models))
	for i, m := range models {
		model := sources[i]
		if model == nil {
			model = map[string]any{}
		}
		if err := editModel(model, m); err != nil {
			return err
		}
		next = append(next, model)
	}
	entry["models"] = next
	return nil
}

// maxModelText bounds an edited model id or name, in bytes.
const maxModelText = 200

// editModel writes the fields of m that differ from model's view. Like every
// edited value, an id or name is checked only when it changed, so a long one
// already in the file does not block saving other models.
func editModel(model map[string]any, m ProviderModel) error {
	view := modelView(model)
	if strings.TrimSpace(view.ID) != m.ID {
		if len(m.ID) > maxModelText {
			return fmt.Errorf("model %q has a long id or name", m.ID)
		}
		model["id"] = m.ID
	}
	if strings.TrimSpace(view.Name) != m.Name {
		if len(m.Name) > maxModelText {
			return fmt.Errorf("model %q has a long id or name", m.ID)
		}
		setOrDelete(model, "name", m.Name)
	}
	setCount(model, "contextWindow", view.ContextWindow, m.ContextWindow)
	setCount(model, "maxTokens", view.MaxTokens, m.MaxTokens)
	if view.Reasoning != m.Reasoning {
		if m.Reasoning {
			model["reasoning"] = true
		} else {
			delete(model, "reasoning")
		}
	}
	if !slices.Equal(view.Input, m.Input) {
		if len(m.Input) == 0 {
			delete(model, "input")
		} else {
			model["input"] = m.Input
		}
	}
	return editLevels(model, m.ID, view.ThinkingLevelMap, m.ThinkingLevelMap)
}

func setCount(model map[string]any, key string, was, value int) {
	switch {
	case was == value:
	case value > 0:
		model[key] = value
	default:
		delete(model, key)
	}
}

// maxEffortBytes bounds a thinking level's provider value. Real values are
// short words such as "high" or "reasoning_high".
const maxEffortBytes = 100

// editLevels writes the thinking levels whose value differs from the loaded
// view. Other levels, unknown keys, and a value the view could not show stay
// as written. A map left empty is removed. Reasoning being off does not
// remove it: pi ignores the map then, and the user may turn reasoning back on.
func editLevels(model map[string]any, id string, was, next map[string]*string) error {
	var raw map[string]any
	for _, level := range thinkingLevels {
		before, had := was[level]
		after, has := next[level]
		if had == has && (!has || equalEffort(before, after)) {
			continue
		}
		var value any
		if has && after != nil {
			effort := strings.TrimSpace(*after)
			if err := validEffort(effort); err != nil {
				return fmt.Errorf("model %q: the effort for %q %v", id, level, err)
			}
			value = effort
		}
		if raw == nil {
			current, present := model["thinkingLevelMap"]
			raw, _ = current.(map[string]any)
			if present && raw == nil {
				return fmt.Errorf("model %q: thinkingLevelMap in models.json is not an object; edit it by hand", id)
			}
			if raw == nil {
				raw = map[string]any{}
			}
		}
		if has {
			raw[level] = value
		} else {
			delete(raw, level)
		}
	}
	switch {
	case raw == nil:
	case len(raw) == 0:
		delete(model, "thinkingLevelMap")
	default:
		model["thinkingLevelMap"] = raw
	}
	return nil
}

func equalEffort(a, b *string) bool {
	if a == nil || b == nil {
		return a == b
	}
	return *a == *b
}

func validEffort(effort string) error {
	switch {
	case effort == "":
		return errors.New("is empty")
	case len(effort) > maxEffortBytes:
		return fmt.Errorf("is longer than %d bytes", maxEffortBytes)
	case strings.ContainsFunc(effort, unicode.IsControl):
		return errors.New("has a control character")
	}
	return nil
}

// modelView reads one models.json model entry the way the page shows it.
// A negative count reads as unset, as pi refuses it.
func modelView(m map[string]any) ConfiguredModel {
	return ConfiguredModel{
		ProviderModel: ProviderModel{
			ID:               stringValue(m["id"]),
			Name:             stringValue(m["name"]),
			ContextWindow:    max(intValue(m["contextWindow"]), 0),
			MaxTokens:        max(intValue(m["maxTokens"]), 0),
			Reasoning:        m["reasoning"] == true,
			Input:            inputView(m["input"]),
			ThinkingLevelMap: levelView(m["thinkingLevelMap"]),
		},
		SamplingParams:                rawJSON(m["samplingParams"]),
		SamplingParamsByThinkingLevel: rawJSON(m["samplingParamsByThinkingLevel"]),
	}
}

// inputView keeps the input values pi accepts. Another shape is shown as
// unset and left as written unless the user edits the field.
func inputView(value any) []string {
	list, ok := value.([]any)
	if !ok {
		return nil
	}
	var out []string
	for _, entry := range list {
		name, ok := entry.(string)
		if !ok || (name != "text" && name != "image") {
			return nil
		}
		if !slices.Contains(out, name) {
			out = append(out, name)
		}
	}
	return out
}

// levelView keeps the seven thinking levels whose value is a string or null.
// Another value (a number, say) is shown as the default and left as written.
func levelView(value any) map[string]*string {
	raw, _ := value.(map[string]any)
	var out map[string]*string
	for _, level := range thinkingLevels {
		item, ok := raw[level]
		if !ok {
			continue
		}
		var effort *string
		switch v := item.(type) {
		case nil:
		case string:
			effort = &v
		default:
			continue
		}
		if out == nil {
			out = map[string]*string{}
		}
		out[level] = effort
	}
	return out
}

func rawJSON(value any) json.RawMessage {
	if value == nil {
		return nil
	}
	data, err := json.Marshal(value)
	if err != nil {
		return nil
	}
	return data
}

// entryHash identifies a provider entry as read from models.json. The stored
// API key is left out, so the hash the page holds says nothing about it; a
// save that types no key keeps whatever key the file has.
func entryHash(entry map[string]any) string {
	view := make(map[string]any, len(entry))
	for k, v := range entry {
		if k != "apiKey" {
			view[k] = v
		}
	}
	data, err := json.Marshal(view)
	if err != nil {
		return ""
	}
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:])
}

// RemoveProvider deletes a provider from models.json.
func (s *Service) RemoveProvider(id string) error {
	id = strings.TrimSpace(id)
	if !validProviderID(id) {
		return fmt.Errorf("invalid provider id %q", id)
	}
	dir, err := agentDir()
	if err != nil {
		return err
	}
	return withModelsLock(dir, func(path string) error {
		root, data, err := readModels(path)
		if err != nil {
			return err
		}
		raw, ok := root["providers"]
		if !ok {
			return nil
		}
		providers, ok := raw.(map[string]any)
		if !ok {
			return errors.New("models.json has an unexpected providers shape; edit it by hand")
		}
		delete(providers, id)
		return writeModels(path, data, root)
	})
}

// AddPath adds a skill or extension path to pi's user settings.
func (s *Service) AddPath(kind, path string) error {
	key, err := resourceKey(kind)
	if err != nil {
		return err
	}
	path = strings.TrimSpace(path)
	if path == "" || len(path) > 4096 || strings.ContainsAny(path, "\r\n") {
		return errors.New("invalid path")
	}
	return s.updateSettings(func(root map[string]any) error {
		list := resourcePaths(root, key)
		for _, item := range list {
			if item == path {
				return nil
			}
		}
		setResourcePaths(root, key, append(append([]string{}, list...), path))
		return nil
	})
}

// RemovePath removes a configured skill or extension path from user settings.
func (s *Service) RemovePath(kind, path string) error {
	key, err := resourceKey(kind)
	if err != nil {
		return err
	}
	path = strings.TrimSpace(path)
	if len(path) > 4096 {
		return errors.New("invalid path")
	}
	return s.updateSettings(func(root map[string]any) error {
		list := resourcePaths(root, key)
		next := make([]string, 0, len(list))
		for _, item := range list {
			if item != path {
				next = append(next, item)
			}
		}
		setResourcePaths(root, key, next)
		return nil
	})
}

// AddPackage adds a package source to pi's user settings.
func (s *Service) AddPackage(source string) error {
	source = strings.TrimSpace(source)
	if source == "" || len(source) > 1024 || strings.ContainsAny(source, "\r\n") {
		return errors.New("invalid package source")
	}
	return s.updateSettings(func(root map[string]any) error {
		list := packageEntries(root["packages"])
		for _, item := range list {
			if packageSource(item) == source {
				return nil
			}
		}
		root["packages"] = append(list, source)
		return nil
	})
}

// RemovePackage removes a package source from pi's user settings.
func (s *Service) RemovePackage(source string) error {
	source = strings.TrimSpace(source)
	return s.updateSettings(func(root map[string]any) error {
		list := packageEntries(root["packages"])
		next := make([]any, 0, len(list))
		for _, item := range list {
			if packageSource(item) != source {
				next = append(next, item)
			}
		}
		if len(next) == 0 {
			delete(root, "packages")
		} else {
			root["packages"] = next
		}
		return nil
	})
}

func (s *Service) updateSettings(fn func(map[string]any) error) error {
	return s.editSettings(true, fn)
}

// editSettings runs a read-modify-write of pi's settings.json under its
// lock. Without create, a missing file that fn leaves empty is not written.
func (s *Service) editSettings(create bool, fn func(map[string]any) error) error {
	dir, err := agentDir()
	if err != nil {
		return err
	}
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return fmt.Errorf("create config directory: %w", err)
	}
	path := filepath.Join(dir, "settings.json")
	// pi takes the same "<path>.lock", so a concurrent pi write waits for
	// brandy instead of losing a change.
	return atomicfile.WithLock(path, func() error {
		root, exists, err := readObjectStrict(path)
		if err != nil {
			return err
		}
		if err := fn(root); err != nil {
			return err
		}
		if !create && !exists && len(root) == 0 {
			return nil
		}
		return writeObject(path, root)
	})
}

func resourcePaths(root map[string]any, key string) []string {
	switch value := root[key].(type) {
	case []any:
		return stringList(value)
	case map[string]any:
		if key == "skills" {
			return stringList(value["customDirectories"])
		}
	}
	return nil
}

func setResourcePaths(root map[string]any, key string, paths []string) {
	var list any
	if len(paths) > 0 {
		items := make([]any, 0, len(paths))
		for _, path := range paths {
			items = append(items, path)
		}
		list = items
	}
	if key == "skills" {
		if object, ok := root[key].(map[string]any); ok {
			if list == nil {
				delete(object, "customDirectories")
			} else {
				object["customDirectories"] = list
			}
			root[key] = object
			return
		}
	}
	if list == nil {
		delete(root, key)
	} else {
		root[key] = list
	}
}

func resourceKey(kind string) (string, error) {
	switch kind {
	case "skills":
		return "skills", nil
	case "extensions":
		return "extensions", nil
	}
	return "", fmt.Errorf("unknown resource kind %q", kind)
}

func defaultsFrom(root map[string]any) Defaults {
	return Defaults{
		Provider: stringValue(root["defaultProvider"]),
		Model:    stringValue(root["defaultModel"]),
		Thinking: stringValue(root["defaultThinkingLevel"]),
	}
}

func providersFrom(path string, warnings []string) ([]Provider, []string) {
	root, _, warn := readModels(path)
	if warn != nil {
		warnings = append(warnings, fmt.Sprintf("models.json: %v", warn))
	}
	raw, _ := root["providers"].(map[string]any)
	out := make([]Provider, 0, len(raw))
	for id, value := range raw {
		entry, _ := value.(map[string]any)
		if entry == nil {
			continue
		}
		p := Provider{
			ID:        id,
			Name:      stringValue(entry["name"]),
			API:       stringValue(entry["api"]),
			BaseURL:   stringValue(entry["baseUrl"]),
			APIKeySet: stringValue(entry["apiKey"]) != "",
			APIKeyEnv: strings.HasPrefix(stringValue(entry["apiKey"]), "$"),
			EntryHash: entryHash(entry),
		}
		if list, ok := entry["models"].([]any); ok {
			for _, item := range list {
				m, _ := item.(map[string]any)
				if m == nil {
					continue
				}
				model := modelView(m)
				if model.ID == "" {
					continue
				}
				model.PrevID = model.ID
				p.Models = append(p.Models, model)
			}
		}
		out = append(out, p)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].ID < out[j].ID })
	return out, warnings
}

type sourceDir struct {
	path    string
	source  string
	active  bool
	ref     string
	project bool
}

// userRef is the removable user settings entry behind dir. Discovered folders
// and project entries have none.
func (d sourceDir) userRef() string {
	if d.project {
		return ""
	}
	return d.ref
}

func discoverSkills(user, project map[string]any, agentDir, ws string, trusted bool) []Resource {
	dirs := []sourceDir{{path: filepath.Join(agentDir, "skills"), source: "user", active: true}}
	if home, err := os.UserHomeDir(); err == nil {
		dirs = append(dirs, sourceDir{path: filepath.Join(home, ".agents", "skills"), source: "agents", active: true})
	}
	var unresolved []Resource
	if ws != "" {
		if trusted {
			dirs = append(dirs, sourceDir{path: filepath.Join(ws, ".pi", "skills"), source: "project", active: true, project: true})
			for current := ws; ; current = filepath.Dir(current) {
				dirs = append(dirs, sourceDir{path: filepath.Join(current, ".agents", "skills"), source: "project", active: true, project: true})
				if _, err := os.Stat(filepath.Join(current, ".git")); err == nil {
					break
				}
				parent := filepath.Dir(current)
				if parent == current {
					break
				}
			}
		} else {
			unresolved = configuredEntries(project, "skills", filepath.Join(ws, ".pi"))
		}
	}
	dirs = append(dirs, configuredDirs(user, "skills", agentDir, "configured", true, false)...)
	if ws != "" && trusted {
		dirs = append(dirs, configuredDirs(project, "skills", filepath.Join(ws, ".pi"), "configured", true, true)...)
	}
	out := skillsIn(dirs)
	return append(out, unresolved...)
}

func discoverExtensions(user, project map[string]any, agentDir, ws string, trusted bool) []Resource {
	dirs := []sourceDir{{path: filepath.Join(agentDir, "extensions"), source: "user", active: true}}
	var unresolved []Resource
	if ws != "" {
		if trusted {
			dirs = append(dirs, sourceDir{path: filepath.Join(ws, ".pi", "extensions"), source: "project", active: true, project: true})
		} else {
			unresolved = configuredEntries(project, "extensions", filepath.Join(ws, ".pi"))
		}
	}
	dirs = append(dirs, configuredDirs(user, "extensions", agentDir, "configured", true, false)...)
	if ws != "" && trusted {
		dirs = append(dirs, configuredDirs(project, "extensions", filepath.Join(ws, ".pi"), "configured", true, true)...)
	}
	out := extensionsIn(dirs)
	return append(out, unresolved...)
}

// shortcut: 500 entries bounds project-controlled lists; raise it if a real
// configuration grows beyond that.
func configuredDirs(root map[string]any, key, base, source string, active, project bool) []sourceDir {
	var out []sourceDir
	for _, raw := range resourcePaths(root, key) {
		if len(out) >= 500 {
			break
		}
		if key == "extensions" && skipExtensionEntry(raw) {
			continue
		}
		path := resolvePath(base, raw)
		if path == "" {
			continue
		}
		out = append(out, sourceDir{path: path, source: source, active: active, ref: raw, project: project})
	}
	return out
}

// configuredEntries lists project paths without resolving, stat, or walking
// them before the project is trusted. Removing is disabled because the entry
// belongs to the project, not the user's settings.
func configuredEntries(root map[string]any, key, base string) []Resource {
	var out []Resource
	for _, raw := range resourcePaths(root, key) {
		if len(out) >= 500 {
			break
		}
		if key == "extensions" && skipExtensionEntry(raw) {
			continue
		}
		path := resolvePath(base, raw)
		if path == "" {
			continue
		}
		out = append(out, Resource{
			Name:    filepath.Base(path),
			Path:    path,
			Source:  "configured",
			Project: true,
			Ref:     raw,
		})
	}
	return out
}

func skipExtensionEntry(raw string) bool {
	raw = strings.TrimSpace(raw)
	return strings.HasPrefix(raw, "builtin:") ||
		strings.HasPrefix(raw, "!") ||
		strings.HasPrefix(raw, "+") ||
		strings.HasPrefix(raw, "-")
}

func resolvePath(base, path string) string {
	path = strings.TrimSpace(path)
	if path == "" {
		return ""
	}
	if path == "~" {
		home, err := os.UserHomeDir()
		if err != nil {
			return ""
		}
		return home
	}
	if strings.HasPrefix(path, "~/") {
		home, err := os.UserHomeDir()
		if err != nil {
			return ""
		}
		return filepath.Join(home, path[2:])
	}
	if filepath.IsAbs(path) {
		return filepath.Clean(path)
	}
	return filepath.Join(base, path)
}

func skillsIn(dirs []sourceDir) []Resource {
	r := newRowSet()
	for _, dir := range dirs {
		if len(r.out) >= 1000 {
			break
		}
		claim := r.claim(dir)
		for _, skillPath := range skillFiles(dir.path) {
			key := filepath.Clean(skillPath)
			if i, ok := r.seen[key]; ok {
				claim.hit(i, key)
				continue
			}
			skillFile := filepath.Join(skillPath, "SKILL.md")
			if info, err := os.Stat(skillPath); err == nil && !info.IsDir() {
				skillFile = skillPath
			}
			name, description := readSkill(skillFile)
			if description == "" {
				continue
			}
			if name == "" {
				name = strings.TrimSuffix(filepath.Base(skillPath), filepath.Ext(skillPath))
			}
			claim.add(Resource{
				Name:        name,
				Description: description,
				Path:        skillPath,
				Active:      dir.active,
			})
		}
		claim.done()
	}
	return r.finish()
}

// rowSet lists resources once per path. A declaration of a listed path does
// not add a second row; it attaches to the row it names exactly.
type rowSet struct {
	out    []Resource
	seen   map[string]int
	exact  map[int]bool // the row's UserRef names exactly that row
	claims []*dirClaim
}

// dirClaim tracks the rows one source directory produced or found listed.
type dirClaim struct {
	set      *rowSet
	dir      sourceDir
	added    int
	hits     []int
	rows     []int
	attached bool
}

func newRowSet() *rowSet {
	return &rowSet{seen: map[string]int{}, exact: map[int]bool{}}
}

func (r *rowSet) claim(dir sourceDir) *dirClaim {
	c := &dirClaim{set: r, dir: dir}
	r.claims = append(r.claims, c)
	return c
}

// declares reports whether dir names exactly the resource listed at key. A
// SKILL.md file names its skill folder.
func declares(dir sourceDir, key string) bool {
	path := filepath.Clean(dir.path)
	return path == key || (filepath.Base(path) == "SKILL.md" && filepath.Dir(path) == key)
}

func (c *dirClaim) add(res Resource) {
	r := c.set
	key := filepath.Clean(res.Path)
	i := len(r.out)
	res.Source = c.dir.source
	res.Project = c.dir.project
	res.Ref = c.dir.ref
	res.UserRef = c.dir.userRef()
	r.seen[key] = i
	if res.UserRef != "" && declares(c.dir, key) {
		r.exact[i] = true
	}
	r.out = append(r.out, res)
	c.added++
	c.rows = append(c.rows, i)
}

// hit records that the directory found an already listed row. A user
// declaration that names exactly that row becomes its UserRef, replacing a
// folder declaration the row inherited.
func (c *dirClaim) hit(i int, key string) {
	r := c.set
	c.hits = append(c.hits, i)
	c.rows = append(c.rows, i)
	ref := c.dir.userRef()
	if ref == "" || !declares(c.dir, key) || r.exact[i] {
		return
	}
	r.out[i].UserRef = ref
	r.out[i].StillDiscovered = true
	r.exact[i] = true
	c.attached = true
}

// done adds the folder row for a declaration that produced no row of its own.
// When its resources were already listed, the row is active like them and
// removing it keeps them loaded.
func (c *dirClaim) done() {
	if c.added == 0 && !c.attached && c.dir.ref != "" {
		c.folderRow(len(c.hits) > 0)
	}
}

func (c *dirClaim) folderRow(still bool) {
	r := c.set
	key := filepath.Clean(c.dir.path)
	if _, ok := r.seen[key]; ok {
		return
	}
	active := false
	for _, i := range c.rows {
		active = active || r.out[i].Active
	}
	rows := c.rows
	c.add(Resource{Name: filepath.Base(c.dir.path), Path: c.dir.path, Active: active})
	c.rows = rows
	r.out[len(r.out)-1].StillDiscovered = still && c.dir.userRef() != ""
}

// finish gives a folder declaration whose rows were all claimed by exact
// declarations its own row, then sorts the list.
func (r *rowSet) finish() []Resource {
	for _, c := range r.claims {
		ref := c.dir.userRef()
		if ref == "" || len(c.rows) == 0 {
			continue
		}
		owned := false
		for _, row := range r.out {
			if row.UserRef == ref {
				owned = true
				break
			}
		}
		if !owned {
			c.folderRow(true)
		}
	}
	out := r.out
	sort.Slice(out, func(i, j int) bool {
		if out[i].Source != out[j].Source {
			return out[i].Source < out[j].Source
		}
		return out[i].Name < out[j].Name
	})
	return out
}

// shortcut: skill walks cap depth, visited roots, and rows; raise them if a
// real configuration exceeds these bounds.
func skillFiles(root string) []string {
	info, err := os.Stat(root)
	if err != nil {
		return nil
	}
	if !info.IsDir() {
		if filepath.Base(root) == "SKILL.md" {
			return []string{filepath.Dir(root)}
		}
		if strings.EqualFold(filepath.Ext(root), ".md") {
			return []string{root}
		}
		return nil
	}
	var out []string
	visited := map[string]bool{}
	var walk func(path string, depth int)
	walk = func(path string, depth int) {
		if depth > 8 || len(out) >= 500 {
			return
		}
		real, err := filepath.EvalSymlinks(path)
		if err != nil {
			real = path
		}
		if visited[real] {
			return
		}
		visited[real] = true
		info, err := os.Stat(path)
		if err != nil || !info.IsDir() {
			return
		}
		if _, err := os.Stat(filepath.Join(path, "SKILL.md")); err == nil {
			out = append(out, path)
			return
		}
		entries, err := os.ReadDir(path)
		if err != nil {
			return
		}
		for _, entry := range entries {
			if len(out) >= 500 {
				return
			}
			name := entry.Name()
			child := filepath.Join(path, name)
			if entry.IsDir() || entry.Type()&os.ModeSymlink != 0 {
				switch name {
				case "node_modules", ".git", "scripts", "references", "assets":
					continue
				}
				if entry.Type()&os.ModeSymlink != 0 {
					target, err := os.Stat(child)
					if err == nil && !target.IsDir() {
						if depth == 0 && strings.EqualFold(filepath.Ext(name), ".md") {
							out = append(out, child)
						}
						continue
					}
				}
				walk(child, depth+1)
				continue
			}
			if depth == 0 && strings.EqualFold(filepath.Ext(name), ".md") {
				out = append(out, child)
			}
		}
	}
	walk(root, 0)
	return out
}

func readSkill(path string) (string, string) {
	file, err := os.Open(path)
	if err != nil {
		return "", ""
	}
	defer file.Close()
	buf := make([]byte, 32*1024)
	n, _ := file.Read(buf)
	text := strings.TrimPrefix(strings.ReplaceAll(string(buf[:n]), "\r\n", "\n"), "\ufeff")
	lines := strings.Split(text, "\n")
	if len(lines) < 3 || strings.TrimSpace(lines[0]) != "---" {
		return "", ""
	}
	var name, description string
	for i := 1; i < len(lines); i++ {
		line := lines[i]
		if strings.TrimSpace(line) == "---" {
			break
		}
		key, value, ok := strings.Cut(line, ":")
		if !ok {
			continue
		}
		key = strings.TrimSpace(key)
		value = strings.TrimSpace(value)
		if strings.HasPrefix(value, ">") || strings.HasPrefix(value, "|") {
			var parts []string
			for i+1 < len(lines) && (strings.HasPrefix(lines[i+1], " ") || strings.HasPrefix(lines[i+1], "\t")) {
				i++
				parts = append(parts, strings.TrimSpace(lines[i]))
			}
			value = strings.Join(parts, " ")
		}
		value = strings.Trim(value, `"'`)
		switch key {
		case "name":
			name = value
		case "description":
			description = value
		}
	}
	if len([]rune(description)) > 280 {
		description = string([]rune(description)[:279]) + "…"
	}
	return name, description
}

func extensionsIn(dirs []sourceDir) []Resource {
	r := newRowSet()
	for _, dir := range dirs {
		claim := r.claim(dir)
		add := func(path, name string, active bool) {
			key := filepath.Clean(path)
			if i, ok := r.seen[key]; ok {
				claim.hit(i, key)
				return
			}
			if len(r.out) >= 2000 {
				return
			}
			claim.add(Resource{Name: name, Path: path, Active: active})
		}
		info, err := os.Stat(dir.path)
		if err != nil {
			if dir.ref != "" {
				add(dir.path, filepath.Base(dir.path), false)
			}
			continue
		}
		if !info.IsDir() {
			valid := isExtensionFile(info.Name())
			if dir.ref == "" && !valid {
				continue
			}
			add(dir.path, strings.TrimSuffix(filepath.Base(dir.path), filepath.Ext(dir.path)), dir.active && valid)
			continue
		}
		if dir.ref != "" && isExtensionDir(dir.path) {
			add(dir.path, filepath.Base(dir.path), dir.active)
			continue
		}
		entries, err := os.ReadDir(dir.path)
		if err != nil {
			if dir.ref != "" {
				add(dir.path, filepath.Base(dir.path), false)
			}
			continue
		}
		for _, entry := range entries {
			if strings.HasPrefix(entry.Name(), ".") || claim.added >= 500 {
				continue
			}
			path := filepath.Join(dir.path, entry.Name())
			name := strings.TrimSuffix(entry.Name(), filepath.Ext(entry.Name()))
			if entry.IsDir() {
				valid := isExtensionDir(path)
				if dir.ref == "" && !valid {
					continue
				}
				add(path, entry.Name(), dir.active && valid)
				continue
			}
			valid := isExtensionFile(entry.Name())
			if dir.ref == "" && !valid {
				continue
			}
			add(path, name, dir.active && valid)
		}
		claim.done()
	}
	return r.finish()
}

func isExtensionDir(path string) bool {
	for _, name := range []string{"index.ts", "index.js"} {
		if info, err := os.Stat(filepath.Join(path, name)); err == nil && !info.IsDir() {
			return true
		}
	}
	data, exists, err := jsonx.ReadFile(filepath.Join(path, "package.json"), 1<<20)
	if err != nil || !exists {
		return false
	}
	var manifest struct {
		Pi struct {
			Extensions any `json:"extensions"`
		} `json:"pi"`
	}
	if json.Unmarshal(data, &manifest) != nil {
		return false
	}
	return manifest.Pi.Extensions != nil
}

func isExtensionFile(name string) bool {
	switch strings.ToLower(filepath.Ext(name)) {
	case ".ts", ".js":
		return true
	}
	return false
}

func packagesFrom(user, project map[string]any, trusted bool) []Package {
	var out []Package
	for _, item := range packageEntries(user["packages"]) {
		if len(out) >= 500 {
			break
		}
		if source := packageSource(item); source != "" {
			out = append(out, Package{Source: source, Active: true})
		}
	}
	for _, item := range packageEntries(project["packages"]) {
		if len(out) >= 1000 {
			break
		}
		if source := packageSource(item); source != "" {
			out = append(out, Package{Source: source, Project: true, Active: trusted})
		}
	}
	return out
}

func packageEntries(value any) []any {
	if list, ok := value.([]any); ok {
		return list
	}
	return nil
}

func packageSource(value any) string {
	switch item := value.(type) {
	case string:
		return item
	case map[string]any:
		return stringValue(item["source"])
	}
	return ""
}

func parseModels(output string) []AvailableModel {
	models, _ := parseModelTable(output)
	return models
}

// parseModelTable reads the table of `pi --list-models`. header reports
// whether the output had the table's header line.
func parseModelTable(output string) (out []AvailableModel, header bool) {
	for _, line := range strings.Split(output, "\n") {
		fields := strings.Fields(line)
		if len(fields) >= 2 && fields[0] == "provider" && fields[1] == "model" {
			header = true
			continue
		}
		if !header || len(fields) < 2 {
			continue
		}
		m := AvailableModel{Provider: fields[0], ID: fields[1]}
		if len(fields) > 2 {
			m.Context = fields[2]
		}
		out = append(out, m)
	}
	return out, header
}

func fingerprint(snap Snapshot) string {
	var b strings.Builder
	fmt.Fprintf(&b, "defaults|%s|%s|%s\n", snap.Defaults.Provider, snap.Defaults.Model, snap.Defaults.Thinking)
	for _, provider := range snap.Providers {
		fmt.Fprintf(&b, "provider|%s|%s|%s|%t", provider.ID, provider.API, provider.BaseURL, provider.APIKeySet)
		// The ids are sorted, so the hash does not depend on the file order
		// the page shows.
		ids := make([]string, 0, len(provider.Models))
		for _, model := range provider.Models {
			ids = append(ids, model.ID)
		}
		sort.Strings(ids)
		for _, id := range ids {
			fmt.Fprintf(&b, "|%s", id)
		}
		b.WriteByte('\n')
	}
	for _, list := range [][]Resource{snap.Skills, snap.Extensions} {
		for _, resource := range list {
			if resource.Project {
				continue
			}
			fmt.Fprintf(&b, "resource|%s\n", resource.Path)
		}
	}
	for _, pkg := range snap.Packages {
		if !pkg.Project {
			fmt.Fprintf(&b, "package|%s\n", pkg.Source)
		}
	}
	for _, server := range snap.UserMCP {
		fmt.Fprintf(&b, "mcp|%s|%t|%s|%s|%s|%s\n",
			server.Name, server.Enabled, server.Kind, server.URL, server.Command, strings.Join(server.Args, "\x00"))
	}
	sum := sha256.Sum256([]byte(b.String()))
	return hex.EncodeToString(sum[:])
}

// thinkingLevels are pi's thinking levels, lowest first.
var thinkingLevels = []string{"off", "minimal", "low", "medium", "high", "xhigh", "max"}

func validThinking(level string) bool {
	return level == "" || slices.Contains(thinkingLevels, level)
}

func validProviderID(id string) bool {
	if id == "" || len(id) > 80 {
		return false
	}
	for _, r := range id {
		if r <= ' ' || r == 0x7f {
			return false
		}
	}
	return true
}

func setOrDelete(root map[string]any, key, value string) {
	if value == "" {
		delete(root, key)
		return
	}
	root[key] = value
}

func stringValue(value any) string {
	text, _ := value.(string)
	return text
}

func intValue(value any) int {
	switch n := value.(type) {
	case json.Number:
		// Integers keep full precision; 1e5 or 128000.0 still read as counts.
		if i, err := n.Int64(); err == nil {
			return int(i)
		}
		if f, err := n.Float64(); err == nil {
			return int(f)
		}
	case int:
		return n
	}
	return 0
}

func stringList(value any) []string {
	list, ok := value.([]any)
	if !ok {
		return nil
	}
	out := make([]string, 0, len(list))
	for _, item := range list {
		if text, ok := item.(string); ok {
			out = append(out, text)
		}
	}
	return out
}

// readModels reads models.json with brandy's pi-compatible reader: `//` line
// comments and trailing commas are accepted, as pi's model loader accepts
// them. It also returns the file's bytes, which writeModels edits in place.
// A missing, empty, or whitespace-only file is an empty object.
func readModels(path string) (map[string]any, []byte, error) {
	data, _, err := jsonx.ReadFile(path, 4<<20)
	if err != nil {
		return map[string]any{}, nil, fmt.Errorf("read %s: %w", filepath.Base(path), err)
	}
	root, err := decodeModels(data)
	if err != nil {
		return map[string]any{}, data, fmt.Errorf("parse %s: %w", filepath.Base(path), err)
	}
	return root, data, nil
}

func decodeModels(data []byte) (map[string]any, error) {
	if len(bytes.TrimSpace(data)) == 0 {
		return map[string]any{}, nil
	}
	clean, _ := jsonx.StripJSONC(data)
	return parseObject(clean)
}

// writeModels saves root, the edited view of data, by editing data in place
// (ADR-027): comments, trailing commas, key order, and layout outside the
// changed values stay as written. The result must read back as root through
// the same reader, or nothing is written. No change means no write.
func writeModels(path string, data []byte, root map[string]any) error {
	old, err := decodeModels(data)
	if err != nil {
		return fmt.Errorf("parse %s: %w", filepath.Base(path), err)
	}
	next, err := normaliseObject(root)
	if err != nil {
		return fmt.Errorf("encode %s: %w", filepath.Base(path), err)
	}
	ops := jsonx.Patch(old, next)
	if len(ops) == 0 {
		return nil
	}
	out, err := jsonx.ApplyPatch(data, ops)
	if err != nil {
		return fmt.Errorf("edit %s: %w; edit it by hand", filepath.Base(path), err)
	}
	if got, err := decodeModels(out); err != nil || !reflect.DeepEqual(got, next) {
		return fmt.Errorf("edit %s: the edited file does not read back as intended; edit it by hand", filepath.Base(path))
	}
	return writeConfigBytes(path, out)
}

// normaliseObject gives root the types a decode produces, so numbers are
// json.Number and compare by text with the file's numbers.
func normaliseObject(root map[string]any) (map[string]any, error) {
	data, err := json.Marshal(root)
	if err != nil {
		return nil, err
	}
	return parseObject(data)
}

// readObject reads a JSON object. A missing file is an empty object.
func readObject(path string) (map[string]any, error) {
	root, _, err := readObjectStrict(path)
	return root, err
}

// readProjectObject reads a project-controlled JSON object. The file must be
// missing or a regular file.
func readProjectObject(path string) (map[string]any, error) {
	root, _, err := decodeObject(path, jsonx.ReadRegularFile)
	return root, err
}

// readObjectStrict also reports whether the file existed. Parse errors must
// stop writes: replacing a file brandy cannot understand would lose settings.
func readObjectStrict(path string) (map[string]any, bool, error) {
	return decodeObject(path, jsonx.ReadFile)
}

func decodeObject(path string, read func(string, int64) ([]byte, bool, error)) (map[string]any, bool, error) {
	data, exists, err := read(path, 4<<20)
	if err != nil {
		return map[string]any{}, exists, fmt.Errorf("read %s: %w", filepath.Base(path), err)
	}
	if !exists {
		return map[string]any{}, false, nil
	}
	root, err := parseObject(data)
	if err != nil {
		return map[string]any{}, true, fmt.Errorf("parse %s: %w", filepath.Base(path), err)
	}
	return root, true, nil
}

// parseObject parses one JSON object and keeps numbers as json.Number, so a
// rewrite emits every number brandy did not edit with its original text.
func parseObject(data []byte) (map[string]any, error) {
	dec := json.NewDecoder(bytes.NewReader(data))
	dec.UseNumber()
	var root map[string]any
	if err := dec.Decode(&root); err != nil {
		if errors.Is(err, io.EOF) {
			return nil, io.ErrUnexpectedEOF
		}
		return nil, err
	}
	var extra json.RawMessage
	if err := dec.Decode(&extra); !errors.Is(err, io.EOF) {
		if err == nil {
			err = errors.New("unexpected data after the top-level object")
		}
		return nil, err
	}
	if root == nil {
		root = map[string]any{}
	}
	return root, nil
}

// writeObject replaces settings.json with root as plain JSON. pi's
// settings.json has no comments to keep.
func writeObject(path string, root map[string]any) error {
	data, err := json.MarshalIndent(root, "", "  ")
	if err != nil {
		return fmt.Errorf("encode %s: %w", filepath.Base(path), err)
	}
	return writeConfigBytes(path, append(data, '\n'))
}

// writeConfigBytes replaces a pi configuration file. Dotfile setups often
// symlink the config into a repository, so the target is replaced, not the
// link, and the link keeps working even when it dangles. settings.json keeps
// its mode; models.json holds API keys and is always private.
func writeConfigBytes(path string, data []byte) error {
	private := filepath.Base(path) != "settings.json"
	path = atomicfile.Resolve(path)
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return fmt.Errorf("create config directory: %w", err)
	}
	mode := fs.FileMode(0o600)
	if !private {
		mode = atomicfile.PermOf(path, 0o644)
	}
	return atomicfile.WriteFile(path, data, mode)
}
