package probetest

import (
	"bufio"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"os/exec"
	"testing"
	"time"
)

// Windows cannot pass a handle over a socket the way Unix passes a
// descriptor, so the fake pi starts the holder itself and the holder inherits
// pi's output handle, as a background child of a pi wrapper would. Both
// report to the test over a loopback listener.

const (
	watchdog  = 10 * time.Second
	holderEnv = "BRANDY_AGENT_TEST_HOLDER_ADDR"
	probeEnv  = "BRANDY_AGENT_TEST_PROBE_ADDR"
	outputEnv = "BRANDY_AGENT_TEST_PROBE_OUTPUT"
)

// RunChild is called from the importing package's TestMain.
func RunChild() {
	var err error
	switch {
	case os.Getenv(holderEnv) != "":
		err = hold(os.Getenv(holderEnv))
	case os.Getenv(probeEnv) != "":
		err = probe(os.Getenv(probeEnv))
	default:
		return
	}
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
	// The process exit closes the connection, which tells the test that
	// this process is gone.
	os.Exit(0)
}

// probe plays pi: it starts the holder with its own output, waits until the
// test has seen the holder, writes the output, and exits.
func probe(addr string) error {
	conn, err := report(addr, "probe")
	if err != nil {
		return err
	}
	self, err := os.Executable()
	if err != nil {
		return err
	}
	holder := exec.Command(self)
	holder.Env = append(os.Environ(), holderEnv+"="+addr, probeEnv+"=")
	holder.Stdout = os.Stdout
	if err := holder.Start(); err != nil {
		return err
	}
	if _, err := io.ReadFull(conn, make([]byte, 1)); err != nil {
		return fmt.Errorf("wait for the holder: %w", err)
	}
	_, err = io.WriteString(os.Stdout, os.Getenv(outputEnv))
	return err
}

// hold keeps the inherited output handle open until the test releases it by
// closing its side of the connection.
func hold(addr string) error {
	conn, err := report(addr, "holder")
	if err != nil {
		return err
	}
	if err := conn.SetDeadline(time.Time{}); err != nil {
		return err
	}
	_, err = io.Copy(io.Discard, conn)
	return err
}

// report connects to the test and names the role of this process.
func report(addr, role string) (net.Conn, error) {
	conn, err := net.DialTimeout("tcp", addr, watchdog)
	if err != nil {
		return nil, err
	}
	if err := conn.SetDeadline(time.Now().Add(watchdog)); err != nil {
		return nil, err
	}
	if _, err := io.WriteString(conn, role+"\n"); err != nil {
		return nil, err
	}
	return conn, nil
}

// HeldOutput runs a real probe using the test binary as pi; the holder that
// pi leaves behind keeps pi's output open until after the test checks the
// probe result.
func HeldOutput[T any](t *testing.T, output string, prepare func(string) func() T) T {
	t.Helper()
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = listener.Close() })
	self, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	t.Setenv("GORACE", os.Getenv("GORACE")+" atexit_sleep_ms=0")
	t.Setenv(probeEnv, listener.Addr().String())
	t.Setenv(outputEnv, output)
	run := prepare(self)

	type peer struct {
		conn   net.Conn
		reader *bufio.Reader
	}
	peers := map[string]peer{}
	t.Cleanup(func() {
		for _, p := range peers {
			_ = p.conn.Close()
		}
	})
	result := make(chan T, 1)
	finished := make(chan struct{})
	go func() {
		defer close(finished)
		result <- run()
	}()
	t.Cleanup(func() {
		holder, ok := peers["holder"]
		if ok {
			// Release the holder and wait until its exit closes the
			// connection.
			_ = holder.conn.(*net.TCPConn).CloseWrite()
			if err := waitClosed(holder.conn, holder.reader); err != nil {
				t.Errorf("background writer did not exit after release: %v", err)
			}
		}
		select {
		case <-finished:
		case <-time.After(4 * watchdog):
			// Model discovery has the longest production timeout (30s).
			t.Error("probe did not finish after releasing the background writer")
		}
	})

	if err := listener.(*net.TCPListener).SetDeadline(time.Now().Add(watchdog)); err != nil {
		t.Fatal(err)
	}
	for len(peers) < 2 {
		conn, err := listener.Accept()
		if err != nil {
			t.Fatalf("fake pi and background writer did not both connect: %v (connected: %d)", err, len(peers))
		}
		reader := bufio.NewReader(conn)
		if err := conn.SetReadDeadline(time.Now().Add(watchdog)); err != nil {
			t.Fatal(err)
		}
		line, err := reader.ReadString('\n')
		role := line[:max(len(line)-1, 0)]
		if err != nil || (role != "probe" && role != "holder") || peers[role].conn != nil {
			_ = conn.Close()
			t.Fatalf("unexpected connection: %q, %v", line, err)
		}
		peers[role] = peer{conn, reader}
	}
	pi := peers["probe"]
	if _, err := pi.conn.Write([]byte{1}); err != nil {
		t.Fatal(err)
	}
	if err := waitClosed(pi.conn, pi.reader); err != nil {
		t.Fatalf("fake pi did not exit: %v", err)
	}
	select {
	case value := <-result:
		return value
	case <-time.After(watchdog):
		t.Fatal("probe did not return while the background writer kept its output open")
		var zero T
		return zero
	}
}

// waitClosed reads conn until the peer closes it, which a process's exit
// does. Only a timeout is an error: an exit can also reset the connection.
func waitClosed(conn net.Conn, reader io.Reader) error {
	if err := conn.SetReadDeadline(time.Now().Add(watchdog)); err != nil {
		return err
	}
	_, err := io.Copy(io.Discard, reader)
	if errors.Is(err, os.ErrDeadlineExceeded) {
		return err
	}
	return nil
}
