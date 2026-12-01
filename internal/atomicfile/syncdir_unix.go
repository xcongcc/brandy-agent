//go:build !windows

package atomicfile

import "os"

// syncDir makes a completed rename durable. Errors are ignored: the rename
// already happened and the new contents are in place.
func syncDir(dir string) {
	d, err := os.Open(dir)
	if err != nil {
		return
	}
	_ = d.Sync()
	_ = d.Close()
}
