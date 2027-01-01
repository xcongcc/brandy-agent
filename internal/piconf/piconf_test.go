package piconf

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"testing"
	"time"

	"brandy-agent/internal/ostest"
	"brandy-agent/internal/probetest"
	"brandy-agent/internal/settings"
)

// modelListEnv makes the test binary play pi: it prints the variable's value,
// the output of `pi --list-models`, and exits. A shell script would not run
// on Windows.
const modelListEnv = "BRANDY_AGENT_TEST_MODEL_LIST"

// modelListGateEnv names a directory. The fake pi creates "started" in it
// and prints the list once "release" is there, so a test can act while
// `pi --list-models` runs.
const modelListGateEnv = "BRANDY_AGENT_TEST_MODEL_LIST_GATE"

func TestMain(m *testing.M) {
	probetest.RunChild()
	if list := os.Getenv(modelListEnv); list != "" {
		if gate := os.Getenv(modelListGateEnv); gate != "" {
			if err := os.WriteFile(filepath.Join(gate, "started"), nil, 0o644); err != nil {
				os.Exit(1)
			}
			for deadline := time.Now().Add(30 * time.Second); ; time.Sleep(10 * time.Millisecond) {
				if _, err := os.Stat(filepath.Join(gate, "release")); err == nil {
					break
				}
				if time.Now().After(deadline) {
					os.Exit(1)
				}
			}
		}
		if _, err := os.Stdout.WriteString(list); err != nil {
			os.Exit(1)
		}
		os.Exit(0)
	}
	ostest.UseCanonicalTempDir()
	os.Exit(m.Run())
}

func setupAgent(t *testing.T) string {
	t.Helper()
	dir := t.TempDir()
	t.Setenv("PI_CODING_AGENT_DIR", dir)
	ostest.SetHome(t, t.TempDir())
	return dir
}

func writeFile(t *testing.T, path, text string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(text), 0o644); err != nil {
		t.Fatal(err)
	}
}

func TestInspectReadsDefaultsSkillsAndRedactsKeys(t *testing.T) {
	agent := setupAgent(t)
	writeFile(t, filepath.Join(agent, "settings.json"), `{
  "defaultProvider": "magpie",
  "defaultModel": "group/deepseek-flash",
  "defaultThinkingLevel": "max",
  "skills": ["./extra-skills"],
  "packages": ["npm:pi-web-access", {"source": "npm:pi-lens", "skills": []}]
}`)
	writeFile(t, filepath.Join(agent, "models.json"), `{
  "$schema": "https://pi.dev/schemas/models.schema.json",
  "providers": {
    "magpie": {
      "api": "openai-completions",
      "baseUrl": "http://127.0.0.1:3425/v1",
      "apiKey": "$MAGPIE_KEY",
      "models": [{"id": "group/deepseek-flash", "contextWindow": 1000000}]
    }
  }
}`)
	writeFile(t, filepath.Join(agent, "skills", "review", "SKILL.md"), `---
name: review-code
description: Review changes for bugs.
---

# Review
`)
	writeFile(t, filepath.Join(agent, "extra-skills", "docs", "SKILL.md"), `---
name: docs
description: >
  Write user documentation
  in plain language.
---
`)
	writeFile(t, filepath.Join(agent, "extensions", "local.ts"), "export default function () {}\n")

	snap, err := New(nil, nil).Inspect("")
	if err != nil {
		t.Fatal(err)
	}
	if snap.Defaults.Provider != "magpie" || snap.Defaults.Model != "group/deepseek-flash" {
		t.Fatalf("defaults: %+v", snap.Defaults)
	}
	if len(snap.Providers) != 1 || !snap.Providers[0].APIKeySet || !snap.Providers[0].APIKeyEnv {
		t.Fatalf("provider: %+v", snap.Providers)
	}
	if snap.Providers[0].APIKeySet != true {
		t.Fatal("stored key must be reported by presence only")
	}
	var names []string
	for _, skill := range snap.Skills {
		names = append(names, skill.Name)
		if skill.Name == "docs" && skill.Description != "Write user documentation in plain language." {
			t.Fatalf("folded description: %q", skill.Description)
		}
	}
	if strings.Join(names, ",") != "docs,review-code" {
		t.Fatalf("skills: %v", names)
	}
	if len(snap.Extensions) != 1 || snap.Extensions[0].Name != "local" {
		t.Fatalf("extensions: %+v", snap.Extensions)
	}
	if len(snap.Packages) != 2 || snap.Packages[0].Source != "npm:pi-web-access" {
		t.Fatalf("packages: %+v", snap.Packages)
	}
	if snap.Fingerprint == "" {
		t.Fatal("fingerprint must be set")
	}
	if strings.Contains(snap.Fingerprint, "MAGPIE_KEY") {
		t.Fatal("fingerprint must not contain a key")
	}
}

func TestSaveProviderPreservesUnknownFieldsAndKeys(t *testing.T) {
	agent := setupAgent(t)
	path := filepath.Join(agent, "models.json")
	writeFile(t, path, `{
  "providers": {
    "lab": {
      "api": "openai-completions",
      "baseUrl": "https://lab.example/v1",
      "apiKey": "secret-value",
      "compat": {"supportsStore": false},
      "models": [{
        "id": "fast",
        "name": "Fast",
        "compat": {"supportsReasoningEffort": false},
        "cost": {"input": 1, "output": 2, "cacheRead": 0, "cacheWrite": 0}
      }]
    }
  }
}`)
	svc := New(nil, nil)
	if err := saveLoaded(svc, ProviderInput{
		ID:      "lab",
		Name:    "Lab",
		API:     "openai-completions",
		BaseURL: "https://lab.example/v1",
		Models: []ProviderModel{
			{ID: "fast", Name: "Fast Ed", ContextWindow: 64000},
			{ID: "slow", Name: "Slow"},
		},
	}); err != nil {
		t.Fatal(err)
	}
	root, _, err := readObjectStrict(path)
	if err != nil {
		t.Fatal(err)
	}
	provider := root["providers"].(map[string]any)["lab"].(map[string]any)
	if provider["apiKey"] != "secret-value" {
		t.Fatal("an empty API key must keep the stored key")
	}
	if provider["compat"] == nil {
		t.Fatal("provider compat must be kept")
	}
	models := provider["models"].([]any)
	if len(models) != 2 {
		t.Fatalf("models: %v", models)
	}
	fast := models[0].(map[string]any)
	if fast["name"] != "Fast Ed" || fast["compat"] == nil || fast["cost"] == nil {
		t.Fatalf("existing model fields must be kept: %v", fast)
	}
	slow := models[1].(map[string]any)
	if slow["id"] != "slow" {
		t.Fatalf("new model: %v", slow)
	}

	if err := saveLoaded(svc, ProviderInput{ID: "lab", ClearKey: true}); err != nil {
		t.Fatal(err)
	}
	root, _, _ = readObjectStrict(path)
	provider = root["providers"].(map[string]any)["lab"].(map[string]any)
	if _, ok := provider["apiKey"]; ok {
		t.Fatal("ClearKey must remove the stored key")
	}
}

func TestSetDefaultModelPreservesOtherSettings(t *testing.T) {
	agent := setupAgent(t)
	path := filepath.Join(agent, "settings.json")
	writeFile(t, path, `{"defaultProvider":"old","defaultModel":"same","defaultThinkingLevel":"high","unknown":{"number":9007199254740993}}`)
	svc := New(nil, nil)
	if err := svc.SetDefaultModel("new", "same"); err != nil {
		t.Fatal(err)
	}
	root, _, err := readObjectStrict(path)
	if err != nil {
		t.Fatal(err)
	}
	if root["defaultProvider"] != "new" || root["defaultModel"] != "same" || root["defaultThinkingLevel"] != "high" || root["unknown"].(map[string]any)["number"] != json.Number("9007199254740993") {
		t.Fatalf("settings: %v", root)
	}
	if err := svc.SetDefaultModel("", "same"); err == nil {
		t.Fatal("missing provider accepted")
	}
	writeFile(t, path, `{"broken":`)
	if err := svc.SetDefaultModel("other", "same"); err == nil {
		t.Fatal("damaged settings accepted")
	}
	if raw, err := os.ReadFile(path); err != nil || string(raw) != `{"broken":` {
		t.Fatalf("damaged settings altered: %q, %v", raw, err)
	}
}

