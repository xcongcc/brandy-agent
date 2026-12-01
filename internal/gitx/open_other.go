//go:build !unix

package gitx

import "os"

// openNoBlock opens path for reading. Platforms without O_NONBLOCK and
// O_NOFOLLOW rely on openVerified's check of the opened file.
func openNoBlock(path string) (*os.File, error) {
	return os.Open(path)
}
