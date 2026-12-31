package piconf

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"testing"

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
	// 32K at 80% would be 25.6K, below 2 × 20K kept; the 40K floor is not
	// earlier than pi's own limit (32K - 16384), so pi's limit stays.
	want := map[string]int{"a/big": 200_000, "a/mid": 40_000}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("reserves at 80%% = %v, want %v", got, want)
	}

	// The floor follows keepRecentTokens, the model override first.
	root := map[string]any{"compaction": map[string]any{
		"keepRecentTokens": 10_000,
		"reserveTokens":    20_000,
		"modelOverrides": map[string]any{
			"a/mid": map[string]any{"keepRecentTokens": 60_000},
		},
	}}
	got = compactReserves(root, 50, models)
	want = map[string]int{"a/big": 500_000, "a/mid": 80_000}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("reserves at 50%% with overrides = %v, want %v", got, want)
	}

	if got := compactReserves(map[string]any{}, 0, models); len(got) != 0 {
		t.Fatalf("off wrote reserves: %v", got)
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

func TestSetCompactAtWritesPiSettings(t *testing.T) {
	agent := setupAgent(t)
	// The test binary is the fake pi (TestMain).
	pi, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	// A race-enabled binary otherwise sleeps a second before it exits.
	t.Setenv("GORACE", os.Getenv("GORACE")+" atexit_sleep_ms=0")
	t.Setenv(modelListEnv, "provider  model  context  max-out\nlab       big    1M       32K\nlab       tiny   8K       4K\n")
	writeFile(t, filepath.Join(agent, "settings.json"), `{"defaultModel":"big"}`)
	store, err := settings.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	svc := New(store, func(context.Context) (string, error) { return pi, nil })
	read := func() map[string]any {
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

	for _, bad := range []int{-1, 1, 49, 96, 100} {
		if _, err := svc.SetCompactAt(bad); err == nil {
			t.Fatalf("SetCompactAt(%d) was accepted", bad)
		}
	}
	result, err := svc.SetCompactAt(70)
	if err != nil {
		t.Fatal(err)
	}
	if result.Applied != 1 || len(result.Kept) != 0 {
		t.Fatalf("result = %+v", result)
	}
	root := read()
	override := root["compaction"].(map[string]any)["modelOverrides"].(map[string]any)["lab/big"].(map[string]any)
	if override["reserveTokens"] != float64(300_000) || root["defaultModel"] != "big" {
		t.Fatalf("settings.json = %v", root)
	}
	snap := store.Snapshot()
	if snap.CompactAt != 70 || !reflect.DeepEqual(snap.CompactOverrides, map[string]int{"lab/big": 300_000}) {
		t.Fatalf("brandy settings = %d, %v", snap.CompactAt, snap.CompactOverrides)
	}
	if err := svc.reapplyCompactAt(); err != nil {
		t.Fatal(err)
	}

	if _, err := svc.SetCompactAt(0); err != nil {
		t.Fatal(err)
	}
	if root := read(); root["compaction"] != nil || root["defaultModel"] != "big" {
		t.Fatalf("off left %v", root)
	}
	if snap := store.Snapshot(); snap.CompactAt != 0 || snap.CompactOverrides != nil {
		t.Fatalf("off: brandy settings = %d, %v", snap.CompactAt, snap.CompactOverrides)
	}
}