func TestDefaultsAndResourcesRoundTrip(t *testing.T) {
	agent := setupAgent(t)
	svc := New(nil, nil)
	if err := svc.SetDefaults("lab", "fast", "high"); err != nil {
		t.Fatal(err)
	}
	if err := svc.AddPath("skills", "./team-skills"); err != nil {
		t.Fatal(err)
	}
	if err := svc.AddPath("skills", "./team-skills"); err != nil {
		t.Fatal(err)
	}
	if err := svc.AddPath("extensions", "/tmp/tools.ts"); err != nil {
		t.Fatal(err)
	}
	if err := svc.AddPackage("npm:pi-lens"); err != nil {
		t.Fatal(err)
	}
	root, _, _ := readObjectStrict(filepath.Join(agent, "settings.json"))
	if root["defaultProvider"] != "lab" || root["defaultModel"] != "fast" || root["defaultThinkingLevel"] != "high" {
		t.Fatalf("defaults: %v", root)
	}
	if got := stringList(root["skills"]); len(got) != 1 || got[0] != "./team-skills" {
		t.Fatalf("skills: %v", got)
	}
	if got := stringList(root["packages"]); len(got) != 1 || got[0] != "npm:pi-lens" {
		t.Fatalf("packages: %v", got)
	}
	if err := svc.RemovePath("skills", "./team-skills"); err != nil {
		t.Fatal(err)
	}
	if err := svc.RemovePackage("npm:pi-lens"); err != nil {
		t.Fatal(err)
	}
	root, _, _ = readObjectStrict(filepath.Join(agent, "settings.json"))
	if _, ok := root["skills"]; ok {
		t.Fatalf("empty list must be removed: %v", root)
	}
	if _, ok := root["packages"]; ok {
		t.Fatalf("empty list must be removed: %v", root)
	}
}

func TestWriteRefusesCorruptSettings(t *testing.T) {
	agent := setupAgent(t)
	path := filepath.Join(agent, "settings.json")
	writeFile(t, path, `{"defaultProvider": `)
	if err := New(nil, nil).SetDefaults("lab", "fast", ""); err == nil {
		t.Fatal("a corrupt file must stop the write")
	}
	data, _ := os.ReadFile(path)
	if !strings.Contains(string(data), `{"defaultProvider":`) {
		t.Fatalf("file changed: %s", data)
	}
}

func TestParseModels(t *testing.T) {
	output := `provider               model                                     context  max-out  thinking  images
magpie                 group/deepseek-flash                      1.0M     393.2K   yes       yes
deepseek               deepseek-flash                            1M       384K     yes       yes
`
	models := parseModels(output)
	if len(models) != 2 {
		t.Fatalf("models: %v", models)
	}
	if models[0].Provider != "magpie" || models[0].ID != "group/deepseek-flash" || models[0].Context != "1.0M" {
		t.Fatalf("first: %+v", models[0])
	}
}

func TestInspectKeepsMissingConfiguredPaths(t *testing.T) {
	agent := setupAgent(t)
	writeFile(t, filepath.Join(agent, "settings.json"), `{"skills":["./missing-skill"],"extensions":["./missing.ts"]}`)
	svc := New(nil, nil)
	snap, err := svc.Inspect("")
	if err != nil {
		t.Fatal(err)
	}
	var skill, extension *Resource
	for i := range snap.Skills {
		if snap.Skills[i].Ref != "" {
			skill = &snap.Skills[i]
		}
	}
	for i := range snap.Extensions {
		if snap.Extensions[i].Ref != "" {
			extension = &snap.Extensions[i]
		}
	}
	if skill == nil || skill.Ref != "./missing-skill" || skill.Active {
		t.Fatalf("missing skill: %+v", skill)
	}
	if extension == nil || extension.Ref != "./missing.ts" || extension.Active {
		t.Fatalf("missing extension: %+v / all %+v", extension, snap.Extensions)
	}
	if err := svc.RemovePath("skills", skill.Ref); err != nil {
		t.Fatal(err)
	}
	root, _, _ := readObjectStrict(filepath.Join(agent, "settings.json"))
	if _, ok := root["skills"]; ok {
		t.Fatalf("skills key must be removed: %v", root)
	}
}

func TestSaveProviderRequiresModelForNewProvider(t *testing.T) {
	setupAgent(t)
	err := New(nil, nil).SaveProvider(ProviderInput{ID: "lab", Create: true, BaseURL: "https://lab.example/v1"})
	if err == nil {
		t.Fatal("a new provider without models must be rejected")
	}
}

func TestSaveProviderPreservesSymlink(t *testing.T) {
	agent := setupAgent(t)
	target := filepath.Join(t.TempDir(), "models.json")
	writeFile(t, target, `{"providers":{}}`)
	link := filepath.Join(agent, "models.json")
	if err := os.Symlink(target, link); err != nil {
		t.Skipf("symlink not available: %v", err)
	}
	err := New(nil, nil).SaveProvider(ProviderInput{
		ID: "lab", Create: true, BaseURL: "https://lab.example/v1",
		Models: []ProviderModel{{ID: "fast"}},
	})
	if err != nil {
		t.Fatal(err)
	}
	info, err := os.Lstat(link)
	if err != nil || info.Mode()&os.ModeSymlink == 0 {
		t.Fatalf("the settings link must stay a symlink: %v %v", info, err)
	}
	data, err := os.ReadFile(target)
	if err != nil || !strings.Contains(string(data), `"lab"`) {
		t.Fatalf("the link target must hold the provider: %s %v", data, err)
	}
}

func TestInspectIgnoresNonExtensionFiles(t *testing.T) {
	agent := setupAgent(t)
	writeFile(t, filepath.Join(agent, "extensions", "README.md"), "docs")
	writeFile(t, filepath.Join(agent, "extensions", "tool.ts"), "export default () => {}\n")
	snap, err := New(nil, nil).Inspect("")
	if err != nil {
		t.Fatal(err)
	}
	if len(snap.Extensions) != 1 || snap.Extensions[0].Name != "tool" {
		t.Fatalf("extensions: %+v", snap.Extensions)
	}
}

func TestWriteRefusesOversizedConfig(t *testing.T) {
	agent := setupAgent(t)
	path := filepath.Join(agent, "settings.json")
	writeFile(t, path, "{}")
	if err := os.Truncate(path, 4<<20+1); err != nil {
		t.Fatal(err)
	}
	if err := New(nil, nil).SetDefaults("lab", "fast", ""); err == nil {
		t.Fatal("an oversized config must not be rewritten")
	}
}

func TestInspectDoesNotWalkUntrustedProjectPaths(t *testing.T) {
	setupAgent(t)
	ws := t.TempDir()
	writeFile(t, filepath.Join(ws, ".pi", "settings.json"), `{"skills":["skills/private"]}`)
	writeFile(t, filepath.Join(ws, ".pi", "skills", "private", "SKILL.md"), "---\nname: private\ndescription: secret description\n---\n")
	snap, err := New(nil, nil).Inspect(ws)
	if err != nil {
		t.Fatal(err)
	}
	var found *Resource
	for i := range snap.Skills {
		if snap.Skills[i].Project {
			found = &snap.Skills[i]
		}
	}
	if found == nil || !found.Project || found.Active || found.Description != "" || found.Ref != "skills/private" {
		t.Fatalf("untrusted project entry must not be read: %+v", found)
	}
	if filepath.IsAbs(found.Path) == false {
		t.Fatalf("the display path must be resolved: %q", found.Path)
	}
}

