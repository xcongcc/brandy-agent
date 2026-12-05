package piconf

import (
	"encoding/json"
	"errors"
	"flag"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"
)

var updateGolden = flag.Bool("update", false, "rewrite the models-edit golden files")

// saveLoaded saves in as the page does after loading the provider: with the
// loaded entry's hash.
func saveLoaded(s *Service, in ProviderInput) error {
	snap, err := s.Inspect("")
	if err != nil {
		return err
	}
	for _, p := range snap.Providers {
		if p.ID == in.ID {
			in.EntryHash = p.EntryHash
		}
	}
	return s.SaveProvider(in)
}

// editable returns the editable part of loaded models, as the page sends it.
func editable(models []ConfiguredModel) []ProviderModel {
	out := make([]ProviderModel, 0, len(models))
	for _, m := range models {
		out = append(out, m.ProviderModel)
	}
	return out
}

// loadedInput is the edit request the page builds for a loaded provider
// before the user changes anything.
func loadedInput(t *testing.T, s *Service, id string) ProviderInput {
	t.Helper()
	snap, err := s.Inspect("")
	if err != nil {
		t.Fatal(err)
	}
	for _, p := range snap.Providers {
		if p.ID == id {
			return ProviderInput{
				ID: p.ID, Name: p.Name, API: p.API, BaseURL: p.BaseURL,
				EntryHash: p.EntryHash, Models: editable(p.Models),
			}
		}
	}
	t.Fatalf("provider %q not loaded", id)
	return ProviderInput{}
}

func fixture(t *testing.T, name string) string {
	t.Helper()
	data, err := os.ReadFile(filepath.Join("testdata", "models-edit", name))
	if err != nil {
		t.Fatal(err)
	}
	return string(data)
}

func effort(s string) *string { return &s }

// assertUntouched fails unless path still has text and was not replaced or
// rewritten (same inode, same mtime).
func assertUntouched(t *testing.T, path, text string, before os.FileInfo) {
	t.Helper()
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if string(data) != text {
		t.Fatalf("models.json changed:\n%s", data)
	}
	after, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	if !os.SameFile(before, after) || !after.ModTime().Equal(before.ModTime()) {
		t.Fatal("models.json was rewritten")
	}
}

// writeAged writes text and sets an old mtime, so a rewrite shows in the
// mtime even on a coarse file-system clock.
func writeAged(t *testing.T, path, text string) os.FileInfo {
	t.Helper()
	writeFile(t, path, text)
	old := time.Now().Add(-time.Hour).Truncate(time.Second)
	if err := os.Chtimes(path, old, old); err != nil {
		t.Fatal(err)
	}
	info, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	return info
}

func TestModelsUnchangedSaveWritesNothing(t *testing.T) {
	// Opening a provider and pressing Save without an edit must leave the
	// file byte-for-byte: model order, comments, "reasoning": false,
	// 128000.5, 1.5e5, "16k", a negative count, an untrimmed name, an empty
	// or non-string provider name, odd thinking levels, and every field
	// brandy does not edit.
	agent := setupAgent(t)
	path := filepath.Join(agent, "models.json")
	text := fixture(t, "unchanged.json")
	before := writeAged(t, path, text)
	svc := New(nil, nil)
	for _, id := range []string{"lab", "odd"} {
		if err := svc.SaveProvider(loadedInput(t, svc, id)); err != nil {
			t.Fatalf("%s: %v", id, err)
		}
	}
	assertUntouched(t, path, text, before)
}

