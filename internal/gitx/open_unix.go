//go:build unix

package gitx

import (
	"os"
	"syscall"
)

// openNoBlock opens path for reading. O_NONBLOCK keeps a FIFO from blocking
// the open, and O_NOFOLLOW refuses a final symlink.
func openNoBlock(path string) (*os.File, error) {
	return os.OpenFile(path, os.O_RDONLY|syscall.O_NONBLOCK|syscall.O_NOFOLLOW, 0)
}
