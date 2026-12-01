// Package guard detects existing pi permission/safety packages so brandy's
// own approvals do not double-prompt.
package guard

import (
	"encoding/json"
	"os"
	"path/filepath"
	"regexp"
	"strings"
)

// known lists the guard packages brandy recognizes, by npm name. A git URL or
// local path matches when its last path segment equals the unscoped name.
var known = []string{"cc-safety-net", "@juicesharp/rpiv-permissions"}

// npmSpec splits `name@version` the way pi does, keeping a leading scope.
var npmSpec = regexp.MustCompile(`^(@?[^@]+(?:/[^@]+)?)(?:@(.+))?$`)

// Detected returns the known guard packages listed in the profile's
// settings.json `packages`. It does not look at installed files, and it
// cannot tell whether a listed guard is active in a running session.
func Detected(agentDir string) []string {
	data, err := os.ReadFile(filepath.Join(agentDir, "settings.json"))
	if err != nil {
		return nil
	}
	var cfg struct {
		Packages []any `json:"packages"`
	}
	if json.Unmarshal(data, &cfg) != nil {
		return nil
	}
	var out []string
	seen := map[string]bool{}
	for _, raw := range cfg.Packages {
		source := ""
		switch v := raw.(type) {
		case string:
			source = v
		case map[string]any:
			// An object entry with `extensions: []` loads none of its extensions.
			if exts, ok := v["extensions"].([]any); ok && len(exts) == 0 {
				continue
			}
			source, _ = v["source"].(string)
		}
		if name := match(source); name != "" && !seen[name] {
			seen[name] = true
			out = append(out, name)
		}
	}
	return out
}

// match returns the known package a pi package source names, or "".
// npm sources compare by package name without the version; git URLs and local
// paths compare by their last path segment without a ref or `.git` suffix.
func match(source string) string {
	source = strings.TrimSpace(source)
	if source == "" {
		return ""
	}
	if spec, ok := strings.CutPrefix(source, "npm:"); ok {
		m := npmSpec.FindStringSubmatch(strings.TrimSpace(spec))
		if m == nil {
			return ""
		}
		name := strings.ToLower(m[1])
		for _, k := range known {
			if name == k {
				return k
			}
		}
		return ""
	}
	source = strings.TrimPrefix(source, "git:")
	source, _, _ = strings.Cut(source, "#")
	source = strings.TrimRight(source, `/\`)
	last := source[strings.LastIndexAny(source, `/\:`)+1:]
	if i := strings.Index(last, "@"); i > 0 {
		last = last[:i]
	}
	last = strings.ToLower(strings.TrimSuffix(last, ".git"))
	for _, k := range known {
		if last == k[strings.LastIndex(k, "/")+1:] {
			return k
		}
	}
	return ""
}