func TestProvidersFromKeepsFileOrderAndShowsSampling(t *testing.T) {
	agent := setupAgent(t)
	writeFile(t, filepath.Join(agent, "models.json"), fixture(t, "unchanged.json"))
	snap, err := New(nil, nil).Inspect("")
	if err != nil {
		t.Fatal(err)
	}
	var lab Provider
	for _, p := range snap.Providers {
		if p.ID == "lab" {
			lab = p
		}
	}
	var ids []string
	for _, m := range lab.Models {
		ids = append(ids, m.ID)
		if m.PrevID != m.ID {
			t.Fatalf("PrevID = %q for %q", m.PrevID, m.ID)
		}
	}
	if !slices.Equal(ids, []string{"zeta", "alpha", "beta", " spaced "}) {
		t.Fatalf("model order = %v, want the file order", ids)
	}
	zeta := lab.Models[0]
	if string(zeta.SamplingParams) != `{"temperature":0.6,"top_p":0.95}` ||
		string(zeta.SamplingParamsByThinkingLevel) != `{"high":{"temperature":1}}` {
		t.Fatalf("sampling params: %s %s", zeta.SamplingParams, zeta.SamplingParamsByThinkingLevel)
	}
	// Only the seven levels with a string or null value are shown.
	want := map[string]*string{"off": nil, "high": effort("reasoning_high"), "xhigh": effort("")}
	if !reflect.DeepEqual(zeta.ThinkingLevelMap, want) {
		t.Fatalf("thinking levels = %v", zeta.ThinkingLevelMap)
	}
	if lab.Models[2].ContextWindow != 0 || lab.EntryHash == "" {
		t.Fatalf("beta: %+v, hash %q", lab.Models[2], lab.EntryHash)
	}

	// The fingerprint sorts model ids, so a hash confirmed while the page
	// showed models sorted stays valid.
	sorted := snap
	sorted.Providers = slices.Clone(snap.Providers)
	for i := range sorted.Providers {
		models := slices.Clone(sorted.Providers[i].Models)
		slices.SortFunc(models, func(a, b ConfiguredModel) int { return strings.Compare(a.ID, b.ID) })
		sorted.Providers[i].Models = models
	}
	if fingerprint(sorted) != fingerprint(snap) {
		t.Fatal("the fingerprint must not depend on model order")
	}
}

func TestEntryHashLeavesOutTheKey(t *testing.T) {
	a := map[string]any{"baseUrl": "https://lab.example/v1", "apiKey": "one"}
	b := map[string]any{"baseUrl": "https://lab.example/v1", "apiKey": "two"}
	if entryHash(a) != entryHash(b) {
		t.Fatal("the hash must not depend on the stored key")
	}
	b["baseUrl"] = "https://other.example/v1"
	if entryHash(a) == entryHash(b) {
		t.Fatal("the hash must change with the entry")
	}
}

// levelEdits are golden in-place edits of testdata/models-edit/levels.in.json.
var levelEdits = map[string]func(in *ProviderInput){
	// The trailing comment on the value stays; "ultra" and the numeric
	// "medium" stay as written.
	"set-effort": func(in *ProviderInput) {
		in.Models[0].ThinkingLevelMap["high"] = effort("reasoning_max")
	},
	"hide-level": func(in *ProviderInput) {
		in.Models[0].ThinkingLevelMap["low"] = nil
	},
	"enable-xhigh": func(in *ProviderInput) {
		in.Models[0].ThinkingLevelMap["xhigh"] = effort(" xhigh ")
	},
	// Removing the only shown level keeps the keys the page did not show.
	"clear-shown": func(in *ProviderInput) {
		in.Models[0].ThinkingLevelMap = nil
	},
	"reasoning-off": func(in *ProviderInput) {
		in.Models[0].Reasoning = false
	},
	"new-map": func(in *ProviderInput) {
		in.Models[1].Reasoning = true
		in.Models[1].ThinkingLevelMap = map[string]*string{"off": nil, "max": effort("max")}
	},
	"add-level": func(in *ProviderInput) {
		in.Models[1].ThinkingLevelMap = map[string]*string{"low": effort("low")}
	},
}

