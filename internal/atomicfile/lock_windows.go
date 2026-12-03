package atomicfile

import (
	"errors"
	"syscall"
)

// mayBeReleasing reports whether a failed lock Mkdir can be the lock of
// another writer that is being removed. Windows keeps a removed directory
// until its last handle closes, and creating the same name before then fails
// with ERROR_ACCESS_DENIED instead of ERROR_ALREADY_EXISTS.
func mayBeReleasing(err error) bool {
	return errors.Is(err, syscall.ERROR_ACCESS_DENIED)
}
