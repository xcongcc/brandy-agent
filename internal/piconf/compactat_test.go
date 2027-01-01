package piconf

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"

	"brandy-agent/internal/settings"
)

func TestParseTokenCount(t *testing.T) {
	for text, want := range map[string]int{
		"512": 512, "200K": 200_000, "131.1K": 131_100, "1M": 1_000_000,
		"1.0M": 1_000_000, "2.1M": 2_100_000, "": 0, "-": 0, "0": 0, "-5K": 0, "abcK": 0,
	} {
		if got := parseTokenCount(text); got != want {
			t.Errorf("parseTokenCount(%q) = %d, want %d", text, got, want)
		}
	}
}

func TestCompactReserves(t *testing.T) {
	models := []AvailableModel{
		{Provider: "a", ID: "big", Context: "1M"},
		{Provider: "a", ID: "mid", Context: "200K"},
		{Provider: "a", ID: "small", Context: "32K"},
		{Provider: "a", ID: "unknown", Context: "-"},
	}
	got := compactReserves(map[string]any{}, 80, models)
	// 32K at 80% would be 25.6K, below 2 × 20K kept, so pi's limit stays.
	want := map[string]int{"a/big": 200_000, "a/mid": 40_000}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("reserves at 80%% = %v, want %v", got, want)
	}

	// The lower bound follows keepRecentTokens, the model override first:
	// 50% of 200K is below 2 × 60K, so a/mid gets no override.
	root := map[string]any{"compaction": map[string]any{
		"keepRecentTokens": 10_000,
		"reserveTokens":    20_000,
		"modelOverrides": map[string]any{
			"a/mid": map[string]any{"keepRecentTokens": 60_000},
		},
	}}
	got = compactReserves(root, 50, models)
	want = map[string]int{"a/big": 500_000}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("reserves at 50%% with overrides = %v, want %v", got, want)
	}
	// With 10K kept, 32K at 70% is above the bound, but its reserve of 9.6K
	// is not earlier than the ordinary 20K.
	got = compactReserves(root, 70, models)
	want = map[string]int{"a/big": 300_000, "a/mid": 60_000}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("reserves at 70%% with overrides = %v, want %v", got, want)
	}

	if got := compactReserves(map[string]any{}, 0, models); len(got) != 0 {
		t.Fatalf("off wrote reserves: %v", got)
	}
}

// The table in ADR-046: an override is written only where the chosen share
// is at least 2 × keepRecentTokens (40,000) and earlier than pi's own limit
// (window - 16,384). 0 means no override.
func TestCompactReservesByWindow(t *testing.T) {
	windows := []string{"32K", "64K", "128K", "200K", "1M"}
	want := map[int][]int{
		50: {0, 0, 64_000, 100_000, 500_000},
		60: {0, 0, 51_200, 80_000, 400_000},
		70: {0, 19_200, 38_400, 60_000, 300_000},
		80: {0, 0, 25_600, 40_000, 200_000},
		90: {0, 0, 0, 20_000, 100_000},
		95: {0, 0, 0, 0, 50_000},
	}
	var models []AvailableModel
	for _, window := range windows {
		models = append(models, AvailableModel{Provider: "p", ID: window, Context: window})
	}
	for percent, reserves := range want {
		got := compactReserves(map[string]any{}, percent, models)
		for i, window := range windows {
			reserve, written := got["p/"+window]
			if reserve != reserves[i] || written != (reserves[i] != 0) {
				t.Errorf("%s at %d%%: reserve %d (written %t), want %d", window, percent, reserve, written, reserves[i])
			}
		}
	}
}

