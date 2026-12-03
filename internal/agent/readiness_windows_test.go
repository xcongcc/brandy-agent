package agent

import (
	"net"
	"os"
	"os/exec"
	"time"
)

// readyAddrEnv carries the loopback address of the leave-descendant fixture's
// readiness listener: Windows cannot pass a pipe through ExtraFiles.
const readyAddrEnv = "BRANDY_AGENT_TEST_READY_ADDR"

// readiness listens on loopback for the child of cmd and returns a wait for
// the byte signalReady sends. Call it before cmd.Start.
func readiness(cmd *exec.Cmd) (wait func() error, err error) {
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return nil, err
	}
	cmd.Env = append(cmd.Env, readyAddrEnv+"="+listener.Addr().String())
	return func() error {
		defer listener.Close()
		// A descendant that died never connects.
		if err := listener.(*net.TCPListener).SetDeadline(time.Now().Add(10 * time.Second)); err != nil {
			return err
		}
		conn, err := listener.Accept()
		if err != nil {
			return err
		}
		defer conn.Close()
		_, err = conn.Read(make([]byte, 1))
		return err
	}, nil
}

func signalReady() error {
	conn, err := net.Dial("tcp", os.Getenv(readyAddrEnv))
	if err != nil {
		return err
	}
	defer conn.Close()
	_, err = conn.Write([]byte{1})
	return err
}
