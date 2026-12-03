//go:build !windows

package agent

import (
	"os"
	"os/exec"
)

// readiness gives the leave-descendant fixture's child a pipe as descriptor 3
// and returns a wait for the byte signalReady writes there. Call it before
// cmd.Start.
func readiness(cmd *exec.Cmd) (wait func() error, err error) {
	ready, signal, err := os.Pipe()
	if err != nil {
		return nil, err
	}
	cmd.ExtraFiles = []*os.File{signal}
	return func() error {
		// The child has started and holds its own copy.
		_ = signal.Close()
		_, err := ready.Read(make([]byte, 1))
		return err
	}, nil
}

func signalReady() error {
	signal := os.NewFile(3, "signal")
	defer signal.Close()
	_, err := signal.Write([]byte{1})
	return err
}
