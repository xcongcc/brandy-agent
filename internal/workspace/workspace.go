// Package workspace gives project directories one canonical form. The app,
// the session manager, and the trust store compare and key workspaces by it.
package workspace

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
)

// Normalize returns the canonical absolute path of an existing directory.
func Normalize(path string) (string, error) {
	path = strings.TrimSpace(path)
	if path == "" {
		return "", errors.New("empty path")
	}
	abs, err := filepath.Abs(path)
	if err != nil {
		return "", err
	}
	// macOS exposes /tmp as a symlink to /private/tmp. pi records the real
	// path in session files, so keep recents and workspace comparisons in the
	// same canonical form.
	abs = Canonical(abs)
	info, err := os.Stat(abs)
	if err != nil {
		return "", err
	}
	if !info.IsDir() {
		return "", fmt.Errorf("%s is not a directory", abs)
	}
	return abs, nil
}

// Canonical resolves symlinks in path. A path that cannot be resolved is
// returned unchanged.
func Canonical(path string) string {
	if path == "" {
		return ""
	}
	if resolved, err := filepath.EvalSymlinks(path); err == nil {
		return resolved
	}
	return path
}
