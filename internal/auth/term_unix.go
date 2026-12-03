//go:build !windows

package auth

import (
	"errors"
	"os"
	"os/exec"

	"github.com/creack/pty"
)

// pseudoConsoleAvailable only matters on Windows.
var pseudoConsoleAvailable = func() bool { return false }

type unixTerminal struct {
	cmd  *exec.Cmd
	ptmx *os.File
}

func startPlatformTerminal(path string, args, env []string) (terminal, error) {
	cmd := exec.Command(path, args[1:]...)
	cmd.Env = env
	ptmx, err := pty.Start(cmd)
	if err != nil {
		return nil, err
	}
	return &unixTerminal{cmd: cmd, ptmx: ptmx}, nil
}

func (t *unixTerminal) Read(p []byte) (int, error)  { return t.ptmx.Read(p) }
func (t *unixTerminal) CloseRead() error            { return nil }
func (t *unixTerminal) Write(p []byte) (int, error) { return t.ptmx.Write(p) }
func (t *unixTerminal) Close() error                { return t.ptmx.Close() }
func (t *unixTerminal) Kill() error                 { return t.cmd.Process.Kill() }
func (t *unixTerminal) CloseBeforeDrain() bool      { return false }
func (t *unixTerminal) finish(bool) error           { return nil }

func (t *unixTerminal) Resize(cols, rows int) error {
	return pty.Setsize(t.ptmx, &pty.Winsize{Cols: uint16(cols), Rows: uint16(rows)})
}

func (t *unixTerminal) Wait() (int, error) {
	err := t.cmd.Wait()
	if exit, ok := errors.AsType[*exec.ExitError](err); ok {
		return exit.ExitCode(), err
	}
	return 0, err
}
