//go:build unix

package workspace

import "syscall"

// searchable is git's access(path, X_OK) check on objects/ and refs/.
func searchable(path string) bool {
	return syscall.Access(path, 1) == nil
}
