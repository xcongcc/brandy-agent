package atomicfile

// syncDir is a no-op: Windows cannot open a directory for fsync.
func syncDir(string) {}