func TestMergeCompactReservesKeepsTheUsersValues(t *testing.T) {
	var root map[string]any
	if err := json.Unmarshal([]byte(`{
  "theme": "dark",
  "compaction": {
    "keepRecentTokens": 30000,
    "modelOverrides": {
      "a/user": {"reserveTokens": 1234},
      "a/ours": {"reserveTokens": 100, "keepRecentTokens": 5000},
      "a/gone": {"reserveTokens": 300},
      "a/edited": {"reserveTokens": 999}
    }
  }
}`), &root); err != nil {
		t.Fatal(err)
	}
	owned := map[string]int{"a/ours": 100, "a/gone": 300, "a/edited": 400}
	want := map[string]int{"a/user": 50, "a/ours": 200, "a/new": 70, "a/edited": 80}
	next, result, err := mergeCompactReserves(root, want, owned)
	if err != nil {
		t.Fatal(err)
	}
	if wantOwned := map[string]int{"a/ours": 200, "a/new": 70}; !reflect.DeepEqual(next, wantOwned) {
		t.Fatalf("owned = %v, want %v", next, wantOwned)
	}
	if result.Applied != 2 || !reflect.DeepEqual(result.Kept, []string{"a/edited", "a/user"}) {
		t.Fatalf("result = %+v", result)
	}
	overrides := root["compaction"].(map[string]any)["modelOverrides"].(map[string]any)
	reserve := func(key string) any {
		entry, _ := overrides[key].(map[string]any)
		return entry["reserveTokens"]
	}
	if reserve("a/user") != float64(1234) || reserve("a/edited") != float64(999) {
		t.Fatalf("the user's values changed: %v", overrides)
	}
	if reserve("a/ours") != 200 || overrides["a/ours"].(map[string]any)["keepRecentTokens"] != float64(5000) {
		t.Fatalf("a/ours = %v", overrides["a/ours"])
	}
	if reserve("a/new") != 70 {
		t.Fatalf("a/new = %v", overrides["a/new"])
	}
	if _, ok := overrides["a/gone"]; ok {
		t.Fatalf("an override brandy wrote and no longer wants stayed: %v", overrides)
	}
	if root["theme"] != "dark" || root["compaction"].(map[string]any)["keepRecentTokens"] != float64(30000) {
		t.Fatalf("unrelated settings changed: %v", root)
	}

	// Turning it off removes only what brandy owns and drops empty objects.
	next, result, err = mergeCompactReserves(root, map[string]int{}, next)
	if err != nil || next != nil || result.Applied != 0 {
		t.Fatalf("off: owned %v, result %+v, err %v", next, result, err)
	}
	if _, ok := overrides["a/new"]; ok {
		t.Fatal("off kept a/new")
	}
	if _, ok := overrides["a/ours"].(map[string]any)["reserveTokens"]; ok {
		t.Fatal("off kept a/ours reserveTokens")
	}
	if len(overrides) != 3 {
		t.Fatalf("off removed the user's overrides: %v", overrides)
	}

	empty := map[string]any{}
	if _, _, err := mergeCompactReserves(empty, map[string]int{}, nil); err != nil {
		t.Fatal(err)
	}
	if len(empty) != 0 {
		t.Fatalf("an empty merge wrote %v", empty)
	}
	odd := map[string]any{"compaction": map[string]any{"modelOverrides": map[string]any{
		"a/text":   map[string]any{"reserveTokens": "lots"},
		"a/string": "x",
	}}}
	next, result, err = mergeCompactReserves(odd, map[string]int{"a/text": 5, "a/string": 6}, map[string]int{"a/gone": 1})
	if err != nil || next != nil || result.Applied != 0 || !reflect.DeepEqual(result.Kept, []string{"a/string", "a/text"}) {
		t.Fatalf("odd values: owned %v, result %+v, err %v", next, result, err)
	}
	oddOverrides := odd["compaction"].(map[string]any)["modelOverrides"].(map[string]any)
	if oddOverrides["a/text"].(map[string]any)["reserveTokens"] != "lots" || oddOverrides["a/string"] != "x" {
		t.Fatalf("odd values changed: %v", oddOverrides)
	}

	bad := map[string]any{"compaction": "x"}
	if _, _, err := mergeCompactReserves(bad, map[string]int{"a/b": 1}, nil); err == nil {
		t.Fatal("a compaction that is not an object was overwritten")
	}
}

