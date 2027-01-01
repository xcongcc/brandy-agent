package piconf

import (
	"errors"
	"fmt"
	"maps"
	"math"
	"slices"
	"strconv"
	"strings"

	"brandy-agent/internal/settings"
)

// pi's compaction defaults (DEFAULT_COMPACTION_SETTINGS, pi 1.6 to 1.10).
const (
	piReserveTokens    = 16384
	piKeepRecentTokens = 20000
)

// CompactAtStored is the percent that makes SetCompactAt write the stored
// threshold again, after pi's model list may have changed.
const CompactAtStored = -1

// CompactAtResult says what SetCompactAt left in pi's settings.json.
type CompactAtResult struct {
	// Applied counts the models that compact at the chosen share.
	Applied int `json:"applied"`
	// Kept names the models whose reserveTokens override the user wrote;
	// brandy left them as they are.
	Kept []string `json:"kept"`
}

// SetCompactAt stores the compaction threshold, a percent of each model's
// context window (0 for pi's own limit), and writes it to pi's settings.json
// as compaction.modelOverrides["provider/model"].reserveTokens for every
// model pi lists now (ADR-046). pi then compacts at that share itself, also
// between the turns of a run. CompactAtStored as percent writes the stored
// threshold again and changes no setting. Calls run one at a time.
func (s *Service) SetCompactAt(percent int) (CompactAtResult, error) {
	if percent != CompactAtStored && !settings.ValidCompactAt(percent) {
		return CompactAtResult{}, fmt.Errorf("compactAt must be 0 or %d to %d", settings.CompactAtMin, settings.CompactAtMax)
	}
	if s.store == nil {
		return CompactAtResult{}, errors.New("brandy's settings are not available")
	}
	// Listing the models takes seconds. Without the lock, a call that
	// started earlier could finish later and undo a newer choice; a write
	// for a changed model list reads the stored percent inside the lock for
	// the same reason.
	s.compactMu.Lock()
	defer s.compactMu.Unlock()
	if percent == CompactAtStored {
		percent = s.store.Snapshot().CompactAt
		if percent == 0 {
			return CompactAtResult{Kept: []string{}}, nil
		}
	}
	var models []AvailableModel
	if percent != 0 {
		listed, err := s.compactModels()
		if err != nil {
			return CompactAtResult{}, err
		}
		models = listed
	}
	var result CompactAtResult
	var owned map[string]int
	// Turning the threshold off for a profile without a settings.json has
	// nothing to remove and does not create the file.
	err := s.editSettings(false, func(root map[string]any) error {
		want := compactReserves(root, percent, models)
		var err error
		owned, result, err = mergeCompactReserves(root, want, s.store.Snapshot().CompactOverrides)
		return err
	})
	if err != nil {
		return CompactAtResult{}, err
	}
	err = s.store.Update(func(c *settings.Settings) error {
		c.CompactAt = percent
		c.CompactOverrides = owned
		return nil
	})
	if err != nil {
		// pi's file already holds the new values (ADR-046, known limits).
		return CompactAtResult{}, fmt.Errorf("pi's settings.json was updated, but brandy could not record it: %w", err)
	}
	return result, nil
}

// noModelsNotice starts the line `pi --list-models` prints, with exit code
// 0, when no provider has credentials (formatNoModelsAvailableMessage, pi
// 1.6 to 1.10).
const noModelsNotice = "No models available."

// compactModels lists pi's models for the threshold. Output with neither
// pi's table header nor its "No models available." notice is an error: an
// empty list here removes the overrides brandy wrote.
func (s *Service) compactModels() ([]AvailableModel, error) {
	output, err := s.listModelsOutput()
	if err != nil {
		return nil, err
	}
	models, header := parseModelTable(output)
	if header {
		return models, nil
	}
	for _, line := range strings.Split(output, "\n") {
		if strings.HasPrefix(strings.TrimSpace(line), noModelsNotice) {
			return nil, nil
		}
	}
	return nil, errors.New("pi --list-models printed no model table, so the compaction threshold was not changed")
}

// compactReserves returns the reserveTokens that make pi compact at
// `percent` of each model's window. A model gets no override when its window
// is unknown, when the threshold would not be earlier than pi's own limit,
// or when the threshold would be below twice keepRecentTokens: what pi keeps
// after a compaction would reach it again within a turn or two, so a small
// window stays on pi's limit.
func compactReserves(root map[string]any, percent int, models []AvailableModel) map[string]int {
	want := map[string]int{}
	if percent == 0 {
		return want
	}
	compaction, _ := root["compaction"].(map[string]any)
	reserve := piReserveTokens
	if n, ok := tokenSetting(compaction, "reserveTokens"); ok {
		reserve = n
	}
	for _, m := range models {
		window := parseTokenCount(m.Context)
		if window <= 0 {
			continue
		}
		key := m.Provider + "/" + m.ID
		keep := piKeepRecentTokens
		if n, ok := tokenSetting(compaction, "keepRecentTokens"); ok {
			keep = n
		}
		if n, ok := tokenSetting(modelOverride(compaction, key), "keepRecentTokens"); ok {
			keep = n
		}
		threshold := window * percent / 100
		if threshold >= 2*keep && window-threshold > reserve {
			want[key] = window - threshold
		}
	}
	return want
}

