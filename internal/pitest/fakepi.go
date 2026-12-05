// Package pitest supplies the scripted fake pi for the tests of packages that
// start pi. The importing package's TestMain calls RunChild first; a test
// calls Use with a Script and passes the returned path (or a path prepared by
// Copy or InstallReadOnly) wherever pi is configured. The child runs the test
// binary again, finds the script in the environment, and plays the fake pi
// instead of the tests. Only tests import this package, so it is not linked
// into the app.
//
// The fake triggers on the script variable alone: a test must not set it for
// a start that runs another re-executed fixture of the same test binary.
package pitest

import (
	"bufio"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"syscall"
	"testing"
	"time"
)

const scriptEnv = "BRANDY_AGENT_TEST_PI_SCRIPT"

// Script drives the fake pi. A process runs the program for its executable
// path if Executables has one, otherwise the program for its session id if
// Sessions has one, otherwise the Nth program of Sequence, where N is the
// number of fake pi processes started in the same directory before it.
type Script struct {
	// Executables is keyed by the path the host started, as passed to
	// exec.Command; Copy and InstallReadOnly return such paths.
	Executables map[string]Program `json:"executables,omitempty"`
	Sessions    map[string]Program `json:"sessions,omitempty"`
	Sequence    []Program          `json:"sequence,omitempty"`
	// VersionProbes opts exact executable paths into --version diagnostics.
	VersionProbes map[string]VersionProbe `json:"versionProbes,omitempty"`
}

// VersionProbe names optional empty files in the caller's test temp directory.
// Entered is written after script decoding, before program selection. Written
// is written after the stdout write succeeds. Both writes are best effort.
type VersionProbe struct {
	Entered string `json:"entered,omitempty"`
	Written string `json:"written,omitempty"`
}

// Program is what one fake pi process does.
type Program struct {
	// Version is printed for `pi --version`, which then exits 0 without
	// running any step. With no Version, --version exits 98.
	Version string `json:"version,omitempty"`
	// Handshake is what the fake says for the bridge when the host loads an
	// extension with -e: "" sends a complete handshake before Startup, as
	// the bridge does in session_start; "none" sends nothing; "missing"
	// reports pi.setActiveTools as missing; "after-state" sends a complete
	// handshake only after answering the first get_state; "bridge-error"
	// sends no handshake and, after Startup, the extension_error pi reports
	// when the extension passed with -e throws BridgeErrorText in
	// session_start.
	Handshake string `json:"handshake,omitempty"`
	// Startup runs before any input is read.
	Startup []Step `json:"startup,omitempty"`
	// Record names a file that gets every received command line.
	Record string `json:"record,omitempty"`
	// Rules are matched in order against each command; the first whose
	// type (or "*") and optional per-type count match runs. A command with
	// no matching rule gets a failed response naming it.
	Rules []Rule `json:"rules,omitempty"`
	// OnEOF runs when stdin closes; the fake then exits 0, or, with
	// IgnoreEOF, keeps running until it is killed.
	OnEOF     []Step `json:"onEOF,omitempty"`
	IgnoreEOF bool   `json:"ignoreEOF,omitempty"`
}

// Rule runs Steps for a command of Type ("*" for any); with Nth, only for
// the Nth command of that type.
type Rule struct {
	Type  string `json:"type"`
	Nth   int    `json:"nth,omitempty"`
	Steps []Step `json:"steps"`
}

// Step does one thing; exactly one field is set.
type Step struct {
	// Respond answers the current command.
	Respond *Answer `json:"respond,omitempty"`
	// RespondLate answers the current command only after the next command
	// arrives, so its response carries a stale id.
	RespondLate *Answer `json:"respondLate,omitempty"`
	// NoReply reads the command and never answers it.
	NoReply bool `json:"noReply,omitempty"`
	// Emit writes each line verbatim to stdout.
	Emit []string `json:"emit,omitempty"`
	// Malformed writes a record that is not JSON.
	Malformed bool `json:"malformed,omitempty"`
	// BadResponse writes a response for the current command whose fields
	// do not decode.
	BadResponse bool `json:"badResponse,omitempty"`
	// Stderr writes diagnostic lines.
	Stderr []string `json:"stderr,omitempty"`
	// Exit ends the process with this code at once.
	Exit *int `json:"exit,omitempty"`
	// Marker creates an empty file.
	Marker string `json:"marker,omitempty"`
	// MarkIfMissing creates Marker when File does not exist.
	MarkIfMissing *MarkIfMissingStep `json:"markIfMissing,omitempty"`
	// Append appends a line to a file.
	Append *AppendStep `json:"append,omitempty"`
	// Env writes the BRANDY_AGENT_* variables it received, sorted, one
	// KEY=value per line.
	Env string `json:"env,omitempty"`
	// Args writes its arguments, one per line.
	Args string `json:"args,omitempty"`
}