func TestModelsThinkingLevelEditsAreInPlace(t *testing.T) {
	in := fixture(t, "levels.in.json")
	for name, edit := range levelEdits {
		t.Run(name, func(t *testing.T) {
			got := editLevelsFixture(t, in, edit)
			golden := filepath.Join("testdata", "models-edit", "levels."+name+".out.json")
			if *updateGolden {
				if err := os.WriteFile(golden, []byte(got), 0o644); err != nil {
					t.Fatal(err)
				}
			}
			assertGolden(t, got, fixture(t, "levels."+name+".out.json"))
		})
	}
	t.Run("removing the last level removes the map", func(t *testing.T) {
		// A map whose last level is removed is removed with it.
		start := editLevelsFixture(t, in, levelEdits["add-level"])
		got := editLevelsFixture(t, start, func(in *ProviderInput) { in.Models[1].ThinkingLevelMap = nil })
		assertGolden(t, got, in)
	})
	t.Run("crlf", func(t *testing.T) {
		crlf := func(s string) string { return strings.ReplaceAll(s, "\n", "\r\n") }
		got := editLevelsFixture(t, crlf(in), levelEdits["set-effort"])
		assertGolden(t, got, crlf(fixture(t, "levels.set-effort.out.json")))
	})
}

func editLevelsFixture(t *testing.T, text string, edit func(*ProviderInput)) string {
	t.Helper()
	return editModels(t, text, func(s *Service) error {
		in := loadedInput(t, s, "lab")
		edit(&in)
		return s.SaveProvider(in)
	})
}

func TestModelsInputEdits(t *testing.T) {
	const inputFixture = `{"providers":{"lab":{"baseUrl":"https://lab.example/v1","models":[
  {"id":"a","input":["text","image"]},
  {"id":"b"},
  {"id":"c","input":"text"}
]}}}`
	modelAt := func(t *testing.T, text, id string) map[string]any {
		t.Helper()
		var root map[string]any
		if err := json.Unmarshal([]byte(text), &root); err != nil {
			t.Fatal(err)
		}
		for _, item := range root["providers"].(map[string]any)["lab"].(map[string]any)["models"].([]any) {
			model := item.(map[string]any)
			if model["id"] == id {
				return model
			}
		}
		t.Fatalf("model %q missing", id)
		return nil
	}

	t.Run("adds image input", func(t *testing.T) {
		got := editModels(t, inputFixture, func(s *Service) error {
			in := loadedInput(t, s, "lab")
			in.Models[1].Input = []string{"text", "image"}
			return s.SaveProvider(in)
		})
		if !reflect.DeepEqual(modelAt(t, got, "b")["input"], []any{"text", "image"}) {
			t.Fatalf("b = %v", modelAt(t, got, "b"))
		}
	})
	t.Run("removes image input", func(t *testing.T) {
		got := editModels(t, inputFixture, func(s *Service) error {
			in := loadedInput(t, s, "lab")
			in.Models[0].Input = []string{"text"}
			return s.SaveProvider(in)
		})
		if !reflect.DeepEqual(modelAt(t, got, "a")["input"], []any{"text"}) {
			t.Fatalf("a = %v", modelAt(t, got, "a"))
		}
	})
	t.Run("clears the field", func(t *testing.T) {
		got := editModels(t, inputFixture, func(s *Service) error {
			in := loadedInput(t, s, "lab")
			in.Models[0].Input = nil
			return s.SaveProvider(in)
		})
		if _, ok := modelAt(t, got, "a")["input"]; ok {
			t.Fatalf("a = %v", modelAt(t, got, "a"))
		}
	})
	t.Run("an unreadable value stays on another edit", func(t *testing.T) {
		got := editModels(t, inputFixture, func(s *Service) error {
			in := loadedInput(t, s, "lab")
			in.Models[2].Name = "C"
			return s.SaveProvider(in)
		})
		if modelAt(t, got, "c")["input"] != "text" {
			t.Fatalf("c = %v", modelAt(t, got, "c"))
		}
	})
	t.Run("arrays with unknown values and an empty list stay on another edit", func(t *testing.T) {
		const f = `{"providers":{"lab":{"baseUrl":"https://lab.example/v1","models":[
  {"id":"a","input":["text","audio"]},
  {"id":"b","input":[]}
]}}}`
		got := editModels(t, f, func(s *Service) error {
			in := loadedInput(t, s, "lab")
			in.Models[0].Name = "A"
			return s.SaveProvider(in)
		})
		if !reflect.DeepEqual(modelAt(t, got, "a")["input"], []any{"text", "audio"}) {
			t.Fatalf("a = %v", modelAt(t, got, "a"))
		}
		if !reflect.DeepEqual(modelAt(t, got, "b")["input"], []any{}) {
			t.Fatalf("b = %v", modelAt(t, got, "b"))
		}
	})
	t.Run("rejects unknown and duplicate inputs", func(t *testing.T) {
		for name, input := range map[string][]string{
			"unknown":   {"audio"},
			"duplicate": {"text", "text"},
		} {
			t.Run(name, func(t *testing.T) {
				agent := setupAgent(t)
				path := filepath.Join(agent, "models.json")
				before := writeAged(t, path, inputFixture)
				svc := New(nil, nil)
				in := loadedInput(t, svc, "lab")
				in.Models[1].Input = input
				if err := svc.SaveProvider(in); err == nil {
					t.Fatal("expected an error")
				}
				assertUntouched(t, path, inputFixture, before)
			})
		}
	})
}

