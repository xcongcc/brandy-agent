package auth

import "time"

// terminal is a login process attached to a pseudo terminal. Each platform
// provides one through startTerminal; tests replace startTerminal with a fake.
type terminal interface {
	// Read reads terminal output. Only the reader goroutine calls it.
	Read(p []byte) (int, error)
	// CloseRead releases the handle Read uses. Only the reader goroutine
	// calls it, once, after Read has returned an error.
	CloseRead() error
	// Write sends input. It fails once Close has started.
	Write(p []byte) (int, error)
	// Resize changes the terminal size. It fails once Close has started.
	Resize(cols, rows int) error
	// Close closes the pseudo terminal. It is safe to call more than once;
	// a concurrent second caller waits until the first one has finished.
	Close() error
	// Wait waits for the login process to exit. A non-zero exit returns an
	// error that describes it. Only the wait goroutine calls it.
	Wait() (code int, err error)
	// Kill force-ends the login process if it is still running.
	Kill() error
	// finish releases the process tree; with endTree it first force-ends
	// what the login started that is still running (Windows: the console-
	// subsystem processes in the login's job, P-090). Unix: no-op. Only the
	// wait goroutine calls it, once, after the drain and before the exit
	// is reported.
	finish(endTree bool) error
	// CloseBeforeDrain reports whether the output only ends after Close.
	// ConPTY keeps its output pipe open until the pseudoconsole is closed,
	// so Windows closes first and then drains (P-074). A Unix pty ends its
	// output when the last process using it exits, so Unix drains first.
	CloseBeforeDrain() bool
}

// startTerminal starts path with args (args[0] is the program name) and env
// attached to a new pseudo terminal.
var startTerminal = startPlatformTerminal

// Limits for the login lifecycle. Tests shorten them.
var (
	// drainLimit bounds how long a normal exit waits for the last output.
	drainLimit = 2 * time.Second
	// closingDrainLimit bounds how long the exit report waits for the output
	// to end after Cancel or shutdown closed a ConPTY. It is above the
	// console close timeout after which Windows ends attached processes.
	closingDrainLimit = 10 * time.Second
	// closeKillLimit bounds how long Cancel and shutdown wait for the login
	// process to exit after closing a ConPTY before they force-end it.
	closeKillLimit = 10 * time.Second
	// interruptKillLimit bounds how long Cancel waits after Ctrl+C on a Unix
	// pty before it kills the login process.
	interruptKillLimit = 2 * time.Second
	// endTreeLimit bounds how long Cancel and shutdown wait for the console
	// processes they end on Windows to exit.
	endTreeLimit = 5 * time.Second
)
