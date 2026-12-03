// Package bridge writes the bundled pi extension to app data so pi can load
// it with -e. The extension only provides namespaced commands.
package bridge

import (
	_ "embed"
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"brandy-agent/internal/atomicfile"
)

// Version changes whenever the extension source changes.
const Version = "19"

const (
	extensionPrefix = "brandy-agent-bridge-"
	// Older releases wrote the same extension under the product's former name.
	legacyExtensionPrefix = "mygo-bridge-"
)

//go:embed bridge.ts
var source string

// Ensure writes the bridge extension under dir/extensions and returns its path.
func Ensure(dir string) (string, error) {
	if dir == "" {
		return "", fmt.Errorf("empty app data directory")
	}
	extDir := filepath.Join(dir, "extensions")
	if err := os.MkdirAll(extDir, 0o755); err != nil {
		return "", err
	}
	path := filepath.Join(extDir, extensionPrefix+Version+".ts")
	if data, err := os.ReadFile(path); err == nil && string(data) == source {
		cleanupOld(extDir, filepath.Base(path))
		return path, nil
	}
	if err := atomicfile.WriteFile(path, []byte(source), 0o600); err != nil {
		return "", err
	}
	cleanupOld(extDir, filepath.Base(path))
	return path, nil
}

func cleanupOld(dir, keep string) {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return
	}
	for _, entry := range entries {
		if entry.Name() == keep || entry.IsDir() {
			continue
		}
		name := entry.Name()
		if strings.HasSuffix(name, ".ts") &&
			(strings.HasPrefix(name, extensionPrefix) || strings.HasPrefix(name, legacyExtensionPrefix)) {
			_ = os.Remove(filepath.Join(dir, name))
		}
	}
}
