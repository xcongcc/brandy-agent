//go:build !unix

package workspace

import "os"

// searchable is git's access(path, X_OK) check on objects/ and refs/. On
// Windows git's access emulation only checks that the path exists.
func searchable(path string) bool {
	_, err := os.Stat(path)
	return err == nil
}