func TestModelsRenameKeepsFields(t *testing.T) {
	load := func(t *testing.T) (*Service, string) {
		agent := setupAgent(t)
		path := filepath.Join(agent, "models.json")
		writeFile(t, path, fixture(t, "unchanged.json"))
		return New(nil, nil), path
	}
	models := func(t *testing.T, path string) map[string]map[string]any {
		t.Helper()
		root, _, err := readModels(path)
		if err != nil {
			t.Fatal(err)
		}
		out := map[string]map[string]any{}
		for _, item := range root["providers"].(map[string]any)["lab"].(map[string]any)["models"].([]any) {
			m := item.(map[string]any)
			out[m["id"].(string)] = m
		}
		return out
	}
	original := func(t *testing.T, path string) map[string]map[string]any {
		t.Helper()
		return models(t, path)
	}

	t.Run("every field moves with the model", func(t *testing.T) {
		svc, path := load(t)
		was := original(t, path)["zeta"]
		in := loadedInput(t, svc, "lab")
		in.Models[0].ID = "zeta-2"
		if err := svc.SaveProvider(in); err != nil {
			t.Fatal(err)
		}
		got := models(t, path)
		if _, ok := got["zeta"]; ok {
			t.Fatal("the old id must go")
		}
		was["id"] = "zeta-2"
		if !reflect.DeepEqual(got["zeta-2"], was) {
			t.Fatalf("renamed model:\n%v\nwant:\n%v", got["zeta-2"], was)
		}
	})
	t.Run("a new model under the old id starts empty", func(t *testing.T) {
		svc, path := load(t)
		was := original(t, path)["zeta"]
		in := loadedInput(t, svc, "lab")
		in.Models[0].ID = "zeta-2"
		in.Models = append(in.Models, ProviderModel{ID: "zeta"})
		if err := svc.SaveProvider(in); err != nil {
			t.Fatal(err)
		}
		got := models(t, path)
		if !reflect.DeepEqual(got["zeta"], map[string]any{"id": "zeta"}) {
			t.Fatalf("new zeta = %v", got["zeta"])
		}
		was["id"] = "zeta-2"
		if !reflect.DeepEqual(got["zeta-2"], was) {
			t.Fatalf("renamed model = %v", got["zeta-2"])
		}
	})
	t.Run("swap", func(t *testing.T) {
		svc, path := load(t)
		was := original(t, path)
		in := loadedInput(t, svc, "lab")
		in.Models[0].ID, in.Models[1].ID = "alpha", "zeta"
		if err := svc.SaveProvider(in); err != nil {
			t.Fatal(err)
		}
		got := models(t, path)
		was["zeta"]["id"], was["alpha"]["id"] = "alpha", "zeta"
		if !reflect.DeepEqual(got["alpha"], was["zeta"]) || !reflect.DeepEqual(got["zeta"], was["alpha"]) {
			t.Fatalf("swap:\n%v", got)
		}
	})
	t.Run("rename and edit in one save", func(t *testing.T) {
		svc, path := load(t)
		was := original(t, path)["zeta"]
		in := loadedInput(t, svc, "lab")
		in.Models[0].ID = "zeta-2"
		in.Models[0].MaxTokens = 64000
		in.Models[0].ThinkingLevelMap["low"] = effort("reasoning_low")
		if err := svc.SaveProvider(in); err != nil {
			t.Fatal(err)
		}
		got := models(t, path)["zeta-2"]
		if got["maxTokens"].(interface{ String() string }).String() != "64000" {
			t.Fatalf("maxTokens = %v", got["maxTokens"])
		}
		levels := got["thinkingLevelMap"].(map[string]any)
		if levels["low"] != "reasoning_low" || levels["ultra"] != "custom" || levels["high"] != "reasoning_high" {
			t.Fatalf("levels = %v", levels)
		}
		for _, key := range []string{"samplingParams", "cost", "compat", "inputLimits", "promptCache", "input", "headers", "api", "baseUrl"} {
			if !reflect.DeepEqual(got[key], was[key]) {
				t.Fatalf("%s = %v, want %v", key, got[key], was[key])
			}
		}
	})
}