func TestFingerprintIgnoresProjectConfiguration(t *testing.T) {
	agent := setupAgent(t)
	writeFile(t, filepath.Join(agent, "settings.json"), `{"defaultProvider":"lab"}`)
	ws1 := t.TempDir()
	ws2 := t.TempDir()
	writeFile(t, filepath.Join(ws1, ".pi", "settings.json"), `{"skills":["a"]}`)
	writeFile(t, filepath.Join(ws2, ".pi", "settings.json"), `{"skills":["b"]}`)
	svc := New(nil, nil)
	one, err := svc.Inspect(ws1)
	if err != nil {
		t.Fatal(err)
	}
	two, err := svc.Inspect(ws2)
	if err != nil {
		t.Fatal(err)
	}
	if one.Fingerprint != two.Fingerprint {
		t.Fatalf("project config must not change the user fingerprint: %s != %s", one.Fingerprint, two.Fingerprint)
	}
}

func TestModelsFileStaysPrivate(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("permission bits are POSIX only")
	}
	agent := setupAgent(t)
	path := filepath.Join(agent, "models.json")
	writeFile(t, path, `{"providers":{}}`)
	if err := os.Chmod(path, 0o644); err != nil {
		t.Fatal(err)
	}
	err := New(nil, nil).SaveProvider(ProviderInput{
		ID: "lab", Create: true, BaseURL: "https://lab.example/v1",
		Models: []ProviderModel{{ID: "fast"}},
	})
	if err != nil {
		t.Fatal(err)
	}
	info, err := os.Stat(path)
	if err != nil || info.Mode().Perm() != 0o600 {
		t.Fatalf("models.json must be private: %v %v", info, err)
	}
}

func TestSaveProviderRefusesUnexpectedModelsShape(t *testing.T) {
	agent := setupAgent(t)
	path := filepath.Join(agent, "models.json")
	original := `{"providers":{"lab":{"baseUrl":"https://lab.example/v1","models":{"fast":{"id":"fast"}}}}}`
	writeFile(t, path, original)
	err := saveLoaded(New(nil, nil), ProviderInput{
		ID: "lab", BaseURL: "https://lab.example/v1",
		Models: []ProviderModel{{ID: "fast"}},
	})
	if err == nil || errors.Is(err, ErrProviderChanged) {
		t.Fatalf("an unexpected models shape must stop the write: %v", err)
	}
	data, _ := os.ReadFile(path)
	if string(data) != original {
		t.Fatalf("file changed: %s", data)
	}
}

func TestSaveProviderCreateRejectsExisting(t *testing.T) {
	agent := setupAgent(t)
	writeFile(t, filepath.Join(agent, "models.json"), `{"providers":{"lab":{"baseUrl":"https://a","models":[{"id":"fast"}]}}}`)
	err := New(nil, nil).SaveProvider(ProviderInput{
		ID: "lab", Create: true, BaseURL: "https://b",
		Models: []ProviderModel{{ID: "other"}},
	})
	if err == nil {
		t.Fatal("create must reject an existing provider")
	}
}

func TestLegacySkillsObjectSurvivesPathEdits(t *testing.T) {
	agent := setupAgent(t)
	path := filepath.Join(agent, "settings.json")
	writeFile(t, path, `{"skills":{"enableSkillCommands":false,"customDirectories":["./a"]}}`)
	svc := New(nil, nil)
	if err := svc.AddPath("skills", "./b"); err != nil {
		t.Fatal(err)
	}
	root, _, _ := readObjectStrict(path)
	object, ok := root["skills"].(map[string]any)
	if !ok || object["enableSkillCommands"] != false || len(stringList(object["customDirectories"])) != 2 {
		t.Fatalf("legacy object must be preserved: %v", root)
	}
	if err := svc.RemovePath("skills", "./a"); err != nil {
		t.Fatal(err)
	}
	root, _, _ = readObjectStrict(path)
	object, _ = root["skills"].(map[string]any)
	if object == nil || object["enableSkillCommands"] != false || len(stringList(object["customDirectories"])) != 1 {
		t.Fatalf("legacy object after remove: %v", root)
	}
}

func TestExtensionDiscoveryMirrorsPi(t *testing.T) {
	agent := setupAgent(t)
	ext := filepath.Join(agent, "extensions")
	writeFile(t, filepath.Join(ext, "tool.ts"), "export default () => {}\n")
	writeFile(t, filepath.Join(ext, "ignored.mjs"), "export default () => {}\n")
	writeFile(t, filepath.Join(ext, "README.md"), "docs")
	writeFile(t, filepath.Join(ext, "lib", "helper.ts"), "export const x = 1;\n")
	writeFile(t, filepath.Join(ext, "pkg", "package.json"), `{"pi":{"extensions":["./src/index.ts"]}}`)
	writeFile(t, filepath.Join(ext, "pkg", "src", "index.ts"), "export default () => {}\n")
	snap, err := New(nil, nil).Inspect("")
	if err != nil {
		t.Fatal(err)
	}
	var names []string
	for _, item := range snap.Extensions {
		names = append(names, item.Name)
	}
	if strings.Join(names, ",") != "pkg,tool" {
		t.Fatalf("extensions: %v", names)
	}
}

func TestConfiguredMarkdownSkillAndBuiltinExtension(t *testing.T) {
	agent := setupAgent(t)
	writeFile(t, filepath.Join(agent, "settings.json"), `{"skills":["./notes.md"],"extensions":["builtin:mcp","./tools.mjs"]}`)
	writeFile(t, filepath.Join(agent, "notes.md"), "---\nname: notes\ndescription: >-\n  A standalone\n  skill.\n---\n")
	writeFile(t, filepath.Join(agent, "tools.mjs"), "export default () => {}\n")
	snap, err := New(nil, nil).Inspect("")
	if err != nil {
		t.Fatal(err)
	}
	if len(snap.Skills) != 1 || snap.Skills[0].Name != "notes" || snap.Skills[0].Description != "A standalone skill." || !snap.Skills[0].Active {
		t.Fatalf("markdown skill: %+v", snap.Skills)
	}
	if len(snap.Extensions) != 1 || snap.Extensions[0].Name != "tools" || snap.Extensions[0].Active {
		t.Fatalf("configured extension: %+v", snap.Extensions)
	}
}

func TestStaleSettingsLockIsReplaced(t *testing.T) {
	agent := setupAgent(t)
	writeFile(t, filepath.Join(agent, "settings.json"), "{}")
	lock := filepath.Join(agent, "settings.json.lock")
	if err := os.Mkdir(lock, 0o700); err != nil {
		t.Fatal(err)
	}
	old := time.Now().Add(-time.Minute)
	if err := os.Chtimes(lock, old, old); err != nil {
		t.Fatal(err)
	}
	if err := New(nil, nil).AddPath("skills", "./x"); err != nil {
		t.Fatalf("a stale lock must be replaced: %v", err)
	}
	if _, err := os.Stat(lock); !os.IsNotExist(err) {
		t.Fatalf("the lock must be released: %v", err)
	}
}

func TestFingerprintTracksUserMCP(t *testing.T) {
	agent := setupAgent(t)
	path := filepath.Join(agent, "mcp.json")
	writeFile(t, path, `{"mcpServers":{"docs":{"url":"https://a.example/mcp"}}}`)
	svc := New(nil, nil)
	one, err := svc.Inspect("")
	if err != nil {
		t.Fatal(err)
	}
	writeFile(t, path, `{"mcpServers":{"docs":{"url":"https://b.example/mcp"}}}`)
	two, err := svc.Inspect("")
	if err != nil {
		t.Fatal(err)
	}
	if one.Fingerprint == two.Fingerprint {
		t.Fatal("a user MCP change must change the fingerprint")
	}
}

func TestAddPathCreatesMissingAgentDir(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "new-agent")
	t.Setenv("PI_CODING_AGENT_DIR", dir)
	ostest.SetHome(t, t.TempDir())
	if err := New(nil, nil).AddPath("skills", "./x"); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(dir, "settings.json")); err != nil {
		t.Fatal(err)
	}
}

func TestParseModelsRequiresHeader(t *testing.T) {
	if models := parseModels("No models available. Use /login to add a provider.\n"); len(models) != 0 {
		t.Fatalf("models: %+v", models)
	}
}

