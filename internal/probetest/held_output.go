//go:build !windows

// Package probetest supplies the background-output fixture for the probe tests.
package probetest

import (
	"bufio"
	"context"
	"fmt"
	"io"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
	"time"

	"golang.org/x/sys/unix"
)

const (
	watchdog  = 10 * time.Second
	holderEnv = "BRANDY_AGENT_TEST_HOLDER_SOCKET"
	probeEnv  = "BRANDY_AGENT_TEST_PROBE_SOCKET"
	outputEnv = "BRANDY_AGENT_TEST_PROBE_OUTPUT"
)

// RunChild is called from the importing package's TestMain.
func RunChild() {
	var err error
	switch {
	case os.Getenv(holderEnv) != "":
		err = hold(os.Getenv(holderEnv))
	case os.Getenv(probeEnv) != "":
		var conn *net.UnixConn
		conn, err = sendOutput(os.Getenv(probeEnv))
		if conn != nil {
			// RunChild exits via os.Exit, so the peer sees EOF only when
			// the OS closes this process's descriptors.
			defer conn.Close()
		}
	default:
		return
	}
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
	os.Exit(0)
}

func sendOutput(path string) (*net.UnixConn, error) {
	conn, err := net.DialUnix("unix", nil, &net.UnixAddr{Name: path, Net: "unix"})
	if err != nil {
		return nil, err
	}
	if err := conn.SetDeadline(time.Now().Add(watchdog)); err != nil {
		return conn, err
	}
	if _, _, err := conn.WriteMsgUnix([]byte{1}, unix.UnixRights(int(os.Stdout.Fd())), nil); err != nil {
		return conn, err
	}
	if _, err := io.ReadFull(conn, make([]byte, 1)); err != nil {
		return conn, fmt.Errorf("wait for background writer acknowledgment: %w", err)
	}
	if _, err := io.WriteString(os.Stdout, os.Getenv(outputEnv)); err != nil {
		return conn, err
	}
	_, err = conn.Write([]byte{1})
	return conn, err
}

func hold(path string) error {
	listener, err := net.ListenUnix("unix", &net.UnixAddr{Name: path, Net: "unix"})
	if err != nil {
		return err
	}
	defer listener.Close()
	fmt.Println("ready")
	conn, err := listener.AcceptUnix()
	if err != nil {
		return err
	}
	defer conn.Close()
	rights := make([]byte, unix.CmsgSpace(4))
	_, n, _, _, err := conn.ReadMsgUnix(make([]byte, 1), rights)
	if err != nil {
		return err
	}
	messages, err := unix.ParseSocketControlMessage(rights[:n])
	if err != nil || len(messages) != 1 {
		return fmt.Errorf("expected one file descriptor message: %w", err)
	}
	fds, err := unix.ParseUnixRights(&messages[0])
	if err != nil || len(fds) != 1 {
		return fmt.Errorf("expected one output descriptor: %w", err)
	}
	defer unix.Close(fds[0])
	fmt.Println("holding")
	if _, err := conn.Write([]byte{1}); err != nil {
		return err
	}
	if _, err := io.ReadFull(conn, make([]byte, 1)); err != nil {
		return fmt.Errorf("wait for foreground output: %w", err)
	}
	if _, err := conn.Read(make([]byte, 1)); err != io.EOF {
		return fmt.Errorf("wait for foreground exit: %v", err)
	}
	fmt.Println("foreground-exited")
	_, err = io.Copy(io.Discard, os.Stdin)
	return err
}

// HeldOutput runs a real probe using the test binary; its separate, test-owned
// holder stays alive until after the test checks the probe result.
func HeldOutput[T any](t *testing.T, output string, prepare func(string) func() T) T {
	t.Helper()
	// Darwin limits UNIX socket paths to 103 bytes; t.TempDir includes the test name.
	root, err := filepath.EvalSymlinks("/tmp")
	if err != nil {
		t.Fatal(err)
	}
	dir, err := os.MkdirTemp(root, "brandy-probe-")
	if err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(dir, "s")
	t.Cleanup(func() { _ = os.Remove(dir) })
	self, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	t.Setenv("GORACE", os.Getenv("GORACE")+" atexit_sleep_ms=0")
	t.Setenv(probeEnv, path)
	t.Setenv(outputEnv, output)
	probe := prepare(self)
	ctx, cancel := context.WithCancel(context.Background())
	t.Cleanup(cancel)
	holder := exec.CommandContext(ctx, self)
	holder.Env = append(os.Environ(), holderEnv+"="+path, probeEnv+"=")
	holder.Stderr = os.Stderr
	status, signal, err := os.Pipe()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = status.Close() })
	defer signal.Close()
	holder.Stdout = signal
	release, err := holder.StdinPipe()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = release.Close() })
	if err := holder.Start(); err != nil {
		t.Fatal(err)
	}
	_ = signal.Close()
	joined := make(chan error, 1)
	// The readiness pipe is owned by the test, not Cmd.StdoutPipe, so Wait
	// can run concurrently without closing the test's reader.
	go func() { joined <- holder.Wait() }()
	var drained <-chan struct{}
	holding := false
	t.Cleanup(func() {
		_ = release.Close()
		if !holding {
			cancel() // A holder still waiting for the probe has no connection to release.
		}
		select {
		case err := <-joined:
			if err != nil && drained != nil {
				t.Errorf("background writer: %v", err)
			}
		case <-time.After(watchdog):
			cancel()
			t.Error("background writer did not exit after release")
			select {
			case <-joined:
			case <-time.After(watchdog):
				t.Error("background writer could not be reaped")
			}
		}
		// Cancellation before ListenUnix's defer ran can leave the socket path.
		_ = os.Remove(path)
		if drained != nil {
			select {
			case <-drained:
			case <-time.After(4 * watchdog):
				// Model discovery has the longest production timeout (30s).
				t.Error("probe did not finish after releasing the background writer")
			}
		}
	})

	reader := bufio.NewReader(status)
	expectStatus := func(want string) {
		t.Helper()
		if err := status.SetReadDeadline(time.Now().Add(watchdog)); err != nil {
			t.Fatal(err)
		}
		if line, err := reader.ReadString('\n'); err != nil || line != want+"\n" {
			t.Fatalf("background writer did not report %s: %q, %v", want, line, err)
		}
	}
	expectStatus("ready")
	result := make(chan T, 1)
	finished := make(chan struct{})
	go func() {
		defer close(finished)
		result <- probe()
	}()
	drained = finished
	expectStatus("holding")
	expectStatus("foreground-exited")
	holding = true
	select {
	case value := <-result:
		return value
	case <-time.After(watchdog):
		t.Fatal("probe did not return while the background writer kept its output open")
		var zero T
		return zero
	}
}