func TestSaveProviderRefusesStaleEntry(t *testing.T) {
	cases := map[string]func(t *testing.T, path string, in *ProviderInput){
		"entry changed": func(t *testing.T, path string, _ *ProviderInput) {
			text := strings.Replace(fixture(t, "unchanged.json"), `"maxTokens": 32000`, `"maxTokens": 8000`, 1)
			writeFile(t, path, text)
		},
		"entry removed": func(t *testing.T, path string, _ *ProviderInput) {
			writeFile(t, path, `{"providers": {}}`)
		},
		"no hash": func(_ *testing.T, _ string, in *ProviderInput) {
			in.EntryHash = ""
		},
	}
	for name, change := range cases {
		t.Run(name, func(t *testing.T) {
			agent := setupAgent(t)
			path := filepath.Join(agent, "models.json")
			writeFile(t, path, fixture(t, "unchanged.json"))
			svc := New(nil, nil)
			in := loadedInput(t, svc, "lab")
			in.Models[0].MaxTokens = 1000
			change(t, path, &in)
			text, err := os.ReadFile(path)
			if err != nil {
				t.Fatal(err)
			}
			before := writeAged(t, path, string(text))
			if err := svc.SaveProvider(in); !errors.Is(err, ErrProviderChanged) {
				t.Fatalf("err = %v", err)
			}
			assertUntouched(t, path, string(text), before)
		})
	}
	t.Run("another provider changed", func(t *testing.T) {
		agent := setupAgent(t)
		path := filepath.Join(agent, "models.json")
		writeFile(t, path, fixture(t, "unchanged.json"))
		svc := New(nil, nil)
		in := loadedInput(t, svc, "lab")
		writeFile(t, path, strings.Replace(fixture(t, "unchanged.json"), "https://odd.example/v1", "https://odd2.example/v1", 1))
		in.Models[0].MaxTokens = 1000
		if err := svc.SaveProvider(in); err != nil {
			t.Fatalf("an edit elsewhere must not block this provider: %v", err)
		}
	})
}