func TestSettingsWithBOM(t *testing.T) {
	agent := setupAgent(t)
	writeFile(t, filepath.Join(agent, "settings.json"), "\ufeff"+`{"defaultProvider":"lab","defaultModel":"fast"}`)
	snap, err := New(nil, nil).Inspect("")
	if err != nil {
		t.Fatal(err)
	}
	if snap.Defaults.Provider != "lab" || snap.Defaults.Model != "fast" {
		t.Fatalf("defaults: %+v", snap.Defaults)
	}
}

func TestSetDefaultsRejectsHalfState(t *testing.T) {
	setupAgent(t)
	if err := New(nil, nil).SetDefaults("lab", "", ""); err == nil {
		t.Fatal("a provider without a model must be rejected")
	}
	if err := New(nil, nil).SetDefaults("", "fast", ""); err == nil {
		t.Fatal("a model without a provider must be rejected")
	}
}

func TestSaveProviderRejectsClearAndNewKey(t *testing.T) {
	setupAgent(t)
	err := New(nil, nil).SaveProvider(ProviderInput{
		ID: "lab", BaseURL: "https://lab.example/v1", ClearKey: true, APIKey: "new",
		Models: []ProviderModel{{ID: "fast"}},
	})
	if err == nil {
		t.Fatal("clear and a new key must conflict")
	}
}