// fakePi makes the test binary play pi (TestMain) and returns a service
// that runs it, with its brandy settings store and the directory of the
// store's file.
func fakePi(t *testing.T, list string) (*Service, *settings.Store, string) {
	t.Helper()
	pi, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	// A race-enabled binary otherwise sleeps a second before it exits.
	t.Setenv("GORACE", os.Getenv("GORACE")+" atexit_sleep_ms=0")
	t.Setenv(modelListEnv, list)
	dir := t.TempDir()
	store, err := settings.Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	return New(store, func(context.Context) (string, error) { return pi, nil }), store, dir
}

const fakeModelList = "provider  model  context  max-out\nlab       big    1M       32K\nlab       tiny   8K       4K\n"

func readPiSettings(t *testing.T, agent string) map[string]any {
	t.Helper()
	data, err := os.ReadFile(filepath.Join(agent, "settings.json"))
	if err != nil {
		t.Fatal(err)
	}
	var root map[string]any
	if err := json.Unmarshal(data, &root); err != nil {
		t.Fatal(err)
	}
	return root
}

func TestSetCompactAtWritesPiSettings(t *testing.T) {
	agent := setupAgent(t)
	svc, store, _ := fakePi(t, fakeModelList)
	writeFile(t, filepath.Join(agent, "settings.json"), `{"defaultModel":"big"}`)

	for _, bad := range []int{-2, 1, 49, 96, 100} {
		if _, err := svc.SetCompactAt(bad); err == nil {
			t.Fatalf("SetCompactAt(%d) was accepted", bad)
		}
	}
	// With the threshold off, writing the stored one again does nothing.
	if result, err := svc.SetCompactAt(CompactAtStored); err != nil || result.Applied != 0 {
		t.Fatalf("stored while off: %+v, %v", result, err)
	}
	if root := readPiSettings(t, agent); root["compaction"] != nil {
		t.Fatalf("stored while off wrote %v", root)
	}
	// The page asks for the stored percent again after the model list
	// changed; that leaves the same values.
	for _, percent := range []int{70, CompactAtStored} {
		result, err := svc.SetCompactAt(percent)
		if err != nil {
			t.Fatal(err)
		}
		if result.Applied != 1 || len(result.Kept) != 0 {
			t.Fatalf("result = %+v", result)
		}
		root := readPiSettings(t, agent)
		override := root["compaction"].(map[string]any)["modelOverrides"].(map[string]any)["lab/big"].(map[string]any)
		if override["reserveTokens"] != float64(300_000) || root["defaultModel"] != "big" {
			t.Fatalf("settings.json = %v", root)
		}
		snap := store.Snapshot()
		if snap.CompactAt != 70 || !reflect.DeepEqual(snap.CompactOverrides, map[string]int{"lab/big": 300_000}) {
			t.Fatalf("brandy settings = %d, %v", snap.CompactAt, snap.CompactOverrides)
		}
	}

	if _, err := svc.SetCompactAt(0); err != nil {
		t.Fatal(err)
	}
	if root := readPiSettings(t, agent); root["compaction"] != nil || root["defaultModel"] != "big" {
		t.Fatalf("off left %v", root)
	}
	if snap := store.Snapshot(); snap.CompactAt != 0 || snap.CompactOverrides != nil {
		t.Fatalf("off: brandy settings = %d, %v", snap.CompactAt, snap.CompactOverrides)
	}
}