// Answer is a response to the current command.
type Answer struct {
	// Fail sends success:false with Error.
	Fail  bool   `json:"fail,omitempty"`
	Error string `json:"error,omitempty"`
	// Data is the response data. $VARIABLES in it are expanded from the
	// environment, so it can echo the session ids the host passed.
	Data string `json:"data,omitempty"`
}

// MarkIfMissingStep creates Marker when File does not exist.
type MarkIfMissingStep struct {
	File   string `json:"file"`
	Marker string `json:"marker"`
}

// AppendStep appends Line and a newline to File.
type AppendStep struct {
	File string `json:"file"`
	Line string `json:"line"`
}

// Step constructors keep the scripts in the tests short. File names are
// absolute or relative to the working directory, which the host sets to the
// session's cwd.

func Reply(data string) Step      { return Step{Respond: &Answer{Data: data}} }
func ReplyLate(data string) Step  { return Step{RespondLate: &Answer{Data: data}} }
func Reject(msg string) Step      { return Step{Respond: &Answer{Fail: true, Error: msg}} }
func NoReply() Step               { return Step{NoReply: true} }
func Emit(lines ...string) Step   { return Step{Emit: lines} }
func Stderr(lines ...string) Step { return Step{Stderr: lines} }
func ExitWith(code int) Step      { return Step{Exit: &code} }
func Marker(name string) Step     { return Step{Marker: name} }
func MarkIfMissing(file, name string) Step {
	return Step{MarkIfMissing: &MarkIfMissingStep{File: file, Marker: name}}
}
func Append(file, line string) Step {
	return Step{Append: &AppendStep{File: file, Line: line}}
}
func On(typ string, steps ...Step) Rule { return Rule{Type: typ, Steps: steps} }
func OnNth(typ string, nth int, steps ...Step) Rule {
	return Rule{Type: typ, Nth: nth, Steps: steps}
}

// Use makes every process this test starts from the test binary play the
// fake pi with script, and returns the test binary's path. It uses t.Setenv,
// so the test cannot run in parallel; a later call replaces the script.
// halt_on_error makes a data race in the child exit with code 66.
func Use(t *testing.T, script Script) string {
	t.Helper()
	raw, err := json.Marshal(script)
	if err != nil {
		t.Fatal(err)
	}
	self, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	t.Setenv(scriptEnv, string(raw))
	t.Setenv("GORACE", "atexit_sleep_ms=0 halt_on_error=1")
	return self
}

// Copy copies the test binary to path, with ".exe" appended on Windows, and
// returns the final path. A copy, not a link: Windows cannot delete any link
// of an image that is running, which would break TempDir cleanup.
func Copy(t *testing.T, path string) string {
	t.Helper()
	if runtime.GOOS == "windows" {
		path += ".exe"
	}
	self, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	if err := copyExecutable(self, path); err != nil {
		t.Fatal(err)
	}
	return path
}

// InstallReadOnly places the test binary at path inside the caller's private
// t.TempDir. On Darwin it hard-links the running binary to avoid writing a
// new executable for each invocation path. Callers must not write, chmod, or
// otherwise modify the installed file; cleanup may unlink it. Cross-device
// and unsupported links fall back to Copy's behavior, as do all other hosts.
func InstallReadOnly(t *testing.T, path string) string {
	t.Helper()
	if runtime.GOOS != "darwin" {
		return Copy(t, path)
	}
	self, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	if err := linkOrCopyExecutable(self, path, os.Link); err != nil {
		t.Fatal(err)
	}
	return path
}

func linkOrCopyExecutable(src, dst string, link func(string, string) error) error {
	err := link(src, dst)
	if errors.Is(err, syscall.EXDEV) || errors.Is(err, syscall.ENOTSUP) {
		return copyExecutable(src, dst)
	}
	return err
}