func TestProjectDefaultsAreReportedSeparately(t *testing.T) {
	agent := setupAgent(t)
	writeFile(t, filepath.Join(agent, "settings.json"), `{"defaultProvider":"user","defaultModel":"user-model"}`)
	ws := t.TempDir()
	writeFile(t, filepath.Join(ws, ".pi", "settings.json"), `{"defaultProvider":"project","defaultModel":"project-model"}`)
	store, err := settings.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	if err := store.Update(func(c *settings.Settings) error {
		c.Trust[ws] = settings.TrustTrusted
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	snap, err := New(store, nil).Inspect(ws)
	if err != nil {
		t.Fatal(err)
	}
	if !snap.Trusted || snap.Defaults.Provider != "user" || snap.Defaults.Model != "user-model" {
		t.Fatalf("user defaults: %+v", snap.Defaults)
	}
	if snap.ProjectDefaults == nil || snap.ProjectDefaults.Provider != "project" || snap.ProjectDefaults.Model != "project-model" {
		t.Fatalf("project defaults: %+v", snap.ProjectDefaults)
	}
}

func TestInspectFindsMarkdownAndSymlinkedSkills(t *testing.T) {
	agent := setupAgent(t)
	writeFile(t, filepath.Join(agent, "skills", "notes.md"), "---\nname: notes\ndescription: standalone\n---\n")
	target := t.TempDir()
	writeFile(t, filepath.Join(target, "SKILL.md"), "---\nname: team\ndescription: shared\n---\n")
	if err := os.Symlink(target, filepath.Join(agent, "skills", "team")); err != nil {
		t.Skipf("symlink not available: %v", err)
	}
	snap, err := New(nil, nil).Inspect("")
	if err != nil {
		t.Fatal(err)
	}
	var names []string
	for _, skill := range snap.Skills {
		names = append(names, skill.Name)
	}
	if strings.Join(names, ",") != "notes,team" {
		t.Fatalf("skills: %v", names)
	}
}

func TestSkillsWithoutDescriptionAreNotListed(t *testing.T) {
	agent := setupAgent(t)
	writeFile(t, filepath.Join(agent, "skills", "README.md"), "# Notes\n")
	writeFile(t, filepath.Join(agent, "skills", "good", "SKILL.md"), "---\nname: good\ndescription: Works.\n---\n")
	writeFile(t, filepath.Join(agent, "settings.json"), `{"skills":["./skills/bad"]}`)
	writeFile(t, filepath.Join(agent, "skills", "bad", "SKILL.md"), "---\nname: bad\n---\n")
	snap, err := New(nil, nil).Inspect("")
	if err != nil {
		t.Fatal(err)
	}
	var found []Resource
	for _, skill := range snap.Skills {
		if skill.Ref != "" {
			found = append(found, skill)
		}
	}
	if len(found) != 1 || found[0].Name != "bad" || found[0].Active {
		t.Fatalf("configured invalid skill: %+v", found)
	}
	for _, skill := range snap.Skills {
		if skill.Name == "README" || skill.Name == "bad" && skill.Active {
			t.Fatalf("invalid skill listed: %+v", snap.Skills)
		}
	}
}

func TestSaveProviderKeepsDanglingSymlink(t *testing.T) {
	agent := setupAgent(t)
	target := filepath.Join(t.TempDir(), "models.json")
	link := filepath.Join(agent, "models.json")
	if err := os.Symlink(target, link); err != nil {
		t.Skipf("symlink not available: %v", err)
	}
	err := New(nil, nil).SaveProvider(ProviderInput{
		ID: "lab", Create: true, BaseURL: "https://lab.example/v1",
		Models: []ProviderModel{{ID: "fast"}},
	})
	if err != nil {
		t.Fatal(err)
	}
	info, err := os.Lstat(link)
	if err != nil || info.Mode()&os.ModeSymlink == 0 {
		t.Fatalf("the link must stay a symlink: %v %v", info, err)
	}
	if _, err := os.Stat(target); err != nil {
		t.Fatalf("the target must be created: %v", err)
	}
}

func trustedStore(t *testing.T, workspaces ...string) *settings.Store {
	t.Helper()
	store, err := settings.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	if err := store.Update(func(c *settings.Settings) error {
		for _, ws := range workspaces {
			c.Trust[ws] = settings.TrustTrusted
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	return store
}

func findResource(list []Resource, path string) *Resource {
	for i := range list {
		if filepath.Clean(list[i].Path) == filepath.Clean(path) {
			return &list[i]
		}
	}
	return nil
}

func TestDeclaredDiscoveredResourceStaysRemovable(t *testing.T) {
	agent := setupAgent(t)
	skill := filepath.Join(agent, "skills", "review")
	writeFile(t, filepath.Join(skill, "SKILL.md"), "---\nname: review\ndescription: Review code.\n---\n")
	extension := filepath.Join(agent, "extensions", "tool.ts")
	writeFile(t, extension, "export default () => {}\n")
	svc := New(nil, nil)
	if err := svc.AddPath("skills", "./skills/review"); err != nil {
		t.Fatal(err)
	}
	if err := svc.AddPath("extensions", extension); err != nil {
		t.Fatal(err)
	}
	snap, err := svc.Inspect("")
	if err != nil {
		t.Fatal(err)
	}
	if len(snap.Skills) != 1 || snap.Skills[0].Source != "user" || snap.Skills[0].UserRef != "./skills/review" {
		t.Fatalf("declared skill must attach to the discovered row: %+v", snap.Skills)
	}
	if len(snap.Extensions) != 1 || snap.Extensions[0].Source != "user" || snap.Extensions[0].UserRef != extension {
		t.Fatalf("declared extension must attach to the discovered row: %+v", snap.Extensions)
	}
	if err := svc.RemovePath("skills", snap.Skills[0].UserRef); err != nil {
		t.Fatal(err)
	}
	if err := svc.RemovePath("extensions", snap.Extensions[0].UserRef); err != nil {
		t.Fatal(err)
	}
	root, _, _ := readObjectStrict(filepath.Join(agent, "settings.json"))
	if _, ok := root["skills"]; ok {
		t.Fatalf("skill declaration must be removed: %v", root)
	}
	if _, ok := root["extensions"]; ok {
		t.Fatalf("extension declaration must be removed: %v", root)
	}
	snap, err = svc.Inspect("")
	if err != nil {
		t.Fatal(err)
	}
	if len(snap.Skills) != 1 || snap.Skills[0].Source != "user" || snap.Skills[0].UserRef != "" || !snap.Skills[0].Active {
		t.Fatalf("skill must stay discovered: %+v", snap.Skills)
	}
	if len(snap.Extensions) != 1 || snap.Extensions[0].Source != "user" || snap.Extensions[0].UserRef != "" || !snap.Extensions[0].Active {
		t.Fatalf("extension must stay discovered: %+v", snap.Extensions)
	}
}

func TestDeclaredFolderOfDiscoveredResourcesKeepsFolderRow(t *testing.T) {
	agent := setupAgent(t)
	for _, name := range []string{"a", "b"} {
		writeFile(t, filepath.Join(agent, "skills", name, "SKILL.md"), "---\nname: "+name+"\ndescription: Skill "+name+".\n---\n")
		writeFile(t, filepath.Join(agent, "extensions", name+".ts"), "export default () => {}\n")
	}
	writeFile(t, filepath.Join(agent, "settings.json"), `{"skills":["./skills"],"extensions":["./extensions"]}`)
	snap, err := New(nil, nil).Inspect("")
	if err != nil {
		t.Fatal(err)
	}
	for kind, list := range map[string][]Resource{"skills": snap.Skills, "extensions": snap.Extensions} {
		var removable []Resource
		for _, item := range list {
			if item.UserRef != "" {
				removable = append(removable, item)
			}
		}
		if len(list) != 3 || len(removable) != 1 || removable[0].UserRef != "./"+kind ||
			filepath.Clean(removable[0].Path) != filepath.Join(agent, kind) {
			t.Fatalf("%s: a declared folder must keep one removable folder row: %+v", kind, list)
		}
		// pi loads the folder's resources from its own folder, so the folder
		// row is active and removing it keeps them loaded.
		if !removable[0].Active || !removable[0].StillDiscovered {
			t.Fatalf("%s: folder row must be active and still discovered: %+v", kind, removable[0])
		}
	}
}

func TestDeclaredFolderOfNewResourcesStopsLoadingOnRemove(t *testing.T) {
	agent := setupAgent(t)
	writeFile(t, filepath.Join(agent, "team", "skills", "a", "SKILL.md"), "---\nname: a\ndescription: Skill a.\n---\n")
	writeFile(t, filepath.Join(agent, "team", "extensions", "a.ts"), "export default () => {}\n")
	writeFile(t, filepath.Join(agent, "settings.json"), `{"skills":["./team/skills"],"extensions":["./team/extensions"]}`)
	snap, err := New(nil, nil).Inspect("")
	if err != nil {
		t.Fatal(err)
	}
	for kind, list := range map[string][]Resource{"skills": snap.Skills, "extensions": snap.Extensions} {
		if len(list) != 1 || list[0].UserRef != "./team/"+kind || !list[0].Active || list[0].StillDiscovered {
			t.Fatalf("%s: a resource only the declaration loads: %+v", kind, list)
		}
	}
}

func TestDeclaredSkillFileAttachesToDiscoveredSkill(t *testing.T) {
	agent := setupAgent(t)
	skill := filepath.Join(agent, "skills", "review")
	writeFile(t, filepath.Join(skill, "SKILL.md"), "---\nname: review\ndescription: Review code.\n---\n")
	writeFile(t, filepath.Join(agent, "settings.json"), `{"skills":["./skills/review/SKILL.md"]}`)
	snap, err := New(nil, nil).Inspect("")
	if err != nil {
		t.Fatal(err)
	}
	if len(snap.Skills) != 1 || snap.Skills[0].Source != "user" ||
		snap.Skills[0].UserRef != "./skills/review/SKILL.md" || !snap.Skills[0].StillDiscovered {
		t.Fatalf("a declared SKILL.md must attach to its skill row: %+v", snap.Skills)
	}
}

func TestExactDeclarationInsideDeclaredFolderIsRemovable(t *testing.T) {
	agent := setupAgent(t)
	team := filepath.Join(agent, "team")
	writeFile(t, filepath.Join(team, "skills", "x", "SKILL.md"), "---\nname: x\ndescription: Skill x.\n---\n")
	writeFile(t, filepath.Join(team, "extensions", "x.ts"), "export default () => {}\n")
	writeFile(t, filepath.Join(agent, "settings.json"),
		`{"skills":["./team/skills","./team/skills/x"],"extensions":["./team/extensions","./team/extensions/x.ts"]}`)
	svc := New(nil, nil)
	snap, err := svc.Inspect("")
	if err != nil {
		t.Fatal(err)
	}
	for kind, list := range map[string][]Resource{"skills": snap.Skills, "extensions": snap.Extensions} {
		exactRef := "./team/skills/x"
		if kind == "extensions" {
			exactRef = "./team/extensions/x.ts"
		}
		x := findResource(list, filepath.Join(agent, filepath.FromSlash(exactRef)))
		folder := findResource(list, filepath.Join(team, kind))
		if len(list) != 2 || x == nil || folder == nil {
			t.Fatalf("%s: want the resource row and the folder row: %+v", kind, list)
		}
		if x.UserRef != exactRef || !x.StillDiscovered || !x.Active {
			t.Fatalf("%s: the exact declaration must own its row: %+v", kind, x)
		}
		if folder.UserRef != "./team/"+kind || !folder.StillDiscovered || !folder.Active {
			t.Fatalf("%s: the folder declaration must keep a row: %+v", kind, folder)
		}
	}
	if err := svc.RemovePath("skills", "./team/skills/x"); err != nil {
		t.Fatal(err)
	}
	root, _, _ := readObjectStrict(filepath.Join(agent, "settings.json"))
	if got := stringList(root["skills"]); len(got) != 1 || got[0] != "./team/skills" {
		t.Fatalf("only the exact declaration must be removed: %v", got)
	}
}

func TestProjectDeclarationDoesNotMakeUserRowRemovable(t *testing.T) {
	agent := setupAgent(t)
	skill := filepath.Join(agent, "skills", "review")
	writeFile(t, filepath.Join(skill, "SKILL.md"), "---\nname: review\ndescription: Review code.\n---\n")
	extension := filepath.Join(agent, "extensions", "tool.ts")
	writeFile(t, extension, "export default () => {}\n")
	ws := t.TempDir()
	writeFile(t, filepath.Join(ws, ".pi", "settings.json"), `{"skills":[`+ostest.JSONPath(skill)+`],"extensions":[`+ostest.JSONPath(extension)+`]}`)
	snap, err := New(trustedStore(t, ws), nil).Inspect(ws)
	if err != nil {
		t.Fatal(err)
	}
	if !snap.Trusted {
		t.Fatal("workspace must be trusted")
	}
	if row := findResource(snap.Skills, skill); row == nil || row.Source != "user" || row.UserRef != "" {
		t.Fatalf("project declaration must not attach a user ref: %+v", snap.Skills)
	}
	if row := findResource(snap.Extensions, extension); row == nil || row.Source != "user" || row.UserRef != "" {
		t.Fatalf("project declaration must not attach a user ref: %+v", snap.Extensions)
	}
}

func TestUserDeclarationOfProjectResourceIsRemovable(t *testing.T) {
	agent := setupAgent(t)
	ws := t.TempDir()
	skill := filepath.Join(ws, ".pi", "skills", "local")
	writeFile(t, filepath.Join(skill, "SKILL.md"), "---\nname: local\ndescription: Project skill.\n---\n")
	extension := filepath.Join(ws, ".pi", "extensions", "local.ts")
	writeFile(t, extension, "export default () => {}\n")
	svc := New(trustedStore(t, ws), nil)
	if err := svc.AddPath("skills", skill); err != nil {
		t.Fatal(err)
	}
	if err := svc.AddPath("extensions", extension); err != nil {
		t.Fatal(err)
	}
	snap, err := svc.Inspect(ws)
	if err != nil {
		t.Fatal(err)
	}
	row := findResource(snap.Skills, skill)
	if row == nil || row.Source != "project" || !row.Project || row.UserRef != skill {
		t.Fatalf("user declaration must attach to the project row: %+v", snap.Skills)
	}
	ext := findResource(snap.Extensions, extension)
	if ext == nil || ext.Source != "project" || !ext.Project || ext.UserRef != extension {
		t.Fatalf("user declaration must attach to the project row: %+v", snap.Extensions)
	}
	if err := svc.RemovePath("skills", row.UserRef); err != nil {
		t.Fatal(err)
	}
	root, _, _ := readObjectStrict(filepath.Join(agent, "settings.json"))
	if _, ok := root["skills"]; ok {
		t.Fatalf("skill declaration must be removed: %v", root)
	}
}

func TestSetDefaultsKeepsUnknownNumbersExact(t *testing.T) {
	agent := setupAgent(t)
	path := filepath.Join(agent, "settings.json")
	writeFile(t, path, `{"defaultProvider":"old","defaultModel":"m","custom":{"big":9007199254740993,"tiny":1e-7,"list":[1.50,-0,12345678901234567890]}}`)
	if err := New(nil, nil).SetDefaults("lab", "fast", ""); err != nil {
		t.Fatal(err)
	}
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	for _, literal := range []string{"9007199254740993", "1e-7", "1.50", "-0", "12345678901234567890", `"lab"`} {
		if !strings.Contains(string(data), literal) {
			t.Fatalf("%s missing after save: %s", literal, data)
		}
	}
}

// An unedited count keeps its text (1e5, 128000.0) while it reads as an
// integer.
func TestSaveProviderKeepsUnknownNumbersExact(t *testing.T) {
	agent := setupAgent(t)
	path := filepath.Join(agent, "models.json")
	writeFile(t, path, `{
  // JSONC, as pi accepts
  "providers": {
    "lab": {
      "baseUrl": "https://lab.example/v1",
      "limits": {"big": 9007199254740993, "tiny": 1e-7},
      "models": [
        {"id": "fast", "contextWindow": 1e5, "cost": {"input": 0.0000001}},
        {"id": "slow", "maxTokens": 128000.0},
      ],
    },
  },
}`)
	svc := New(nil, nil)
	snap, err := svc.Inspect("")
	if err != nil {
		t.Fatal(err)
	}
	if len(snap.Providers) != 1 || len(snap.Providers[0].Models) != 2 {
		t.Fatalf("providers: %+v", snap.Providers)
	}
	models := snap.Providers[0].Models
	if models[0].ID != "fast" || models[0].ContextWindow != 100000 || models[1].ID != "slow" || models[1].MaxTokens != 128000 {
		t.Fatalf("token counts must read as integers: %+v", models)
	}
	if err := saveLoaded(svc, ProviderInput{ID: "lab", BaseURL: "https://lab.example/v1", Models: editable(models)}); err != nil {
		t.Fatal(err)
	}
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	for _, literal := range []string{"9007199254740993", "1e-7", "0.0000001", `"contextWindow": 1e5`, `"maxTokens": 128000.0`} {
		if !strings.Contains(string(data), literal) {
			t.Fatalf("%s missing after save: %s", literal, data)
		}
	}
	snap, err = svc.Inspect("")
	if err != nil {
		t.Fatal(err)
	}
	if got := snap.Providers[0].Models; got[0].ContextWindow != 100000 || got[1].MaxTokens != 128000 {
		t.Fatalf("token counts after save: %+v", got)
	}
}

func TestWritesRefuseTrailingData(t *testing.T) {
	agent := setupAgent(t)
	settingsPath := filepath.Join(agent, "settings.json")
	modelsPath := filepath.Join(agent, "models.json")
	const settingsText = `{"defaultProvider":"old"} {"defaultProvider":"other"}`
	const modelsText = `{"providers":{}} trailing`
	writeFile(t, settingsPath, settingsText)
	writeFile(t, modelsPath, modelsText)
	svc := New(nil, nil)
	if err := svc.SetDefaults("lab", "fast", ""); err == nil {
		t.Fatal("settings with trailing data must stop the write")
	}
	if err := svc.SaveProvider(ProviderInput{ID: "lab", BaseURL: "https://lab.example/v1", Models: []ProviderModel{{ID: "fast"}}}); err == nil {
		t.Fatal("models with trailing data must stop the write")
	}
	if data, _ := os.ReadFile(settingsPath); string(data) != settingsText {
		t.Fatalf("settings changed: %s", data)
	}
	if data, _ := os.ReadFile(modelsPath); string(data) != modelsText {
		t.Fatalf("models changed: %s", data)
	}
}

func TestFingerprintIgnoresProjectMCPOverrides(t *testing.T) {
	agent := setupAgent(t)
	writeFile(t, filepath.Join(agent, "mcp.json"), `{"mcpServers":{"docs":{"command":"personal"}}}`)
	plain := t.TempDir()
	override := t.TempDir()
	writeFile(t, filepath.Join(override, ".pi", "mcp.json"), `{"mcpServers":{"docs":{"command":"project"}}}`)
	untrusted := t.TempDir()
	writeFile(t, filepath.Join(untrusted, ".pi", "mcp.json"), `{"mcpServers":{"docs":{"command":"other"},"extra":{"url":"https://x.example"}}}`)
	svc := New(trustedStore(t, plain, override), nil)

	base, err := svc.Inspect(plain)
	if err != nil {
		t.Fatal(err)
	}
	for _, ws := range []string{override, untrusted, ""} {
		snap, err := svc.Inspect(ws)
		if err != nil {
			t.Fatal(err)
		}
		if snap.Fingerprint != base.Fingerprint {
			t.Fatalf("workspace %q changed the personal fingerprint", ws)
		}
		if len(snap.UserMCP) != 1 || snap.UserMCP[0].Command != "personal" || snap.UserMCP[0].Source != "user" {
			t.Fatalf("workspace %q personal MCP = %+v", ws, snap.UserMCP)
		}
	}
	// Adding and changing the override keeps the fingerprint.
	writeFile(t, filepath.Join(override, ".pi", "mcp.json"), `{"mcpServers":{"docs":{"command":"changed","enabled":false},"added":{"command":"x"}}}`)
	changed, err := svc.Inspect(override)
	if err != nil {
		t.Fatal(err)
	}
	if changed.Fingerprint != base.Fingerprint {
		t.Fatal("changing a project override changed the personal fingerprint")
	}
	// Editing the overridden personal server changes it.
	writeFile(t, filepath.Join(agent, "mcp.json"), `{"mcpServers":{"docs":{"command":"personal-v2"}}}`)
	edited, err := svc.Inspect(override)
	if err != nil {
		t.Fatal(err)
	}
	if edited.Fingerprint == base.Fingerprint {
		t.Fatal("editing an overridden personal server must change the fingerprint")
	}
	if len(edited.MCP) != 2 || edited.MCP[1].Source != "project" || edited.MCP[1].Command != "changed" {
		t.Fatalf("the trusted override must still be shown: %+v", edited.MCP)
	}
}

func TestModelsUsesResolvedExecutable(t *testing.T) {
	type result struct {
		models []AvailableModel
		err    error
	}
	r := probetest.HeldOutput(t, "provider  model\nlab       fast\n", func(pi string) func() result {
		svc := New(nil, func(context.Context) (string, error) { return pi, nil })
		return func() result {
			models, err := svc.Models()
			return result{models, err}
		}
	})
	if r.err != nil || len(r.models) != 1 || r.models[0].Provider != "lab" || r.models[0].ID != "fast" {
		t.Fatalf("Models = %+v, %v", r.models, r.err)
	}

	refused := New(nil, func(context.Context) (string, error) {
		return "", errors.New("pi is not ready: pi 0.1.0 is outside the supported range")
	})
	if _, err := refused.Models(); err == nil || !strings.Contains(err.Error(), "outside the supported range") {
		t.Fatalf("Models ran without a compatible pi: %v", err)
	}
}

func TestSettingsWriteKeepsMode(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("permission bits are POSIX only")
	}
	agent := setupAgent(t)
	path := filepath.Join(agent, "settings.json")
	if err := New(nil, nil).AddPath("skills", "./a"); err != nil {
		t.Fatal(err)
	}
	if info, err := os.Stat(path); err != nil || info.Mode().Perm() != 0o644 {
		t.Fatalf("a new settings.json must be 0644: %v %v", info, err)
	}
	if err := os.Chmod(path, 0o640); err != nil {
		t.Fatal(err)
	}
	if err := New(nil, nil).AddPath("skills", "./b"); err != nil {
		t.Fatal(err)
	}
	if info, err := os.Stat(path); err != nil || info.Mode().Perm() != 0o640 {
		t.Fatalf("settings.json must keep its mode: %v %v", info, err)
	}
	if _, err := os.Stat(path + ".lock"); !os.IsNotExist(err) {
		t.Fatalf("the lock must be released: %v", err)
	}
}

// A settings.json linked to a differently named file in a dotfile repository
// is still pi's settings file: it keeps its mode instead of becoming private.
func TestLinkedSettingsKeepsModeOfTarget(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("permission bits are POSIX only")
	}
	agent := setupAgent(t)
	repo := t.TempDir()
	target := filepath.Join(repo, "pi-settings.json")
	writeFile(t, target, "{}")
	if err := os.Chmod(target, 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(target, filepath.Join(agent, "settings.json")); err != nil {
		t.Skip("symlinks unavailable:", err)
	}
	if err := New(nil, nil).AddPath("skills", "./a"); err != nil {
		t.Fatal(err)
	}
	if info, err := os.Stat(target); err != nil || info.Mode().Perm() != 0o644 {
		t.Fatalf("linked settings must keep 0644: %v %v", info, err)
	}
}

func TestConcurrentProviderSavesKeepAll(t *testing.T) {
	agent := setupAgent(t)
	path := filepath.Join(agent, "models.json")
	svc := New(nil, nil)
	errs := make(chan error, 10)
	for i := range 10 {
		go func() {
			errs <- svc.SaveProvider(ProviderInput{
				ID: "p" + strconv.Itoa(i), Create: true, BaseURL: "https://lab.example/v1",
				Models: []ProviderModel{{ID: "fast"}},
			})
		}()
	}
	for range 10 {
		if err := <-errs; err != nil {
			t.Fatal(err)
		}
	}
	root, _, err := readModels(path)
	if err != nil {
		t.Fatal(err)
	}
	providers, _ := root["providers"].(map[string]any)
	if len(providers) != 10 {
		t.Fatalf("providers = %d, want 10", len(providers))
	}
	if _, err := os.Stat(path + ".lock"); !os.IsNotExist(err) {
		t.Fatalf("the lock must be released: %v", err)
	}
}

// commentedModels is the shared JSONC fixture for the models.json edit tests.
// "// local providers" sits directly above "first", so hujson treats it as
// that provider's comment; the section comment is separated by blank lines.
const commentedModels = `{
  // brandy test fixture
  "providers": {
    // local providers
    "first": {
      "baseUrl": "http://127.0.0.1:1/v1",
      "models": [{"id": "one"}]
    },
    // keep endpoint
    "keep": {
      "baseUrl": "https://keep.example/v1",
      "headers": {"X-Team": "a"},
      "cost": 1e3,
      "models": [{"id": "k1"}],
    },

    // section: remote providers

    // lab provider
    "lab": {
      "baseUrl": "https://lab.example/v1", // endpoint
      "models": [
        // fast model
        {"id": "fast", "name": "Fast"},
        {"id": "slow"}, // slow note
      ],
    },
  },
}
`

// editModels writes fixture (unless it is missingFile), runs edit, and
// returns the resulting models.json.
func editModels(t *testing.T, fixture string, edit func(*Service) error) string {
	t.Helper()
	agent := setupAgent(t)
	path := filepath.Join(agent, "models.json")
	if fixture != missingFile {
		writeFile(t, path, fixture)
	}
	if err := edit(New(nil, nil)); err != nil {
		t.Fatal(err)
	}
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	return string(data)
}

const missingFile = "\x00missing"

// replaced returns s with old replaced once by new, failing when old is not
// in s, so a golden built from the fixture cannot silently match it.
func replaced(t *testing.T, s, old, new string) string {
	t.Helper()
	if strings.Count(s, old) != 1 {
		t.Fatalf("golden anchor %q must occur once", old)
	}
	return strings.Replace(s, old, new, 1)
}

func assertGolden(t *testing.T, got, want string) {
	t.Helper()
	if got != want {
		t.Fatalf("models.json:\n%s\nwant:\n%s", got, want)
	}
}

func labModels(models ...ProviderModel) func(*Service) error {
	return func(s *Service) error {
		return saveLoaded(s, ProviderInput{ID: "lab", BaseURL: "https://lab.example/v1", Models: models})
	}
}

func TestModelsAddAppends(t *testing.T) {
	t.Run("provider", func(t *testing.T) {
		got := editModels(t, commentedModels, func(s *Service) error {
			return s.SaveProvider(ProviderInput{
				ID: "new", Create: true, BaseURL: "https://new.example/v1",
				Models: []ProviderModel{{ID: "m1", Reasoning: true}},
			})
		})
		want := replaced(t, commentedModels, `        {"id": "slow"}, // slow note
      ],
    },
`, `        {"id": "slow"}, // slow note
      ],
    },
    "new": {
      "baseUrl": "https://new.example/v1",
      "models": [
        {
          "id": "m1",
          "reasoning": true
        }
      ]
    },
`)
		assertGolden(t, got, want)
	})
	t.Run("model after a trailing comment", func(t *testing.T) {
		got := editModels(t, commentedModels, labModels(
			ProviderModel{ID: "fast", Name: "Fast"}, ProviderModel{ID: "slow"}, ProviderModel{ID: "mid", ContextWindow: 8000},
		))
		want := replaced(t, commentedModels, `        {"id": "slow"}, // slow note
`, `        {"id": "slow"}, // slow note
        {
          "contextWindow": 8000,
          "id": "mid"
        },
`)
		assertGolden(t, got, want)
	})
}

func TestModelsAddIntoEmpty(t *testing.T) {
	want := `{
  "providers": {
    "new": {
      "baseUrl": "https://new.example/v1",
      "models": [
        {
          "id": "m1"
        }
      ]
    }
  }
}
`
	for name, fixture := range map[string]string{"object": "{}\n", "missing": missingFile, "empty": "", "blank": " \n\n"} {
		t.Run(name, func(t *testing.T) {
			got := editModels(t, fixture, func(s *Service) error {
				return s.SaveProvider(ProviderInput{
					ID: "new", Create: true, BaseURL: "https://new.example/v1",
					Models: []ProviderModel{{ID: "m1"}},
				})
			})
			assertGolden(t, got, want)
		})
	}
}

func TestModelsMoveKeepsComments(t *testing.T) {
	// The last model moves to the front: each comment follows its model, and
	// the array keeps its trailing comma.
	got := editModels(t, commentedModels, labModels(ProviderModel{ID: "slow"}, ProviderModel{ID: "fast", Name: "Fast"}))
	want := replaced(t, commentedModels, `        // fast model
        {"id": "fast", "name": "Fast"},
        {"id": "slow"}, // slow note
`, `        {"id": "slow"}, // slow note
        // fast model
        {"id": "fast", "name": "Fast"},
`)
	assertGolden(t, got, want)
}

func TestModelsEditKeepsComments(t *testing.T) {
	t.Run("values", func(t *testing.T) {
		got := editModels(t, commentedModels, func(s *Service) error {
			return saveLoaded(s, ProviderInput{
				ID: "lab", BaseURL: "https://lab2.example/v1",
				Models: []ProviderModel{{ID: "fast", Name: "Faster"}, {ID: "slow"}},
			})
		})
		want := replaced(t, commentedModels, `"https://lab.example/v1"`, `"https://lab2.example/v1"`)
		want = replaced(t, want, `"name": "Fast"`, `"name": "Faster"`)
		assertGolden(t, got, want)
	})
	t.Run("drop the last model", func(t *testing.T) {
		// Its trailing comment goes with it; the comma style stays.
		got := editModels(t, commentedModels, labModels(ProviderModel{ID: "fast", Name: "Fast"}))
		want := replaced(t, commentedModels, `        {"id": "slow"}, // slow note
`, "")
		assertGolden(t, got, want)
	})
}

func TestModelsRenameModelDropsItsComment(t *testing.T) {
	// The patch matches models by id, so a renamed model is a removal plus an
	// addition in the file: its fields move with it (PrevID), but the comment
	// written about the old id goes.
	got := editModels(t, commentedModels, labModels(ProviderModel{ID: "quick", Name: "Fast", PrevID: "fast"}, ProviderModel{ID: "slow", PrevID: "slow"}))
	want := replaced(t, commentedModels, `        // fast model
        {"id": "fast", "name": "Fast"},
`, `        {
          "id": "quick",
          "name": "Fast"
        },
`)
	assertGolden(t, got, want)
}

func TestModelsRemoveLastKeepsTrailingComma(t *testing.T) {
	// "keep" becomes last and keeps its comma, the closing brace keeps its
	// line, and the blank-line-separated section comment stays.
	got := editModels(t, commentedModels, func(s *Service) error { return s.RemoveProvider("lab") })
	want := replaced(t, commentedModels, `    // lab provider
    "lab": {
      "baseUrl": "https://lab.example/v1", // endpoint
      "models": [
        // fast model
        {"id": "fast", "name": "Fast"},
        {"id": "slow"}, // slow note
      ],
    },
`, "")
	assertGolden(t, got, want)
}

func TestModelsRemoveFirstTakesAttachedComment(t *testing.T) {
	got := editModels(t, commentedModels, func(s *Service) error { return s.RemoveProvider("first") })
	want := replaced(t, commentedModels, `    // local providers
    "first": {
      "baseUrl": "http://127.0.0.1:1/v1",
      "models": [{"id": "one"}]
    },
`, "")
	assertGolden(t, got, want)
}

func TestModelsPlainJSONEditIsMinimal(t *testing.T) {
	plain := `{
  "providers": {
    "lab": {
      "models": [
        {
          "id": "fast",
          "contextWindow": 128000
        }
      ],
      "baseUrl": "https://lab.example/v1",
      "api": "openai-completions"
    }
  }
}
`
	got := editModels(t, plain, func(s *Service) error {
		return saveLoaded(s, ProviderInput{
			ID: "lab", API: "openai-completions", BaseURL: "https://lab2.example/v1",
			Models: []ProviderModel{{ID: "fast", ContextWindow: 128000}},
		})
	})
	assertGolden(t, got, replaced(t, plain, "lab.example", "lab2.example"))
}

func TestModelsNumbersNormalised(t *testing.T) {
	// The saved int and bool equal the file's values, so they are not
	// rewritten, and an untouched 1e3 keeps its text.
	fixture := `{
  "providers": {
    "keep": {"baseUrl": "https://keep.example/v1", "cost": 1e3, "models": [{"id": "k1"}]},
    "lab": {
      "baseUrl": "https://lab.example/v1",
      "models": [{"id": "fast", "contextWindow": 128000, "maxTokens": 4096, "reasoning": true}]
    }
  }
}
`
	got := editModels(t, fixture, func(s *Service) error {
		return saveLoaded(s, ProviderInput{
			ID: "lab", BaseURL: "https://lab2.example/v1",
			Models: []ProviderModel{{ID: "fast", ContextWindow: 128000, MaxTokens: 4096, Reasoning: true}},
		})
	})
	assertGolden(t, got, replaced(t, fixture, "lab.example", "lab2.example"))
}

func TestModelsInvalidJSONCIsNotWritten(t *testing.T) {
	for name, fixture := range map[string]string{
		"block comment": "{\n  /* pi does not accept this */\n  \"providers\": {\"lab\": {\"baseUrl\": \"https://lab.example/v1\"}}\n}\n",
		"truncated":     "{\n  \"providers\": {\"lab\": {\"baseUrl\": ",
	} {
		t.Run(name, func(t *testing.T) {
			agent := setupAgent(t)
			path := filepath.Join(agent, "models.json")
			writeFile(t, path, fixture)
			svc := New(nil, nil)
			if err := svc.SaveProvider(ProviderInput{
				ID: "new", Create: true, BaseURL: "https://new.example/v1", Models: []ProviderModel{{ID: "m1"}},
			}); err == nil {
				t.Fatal("save must fail")
			}
			if err := svc.RemoveProvider("lab"); err == nil {
				t.Fatal("remove must fail")
			}
			data, err := os.ReadFile(path)
			if err != nil {
				t.Fatal(err)
			}
			if string(data) != fixture {
				t.Fatalf("file changed: %q", data)
			}
		})
	}
}

func TestInspectHasNoJSONCWarning(t *testing.T) {
	agent := setupAgent(t)
	writeFile(t, filepath.Join(agent, "models.json"), commentedModels)
	snap, err := New(nil, nil).Inspect("")
	if err != nil {
		t.Fatal(err)
	}
	if len(snap.Providers) != 3 {
		t.Fatalf("providers: %+v", snap.Providers)
	}
	if strings.Contains(strings.Join(snap.Warnings, "\n"), "models.json") {
		t.Fatalf("unexpected models.json warning: %v", snap.Warnings)
	}
}

func TestModelsEditThatDoesNotReadBackIsNotWritten(t *testing.T) {
	// The reader keeps the last of two duplicate keys and hujson edits the
	// first, so the read-back check must refuse the write.
	agent := setupAgent(t)
	path := filepath.Join(agent, "models.json")
	fixture := `{"providers": {"lab": {"baseUrl": "https://a.example"}, "lab": {"baseUrl": "https://b.example"}}}`
	writeFile(t, path, fixture)
	err := saveLoaded(New(nil, nil), ProviderInput{ID: "lab", BaseURL: "https://c.example"})
	if err == nil || !strings.Contains(err.Error(), "edit models.json") {
		t.Fatalf("err = %v", err)
	}
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if string(data) != fixture {
		t.Fatalf("file changed: %s", data)
	}
}

func TestModelsRemovingNeighboursKeepsSectionComment(t *testing.T) {
	t.Run("models", func(t *testing.T) {
		fixture := `{
  "providers": {
    "lab": {
      "baseUrl": "https://lab.example/v1",
      "models": [
        {"id": "a"}, // note a
        {"id": "b"}, // note b

        // section: slow models

        {"id": "c"}
      ]
    }
  }
}
`
		got := editModels(t, fixture, labModels(ProviderModel{ID: "c"}))
		want := replaced(t, fixture, `        {"id": "a"}, // note a
        {"id": "b"}, // note b
`, "")
		assertGolden(t, got, want)
	})
	t.Run("provider members", func(t *testing.T) {
		fixture := `{
  "providers": {
    "lab": {
      "name": "Lab", // display name
      "apiKey": "secret", // key

      // endpoint

      "baseUrl": "https://lab.example/v1",
      "models": [{"id": "c"}]
    }
  }
}
`
		got := editModels(t, fixture, func(s *Service) error {
			return saveLoaded(s, ProviderInput{
				ID: "lab", BaseURL: "https://lab.example/v1", ClearKey: true,
				Models: []ProviderModel{{ID: "c"}},
			})
		})
		want := replaced(t, fixture, `      "name": "Lab", // display name
      "apiKey": "secret", // key
`, "")
		assertGolden(t, got, want)
	})
}

func TestModelsCRLFFileKeepsCRLF(t *testing.T) {
	fixture := strings.ReplaceAll(`{
  // lab
  "providers": {
    "lab": {"baseUrl": "https://lab.example/v1", "models": [{"id": "a"}]}
  }
}
`, "\n", "\r\n")
	got := editModels(t, fixture, func(s *Service) error {
		return s.SaveProvider(ProviderInput{
			ID: "new", Create: true, BaseURL: "https://new.example/v1", Models: []ProviderModel{{ID: "m1"}},
		})
	})
	want := replaced(t, fixture, "\r\n  }\r\n}", strings.ReplaceAll(`,
    "new": {
      "baseUrl": "https://new.example/v1",
      "models": [
        {
          "id": "m1"
        }
      ]
    }
  }
}`, "\n", "\r\n"))
	assertGolden(t, got, want)
}
