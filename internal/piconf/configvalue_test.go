package piconf

import "testing"

// The table follows pi's parseConfigValueTemplate and resolveEnvConfigValue
// (pi-coding-agent 1.7 core/resolve-config-value.js).
func TestResolveConfigValueFollowsPi(t *testing.T) {
	env := map[string]string{"KEY": "secret", "_K2": "two", "EMPTY": ""}
	lookup := func(name string) (string, bool) {
		value, ok := env[name]
		return value, ok
	}
	for _, tc := range []struct {
		raw     string
		want    string
		missing string
		command bool
	}{
		{raw: "sk-literal", want: "sk-literal"},
		{raw: "$KEY", want: "secret"},
		{raw: "${KEY}", want: "secret"},
		{raw: "pre-$KEY-post", want: "pre-secret-post"},
		{raw: "${KEY}${_K2}", want: "secrettwo"},
		{raw: "$KEYS", missing: "KEYS"},
		{raw: "$$KEY", want: "$KEY"},
		{raw: "$!x", want: "!x"},
		{raw: "a$", want: "a$"},
		{raw: "$1abc", want: "$1abc"},
		{raw: "${not-valid}", want: "${not-valid}"},
		{raw: "${}", want: "${}"},
		{raw: "${KEY", want: "${KEY"},
		{raw: "$MISSING", missing: "MISSING"},
		{raw: "x${MISSING}y", missing: "MISSING"},
		{raw: "$EMPTY", missing: "EMPTY"},
		{raw: "!cat key.txt", command: true},
		{raw: "!", command: true},
		{raw: "a!b", want: "a!b"},
	} {
		got := resolveConfigValue(tc.raw, lookup)
		if got.Value != tc.want || got.MissingEnv != tc.missing || got.Command != tc.command {
			t.Errorf("resolveConfigValue(%q) = %+v, want value %q missing %q command %v", tc.raw, got, tc.want, tc.missing, tc.command)
		}
	}
}