func TestSaveProviderValidatesEditedValues(t *testing.T) {
	cases := map[string]struct {
		edit func(in *ProviderInput)
		want string
	}{
		"unknown level": {func(in *ProviderInput) {
			in.Models[0].ThinkingLevelMap["ultra"] = effort("x")
		}, `model "zeta": "ultra" is not a thinking level`},
		"empty effort": {func(in *ProviderInput) {
			in.Models[0].ThinkingLevelMap["low"] = effort("")
		}, `model "zeta": the effort for "low" is empty`},
		"whitespace effort": {func(in *ProviderInput) {
			in.Models[0].ThinkingLevelMap["max"] = effort("  ")
		}, `model "zeta": the effort for "max" is empty`},
		"edited to empty": {func(in *ProviderInput) {
			in.Models[0].ThinkingLevelMap["high"] = effort("")
		}, `model "zeta": the effort for "high" is empty`},
		"too long": {func(in *ProviderInput) {
			in.Models[0].ThinkingLevelMap["low"] = effort(strings.Repeat("x", 101))
		}, `model "zeta": the effort for "low" is longer than 100 bytes`},
		"control character": {func(in *ProviderInput) {
			in.Models[0].ThinkingLevelMap["low"] = effort("lo\nw")
		}, `model "zeta": the effort for "low" has a control character`},
		"duplicate prevId": {func(in *ProviderInput) {
			in.Models[1].PrevID = "zeta"
		}, `two models were loaded as "zeta"`},
		"unknown prevId": {func(in *ProviderInput) {
			in.Models[1].PrevID = "gone"
		}, `model "alpha": "gone" is not in models.json; reload the provider`},
	}
	for name, tc := range cases {
		t.Run(name, func(t *testing.T) {
			agent := setupAgent(t)
			path := filepath.Join(agent, "models.json")
			text := fixture(t, "unchanged.json")
			before := writeAged(t, path, text)
			svc := New(nil, nil)
			in := loadedInput(t, svc, "lab")
			// A valid edit in the same save must not be written either.
			in.Models[2].Name = "Beta 2"
			tc.edit(&in)
			if err := svc.SaveProvider(in); err == nil || err.Error() != tc.want {
				t.Fatalf("err = %v, want %s", err, tc.want)
			}
			assertUntouched(t, path, text, before)
		})
	}
	t.Run("a long id or name already in the file does not block a save", func(t *testing.T) {
		long := strings.Repeat("n", 250)
		agent := setupAgent(t)
		path := filepath.Join(agent, "models.json")
		text := `{"providers": {"lab": {"baseUrl": "https://lab.example/v1", "models": [
  {"id": "a", "name": "` + long + `"},
  {"id": "` + long + `"},
  {"id": "b"}
]}}}`
		writeFile(t, path, text)
		svc := New(nil, nil)
		in := loadedInput(t, svc, "lab")
		in.Models[2].ContextWindow = 8000
		if err := svc.SaveProvider(in); err != nil {
			t.Fatal(err)
		}
		data, err := os.ReadFile(path)
		if err != nil {
			t.Fatal(err)
		}
		if !strings.Contains(string(data), `"name": "`+long+`"`) || !strings.Contains(string(data), "8000") {
			t.Fatalf("models.json:\n%s", data)
		}
		// An edited long name is still refused.
		in = loadedInput(t, svc, "lab")
		in.Models[2].Name = long
		if err := svc.SaveProvider(in); err == nil || err.Error() != `model "b" has a long id or name` {
			t.Fatalf("err = %v", err)
		}
	})
	t.Run("an invalid value already in the file does not block a save", func(t *testing.T) {
		// zeta's "xhigh": "" and beta's -5 stay; the name edit is written.
		agent := setupAgent(t)
		path := filepath.Join(agent, "models.json")
		writeFile(t, path, fixture(t, "unchanged.json"))
		svc := New(nil, nil)
		in := loadedInput(t, svc, "lab")
		in.Models[2].Name = "Beta 2"
		if err := svc.SaveProvider(in); err != nil {
			t.Fatal(err)
		}
		data, err := os.ReadFile(path)
		if err != nil {
			t.Fatal(err)
		}
		want := strings.Replace(fixture(t, "unchanged.json"), `"name": "  Beta  "`, `"name": "Beta 2"`, 1)
		assertGolden(t, string(data), want)
	})
}