// mergeCompactReserves writes `want` into root's compaction.modelOverrides
// and removes the overrides brandy wrote before that are no longer wanted.
// An override whose reserveTokens is not the value in `owned` belongs to the
// user and is never changed. It returns the overrides brandy now owns.
func mergeCompactReserves(root map[string]any, want, owned map[string]int) (map[string]int, CompactAtResult, error) {
	result := CompactAtResult{Kept: []string{}}
	next := map[string]int{}
	compaction, ok := root["compaction"].(map[string]any)
	if !ok {
		if _, present := root["compaction"]; present {
			return nil, result, fmt.Errorf("settings.json has an unexpected compaction shape; edit it by hand")
		}
		compaction = map[string]any{}
	}
	overrides, ok := compaction["modelOverrides"].(map[string]any)
	if !ok {
		if _, present := compaction["modelOverrides"]; present {
			return nil, result, fmt.Errorf("settings.json has an unexpected compaction.modelOverrides shape; edit it by hand")
		}
		overrides = map[string]any{}
	}
	keys := slices.Sorted(maps.Keys(want))
	for key := range owned {
		if _, ok := want[key]; !ok {
			keys = append(keys, key)
		}
	}
	for _, key := range keys {
		reserve, wanted := want[key]
		entry, isObject := overrides[key].(map[string]any)
		_, present := overrides[key]
		_, written := entry["reserveTokens"]
		if present && !isObject {
			if wanted {
				result.Kept = append(result.Kept, key)
			}
			continue
		}
		// A value pi would not accept is still the user's.
		current, valid := tokenSetting(entry, "reserveTokens")
		has := written
		wrote, ours := owned[key]
		mine := !has || (valid && ours && wrote == current)
		switch {
		case wanted && (mine || (valid && current == reserve)):
			if entry == nil {
				entry = map[string]any{}
				overrides[key] = entry
			}
			entry["reserveTokens"] = reserve
			next[key] = reserve
			result.Applied++
		case wanted:
			result.Kept = append(result.Kept, key)
		case has && mine:
			delete(entry, "reserveTokens")
			if len(entry) == 0 {
				delete(overrides, key)
			}
		}
	}
	if len(overrides) > 0 {
		compaction["modelOverrides"] = overrides
	} else {
		delete(compaction, "modelOverrides")
	}
	if len(compaction) > 0 {
		root["compaction"] = compaction
	} else {
		delete(root, "compaction")
	}
	slices.Sort(result.Kept)
	if len(next) == 0 {
		next = nil
	}
	return next, result, nil
}

func modelOverride(compaction map[string]any, key string) map[string]any {
	overrides, _ := compaction["modelOverrides"].(map[string]any)
	entry, _ := overrides[key].(map[string]any)
	return entry
}

// tokenSetting reads a compaction token value as pi accepts it: a
// non-negative safe integer.
func tokenSetting(obj map[string]any, key string) (int, bool) {
	raw, ok := obj[key]
	if !ok {
		return 0, false
	}
	var f float64
	switch n := raw.(type) {
	case int:
		f = float64(n)
	case float64:
		f = n
	case interface{ Float64() (float64, error) }:
		v, err := n.Float64()
		if err != nil {
			return 0, false
		}
		f = v
	default:
		return 0, false
	}
	if f < 0 || f != math.Trunc(f) || f > 1<<53-1 {
		return 0, false
	}
	return int(f), true
}

// parseTokenCount reads the context column of `pi --list-models`: a plain
// count, or one rounded to a tenth with a K or M suffix ("131.1K", "1.0M").
// It returns 0 for anything else.
func parseTokenCount(text string) int {
	text = strings.TrimSpace(text)
	scale := 1.0
	switch {
	case strings.HasSuffix(text, "M"):
		scale, text = 1_000_000, strings.TrimSuffix(text, "M")
	case strings.HasSuffix(text, "K"):
		scale, text = 1_000, strings.TrimSuffix(text, "K")
	}
	value, err := strconv.ParseFloat(text, 64)
	if err != nil || value <= 0 || math.IsInf(value, 0) {
		return 0
	}
	return int(math.Round(value * scale))
}