func copyExecutable(source, path string) error {
	src, err := os.Open(source)
	if err != nil {
		return err
	}
	defer src.Close()
	dst, err := os.OpenFile(path, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o755)
	if err != nil {
		return err
	}
	if _, err := io.Copy(dst, src); err != nil {
		dst.Close()
		return err
	}
	return dst.Close()
}

// BridgeErrorText is the error the "bridge-error" handshake reports.
const BridgeErrorText = "ctx.sessionManager.getEntries is not a function"

// ExtensionError is pi's extension_error record for the extension at path.
func ExtensionError(path, event, message string) string {
	raw, err := json.Marshal(map[string]string{"type": "extension_error", "extensionPath": path, "event": event, "error": message})
	if err != nil {
		panic(err)
	}
	return string(raw)
}

// HandshakeFrame is the bridge's handshake status request with the given
// missing APIs.
func HandshakeFrame(missing ...string) string {
	if missing == nil {
		missing = []string{}
	}
	text, _ := json.Marshal(map[string][]string{"missing": missing})
	frame, _ := json.Marshal(map[string]string{
		"type": "extension_ui_request", "id": "fake-handshake", "method": "setStatus",
		"statusKey": "brandy-agent:bridge", "statusText": string(text),
	})
	return string(frame)
}

// RunChild plays the fake pi and exits when the script variable is set, and
// returns at once otherwise.
func RunChild() {
	if os.Getenv(scriptEnv) == "" {
		return
	}
	var script Script
	if err := json.Unmarshal([]byte(os.Getenv(scriptEnv)), &script); err != nil {
		fmt.Fprintln(os.Stderr, "fake pi: bad script:", err)
		os.Exit(90)
	}
	var probe VersionProbe
	if len(os.Args) == 2 && os.Args[1] == "--version" {
		probe = script.VersionProbes[os.Args[0]]
		writeProbeMarker(probe.Entered)
	}
	prog := pick(script)
	if len(os.Args) > 1 && os.Args[1] == "--version" {
		if prog.Version == "" {
			fmt.Fprintln(os.Stderr, "fake pi: no version")
			os.Exit(98)
		}
		writeLine(os.Stdout, prog.Version)
		writeProbeMarker(probe.Written)
		os.Exit(0)
	}
	f := &run{counts: map[string]int{}}
	afterState, bridgeError := false, false
	if i := slices.Index(os.Args[1:], "-e"); i >= 0 {
		switch prog.Handshake {
		case "":
			writeLine(os.Stdout, HandshakeFrame())
		case "missing":
			writeLine(os.Stdout, HandshakeFrame("pi.setActiveTools"))
		case "after-state":
			afterState = true
		case "bridge-error":
			bridgeError = i+2 < len(os.Args)
		case "none":
		default:
			fmt.Fprintln(os.Stderr, "fake pi: unknown handshake", prog.Handshake)
			os.Exit(92)
		}
		f.steps(prog.Startup, command{})
		if bridgeError {
			writeLine(os.Stdout, ExtensionError(os.Args[i+2], "session_start", BridgeErrorText))
		}
	} else {
		f.steps(prog.Startup, command{})
	}
	in := bufio.NewReader(os.Stdin)
	for {
		line, err := in.ReadBytes('\n')
		if err != nil {
			f.steps(prog.OnEOF, command{})
			if prog.IgnoreEOF {
				// Only the host's kill ends the process; the cap keeps a
				// failed run from leaving it behind for long.
				time.Sleep(time.Minute)
			}
			os.Exit(0)
		}
		if prog.Record != "" {
			appendFile(prog.Record, line)
		}
		var cmd command
		if json.Unmarshal(line, &cmd) != nil {
			continue
		}
		if f.late != nil {
			f.respond(f.late.cmd, f.late.answer)
			f.late = nil
		}
		f.counts[cmd.Type]++
		rule := -1
		for i, r := range prog.Rules {
			if (r.Type == "*" || r.Type == cmd.Type) && (r.Nth == 0 || r.Nth == f.counts[cmd.Type]) {
				rule = i
				break
			}
		}
		if rule < 0 {
			f.respond(cmd, Answer{Fail: true, Error: "fake pi: no rule for " + cmd.Type})
			continue
		}
		f.steps(prog.Rules[rule].Steps, cmd)
		if afterState && cmd.Type == "get_state" {
			afterState = false
			writeLine(os.Stdout, HandshakeFrame())
		}
	}
}