func TestSetCompactAtWithNoModelsOrAnUnreadableList(t *testing.T) {
	agent := setupAgent(t)
	svc, store, _ := fakePi(t, fakeModelList)
	writeFile(t, filepath.Join(agent, "settings.json"), `{"defaultModel":"big"}`)
	if _, err := svc.SetCompactAt(70); err != nil {
		t.Fatal(err)
	}
	wantOwned := map[string]int{"lab/big": 300_000}

	// Output that is neither pi's table nor its notice changes nothing.
	for _, output := range []string{"Error: models could not be loaded\n", "\n"} {
		t.Setenv(modelListEnv, output)
		_, err := svc.SetCompactAt(60)
		if err == nil || !strings.Contains(err.Error(), "printed no model table") {
			t.Fatalf("output %q: err = %v", output, err)
		}
		root := readPiSettings(t, agent)
		override := root["compaction"].(map[string]any)["modelOverrides"].(map[string]any)["lab/big"].(map[string]any)
		if override["reserveTokens"] != float64(300_000) {
			t.Fatalf("output %q changed settings.json: %v", output, root)
		}
		if snap := store.Snapshot(); snap.CompactAt != 70 || !reflect.DeepEqual(snap.CompactOverrides, wantOwned) {
			t.Fatalf("output %q changed brandy settings: %d, %v", output, snap.CompactAt, snap.CompactOverrides)
		}
	}

	// pi's notice for a profile without credentials is an empty list: the
	// threshold is stored and brandy's overrides for the gone models go.
	t.Setenv(modelListEnv, "No models available. Use /login to log into a provider.\n")
	result, err := svc.SetCompactAt(60)
	if err != nil {
		t.Fatal(err)
	}
	if result.Applied != 0 || len(result.Kept) != 0 {
		t.Fatalf("result = %+v", result)
	}
	if root := readPiSettings(t, agent); root["compaction"] != nil || root["defaultModel"] != "big" {
		t.Fatalf("an empty list left %v", root)
	}
	if snap := store.Snapshot(); snap.CompactAt != 60 || snap.CompactOverrides != nil {
		t.Fatalf("brandy settings = %d, %v", snap.CompactAt, snap.CompactOverrides)
	}
}

func TestSetCompactAtReportsAWriteBrandyCouldNotRecord(t *testing.T) {
	agent := setupAgent(t)
	svc, store, dir := fakePi(t, fakeModelList)
	// A directory in the file's place makes the store's write fail on every
	// platform.
	if err := os.Mkdir(filepath.Join(dir, "settings.json"), 0o755); err != nil {
		t.Fatal(err)
	}
	_, err := svc.SetCompactAt(70)
	if err == nil || !strings.Contains(err.Error(), "brandy could not record it") {
		t.Fatalf("err = %v", err)
	}
	// pi's file holds the value (ADR-046, known limits); brandy's settings
	// do not claim it.
	root := readPiSettings(t, agent)
	override := root["compaction"].(map[string]any)["modelOverrides"].(map[string]any)["lab/big"].(map[string]any)
	if override["reserveTokens"] != float64(300_000) {
		t.Fatalf("settings.json = %v", root)
	}
	if snap := store.Snapshot(); snap.CompactAt != 0 || snap.CompactOverrides != nil {
		t.Fatalf("brandy settings = %d, %v", snap.CompactAt, snap.CompactOverrides)
	}

	// Once the store works again, the same choice adopts the value; another
	// choice would keep it as the user's.
	if err := os.Remove(filepath.Join(dir, "settings.json")); err != nil {
		t.Fatal(err)
	}
	result, err := svc.SetCompactAt(70)
	if err != nil {
		t.Fatal(err)
	}
	if result.Applied != 1 || len(result.Kept) != 0 {
		t.Fatalf("result = %+v", result)
	}
	if snap := store.Snapshot(); !reflect.DeepEqual(snap.CompactOverrides, map[string]int{"lab/big": 300_000}) {
		t.Fatalf("brandy settings = %v", snap.CompactOverrides)
	}
}

func TestSetCompactAtDoesNotCreateAnEmptyPiSettingsFile(t *testing.T) {
	agent := setupAgent(t)
	svc, _, _ := fakePi(t, "No models available.\n")
	for _, percent := range []int{0, 70, 0} {
		if _, err := svc.SetCompactAt(percent); err != nil {
			t.Fatal(err)
		}
		if _, err := os.Stat(filepath.Join(agent, "settings.json")); !os.IsNotExist(err) {
			t.Fatalf("SetCompactAt(%d) created settings.json (stat: %v)", percent, err)
		}
	}
}

