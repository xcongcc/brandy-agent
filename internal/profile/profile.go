// Package profile owns the brandy user directory and pi's process environment.
package profile

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
)

const (
	DirName    = ".brandy-agent"
	AgentEnv   = "PI_CODING_AGENT_DIR"
	SessionEnv = "PI_CODING_AGENT_SESSION_DIR"
)

// Paths identifies the private app data, pi config and session roots.
type Paths struct {
	Root, Agent, Sessions string
}

// Initialize prepares the app's directories. It does not read or import other profiles.
func Initialize(home string) (Paths, error) {
	if !filepath.IsAbs(home) {
		return Paths{}, errors.New("brandy profile needs an absolute home directory")
	}
	root := filepath.Join(home, DirName)
	p := Paths{Root: root, Agent: filepath.Join(root, "agent"), Sessions: filepath.Join(root, "sessions")}
	for _, dir := range []string{p.Root, p.Agent, p.Sessions, filepath.Join(root, "extensions")} {
		if err := os.Mkdir(dir, 0700); err != nil && !errors.Is(err, os.ErrExist) {
			return Paths{}, err
		}
		st, err := os.Lstat(dir)
		if err != nil {
			return Paths{}, err
		}
		if !st.IsDir() {
			return Paths{}, fmt.Errorf("brandy profile path %s must be a directory, not a link or file", dir)
		}
		if err := checkWritable(dir); err != nil {
			return Paths{}, fmt.Errorf("brandy profile directory %s is not writable: %w", dir, err)
		}
	}
	settingsPath := filepath.Join(root, "settings.json")
	if st, err := os.Lstat(settingsPath); err == nil {
		if !st.Mode().IsRegular() {
			return Paths{}, fmt.Errorf("%s must be a regular settings file", settingsPath)
		}
	} else if !errors.Is(err, os.ErrNotExist) {
		return Paths{}, err
	}
	return p, nil
}

// Apply sets the selected profile before initializing services or spawning pi.
// It changes only this process and is inherited by its child processes.
func (p Paths) Apply() error {
	if err := os.Setenv(AgentEnv, p.Agent); err != nil {
		return err
	}
	return os.Setenv(SessionEnv, p.Sessions)
}

func checkWritable(dir string) error {
	f, err := os.CreateTemp(dir, ".write-check-*")
	if err != nil {
		return err
	}
	return errors.Join(f.Close(), os.Remove(f.Name()))
}