func pick(script Script) Program {
	self := filepath.Clean(os.Args[0])
	for path, prog := range script.Executables {
		if filepath.Clean(path) == self {
			return prog
		}
	}
	if prog, ok := script.Sessions[os.Getenv("BRANDY_AGENT_SESSION_ID")]; ok {
		return prog
	}
	if len(script.Sequence) == 0 {
		fmt.Fprintln(os.Stderr, "fake pi: no program")
		os.Exit(91)
	}
	n := 0
	if len(script.Sequence) > 1 {
		// The first free ordinal in this directory; os.Mkdir is atomic.
		for os.Mkdir(fmt.Sprintf(".fakepi-%d", n), 0o700) != nil {
			n++
		}
	}
	return script.Sequence[min(n, len(script.Sequence)-1)]
}

type command struct {
	ID   string `json:"id"`
	Type string `json:"type"`
}

type run struct {
	counts map[string]int
	late   *struct {
		cmd    command
		answer Answer
	}
}

func (f *run) steps(steps []Step, cmd command) {
	for _, s := range steps {
		switch {
		case s.Respond != nil:
			f.respond(cmd, *s.Respond)
		case s.RespondLate != nil:
			f.late = &struct {
				cmd    command
				answer Answer
			}{cmd, *s.RespondLate}
		case s.NoReply:
		case s.Emit != nil:
			for _, line := range s.Emit {
				writeLine(os.Stdout, line)
			}
		case s.Malformed:
			writeLine(os.Stdout, `{"type":`)
		case s.BadResponse:
			writeLine(os.Stdout, fmt.Sprintf(`{"type":"response","id":%q,"success":"x"}`, cmd.ID))
		case s.Stderr != nil:
			for _, line := range s.Stderr {
				writeLine(os.Stderr, line)
			}
		case s.Exit != nil:
			os.Exit(*s.Exit)
		case s.Marker != "":
			appendFile(s.Marker, nil)
		case s.MarkIfMissing != nil:
			if _, err := os.Stat(s.MarkIfMissing.File); errors.Is(err, os.ErrNotExist) {
				appendFile(s.MarkIfMissing.Marker, nil)
			}
		case s.Append != nil:
			appendFile(s.Append.File, []byte(s.Append.Line+"\n"))
		case s.Env != "":
			var lines []string
			for _, kv := range os.Environ() {
				if strings.HasPrefix(kv, "BRANDY_AGENT_") {
					lines = append(lines, kv)
				}
			}
			slices.Sort(lines)
			appendFile(s.Env, []byte(strings.Join(lines, "\n")+"\n"))
		case s.Args != "":
			appendFile(s.Args, []byte(strings.Join(os.Args[1:], "\n")+"\n"))
		default:
			fmt.Fprintf(os.Stderr, "fake pi: empty step %+v\n", s)
			os.Exit(92)
		}
	}
}

func (f *run) respond(cmd command, a Answer) {
	resp := map[string]any{"type": "response", "id": cmd.ID, "command": cmd.Type, "success": !a.Fail}
	if a.Error != "" {
		resp["error"] = a.Error
	}
	if a.Data != "" {
		resp["data"] = json.RawMessage(os.ExpandEnv(a.Data))
	}
	raw, err := json.Marshal(resp)
	if err != nil {
		fmt.Fprintln(os.Stderr, "fake pi: bad response data:", err)
		os.Exit(93)
	}
	writeLine(os.Stdout, string(raw))
}

func writeLine(f *os.File, line string) {
	if _, err := f.WriteString(line + "\n"); err != nil {
		os.Exit(94)
	}
}

func writeProbeMarker(path string) {
	if path != "" {
		_ = os.WriteFile(path, nil, 0o600)
	}
}

// appendFile creates name and appends data to it.
func appendFile(name string, data []byte) {
	file, err := os.OpenFile(name, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o600)
	if err != nil {
		fmt.Fprintln(os.Stderr, "fake pi:", err)
		os.Exit(95)
	}
	if _, err := file.Write(data); err != nil {
		os.Exit(96)
	}
	if err := file.Close(); err != nil {
		os.Exit(97)
	}
}