func TestSetCompactAtWithoutBrandySettings(t *testing.T) {
	setupAgent(t)
	svc := New(nil, func(context.Context) (string, error) { return "", errors.New("pi must not run") })
	for _, percent := range []int{0, 70} {
		if _, err := svc.SetCompactAt(percent); err == nil || !strings.Contains(err.Error(), "settings are not available") {
			t.Fatalf("SetCompactAt(%d): err = %v", percent, err)
		}
	}
}

// A write for a changed model list that is still listing models must not
// undo the choice the user makes meanwhile.
func TestSetCompactAtKeepsAChoiceMadeDuringAStoredWrite(t *testing.T) {
	agent := setupAgent(t)
	svc, store, _ := fakePi(t, fakeModelList)
	if _, err := svc.SetCompactAt(70); err != nil {
		t.Fatal(err)
	}
	gate := t.TempDir()
	t.Setenv(modelListGateEnv, gate)
	stored := make(chan error, 1)
	go func() {
		_, err := svc.SetCompactAt(CompactAtStored)
		stored <- err
	}()
	// pi is listing models for the stored 70%.
	for deadline := time.Now().Add(20 * time.Second); ; time.Sleep(10 * time.Millisecond) {
		if _, err := os.Stat(filepath.Join(gate, "started")); err == nil {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("the fake pi did not start")
		}
	}
	off := make(chan error, 1)
	go func() {
		_, err := svc.SetCompactAt(0)
		off <- err
	}()
	// Give the user's call time to finish first if nothing made it wait.
	time.Sleep(200 * time.Millisecond)
	if err := os.WriteFile(filepath.Join(gate, "release"), nil, 0o644); err != nil {
		t.Fatal(err)
	}
	for name, done := range map[string]chan error{"stored": stored, "off": off} {
		if err := <-done; err != nil {
			t.Fatalf("%s: %v", name, err)
		}
	}
	if snap := store.Snapshot(); snap.CompactAt != 0 || snap.CompactOverrides != nil {
		t.Fatalf("brandy settings = %d, %v; the user turned the threshold off", snap.CompactAt, snap.CompactOverrides)
	}
	if root := readPiSettings(t, agent); root["compaction"] != nil {
		t.Fatalf("settings.json = %v; the user turned the threshold off", root)
	}
}

// An override raised to twice keepRecentTokens by the first version of
// ADR-046 (24,000 for a 64K window at 50%) goes with the next write.
func TestSetCompactAtRemovesAnOverrideFromTheOldLowerBound(t *testing.T) {
	agent := setupAgent(t)
	svc, store, _ := fakePi(t, "provider  model  context  max-out\nlab       mid    64K      8K\nlab       big    1M       32K\n")
	writeFile(t, filepath.Join(agent, "settings.json"),
		`{"compaction":{"modelOverrides":{"lab/mid":{"reserveTokens":24000},"lab/big":{"reserveTokens":500000}}}}`)
	if err := store.Update(func(c *settings.Settings) error {
		c.CompactAt = 50
		c.CompactOverrides = map[string]int{"lab/mid": 24_000, "lab/big": 500_000}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	result, err := svc.SetCompactAt(CompactAtStored)
	if err != nil {
		t.Fatal(err)
	}
	if result.Applied != 1 || len(result.Kept) != 0 {
		t.Fatalf("result = %+v", result)
	}
	overrides := readPiSettings(t, agent)["compaction"].(map[string]any)["modelOverrides"].(map[string]any)
	if _, ok := overrides["lab/mid"]; ok || len(overrides) != 1 {
		t.Fatalf("modelOverrides = %v", overrides)
	}
	if snap := store.Snapshot(); snap.CompactAt != 50 || !reflect.DeepEqual(snap.CompactOverrides, map[string]int{"lab/big": 500_000}) {
		t.Fatalf("brandy settings = %d, %v", snap.CompactAt, snap.CompactOverrides)
	}
}
