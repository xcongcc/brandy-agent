//go:build !windows

package atomicfile

// mayBeReleasing reports whether a failed lock Mkdir can be the lock of
// another writer that is being removed. Only Windows reports that as an
// error other than "exists".
func mayBeReleasing(error) bool { return false }
