package trust

import (
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"hash"
	"io"
	"io/fs"
	"os"
	"path/filepath"
)

// maxHashedBytes bounds how much file content one fingerprint reads. Files
// past the bound, in walk order, contribute their size and modification time
// instead of their content.
const maxHashedBytes = 8 << 20

// maxEntries bounds how many files, directories, and links one fingerprint
// visits. Past it the walk stops and records a fixed marker, so a link to a
// large tree (for example `.pi/skills -> /`) cannot stall a session start.
// Changes past the cap are not detected. A variable only so tests can lower
// it.
var maxEntries = 20000

// fingerprintVersion prefixes every fingerprint so a later format change can
// be told apart from a resource change.
const fingerprintVersion = "v1:"

// Fingerprint summarizes the trust-requiring resources of workspace: their
// names, and below a directory resource every entry's path relative to the
// resource, file sizes and contents, and symbolic link targets. Directories
// reached through a symbolic link are walked as if they were in place; each
// real directory is walked once, which also ends link loops. Any added,
// removed, renamed, or edited file changes it, within maxHashedBytes and
// maxEntries.
func Fingerprint(workspace string, resources []string) string {
	w := walker{h: sha256.New(), budget: maxHashedBytes, visited: map[string]bool{}}
	for _, name := range resources {
		path := name
		if !filepath.IsAbs(path) {
			path = filepath.Join(workspace, name)
		}
		fmt.Fprintf(w.h, "resource\x00%s\x00", name)
		if w.truncated {
			continue
		}
		root, err := filepath.EvalSymlinks(path)
		if err != nil {
			fmt.Fprintf(w.h, "missing\x00")
			continue
		}
		info, err := os.Stat(root)
		if err != nil {
			fmt.Fprintf(w.h, "missing\x00")
			continue
		}
		if !info.IsDir() {
			w.file(root, info)
			continue
		}
		w.dir(root, ".")
	}
	return fingerprintVersion + hex.EncodeToString(w.h.Sum(nil))
}

type walker struct {
	h         hash.Hash
	budget    int64
	entries   int
	truncated bool
	visited   map[string]bool
}

// dir hashes the real directory real, reached as rel inside its resource.
func (w *walker) dir(real, rel string) {
	if w.visited[real] {
		fmt.Fprintf(w.h, "seen\x00%s\x00", rel)
		return
	}
	w.visited[real] = true
	entries, err := os.ReadDir(real)
	if err != nil {
		fmt.Fprintf(w.h, "error\x00%s\x00", rel)
		return
	}
	for _, e := range entries {
		if w.truncated {
			return
		}
		w.entries++
		if w.entries > maxEntries {
			w.truncated = true
			fmt.Fprintf(w.h, "truncated\x00")
			return
		}
		path := filepath.Join(real, e.Name())
		child := filepath.ToSlash(filepath.Join(rel, e.Name()))
		if e.Type()&fs.ModeSymlink != 0 {
			target, _ := os.Readlink(path)
			fmt.Fprintf(w.h, "link\x00%s\x00%s\x00", child, target)
			resolved, err := filepath.EvalSymlinks(path)
			if err != nil {
				fmt.Fprintf(w.h, "broken\x00")
				continue
			}
			info, err := os.Stat(resolved)
			if err != nil {
				fmt.Fprintf(w.h, "broken\x00")
				continue
			}
			if info.IsDir() {
				w.dir(resolved, child)
			} else {
				w.file(resolved, info)
			}
			continue
		}
		if e.IsDir() {
			fmt.Fprintf(w.h, "dir\x00%s\x00", child)
			w.dir(path, child)
			continue
		}
		info, err := e.Info()
		if err != nil {
			fmt.Fprintf(w.h, "error\x00%s\x00", child)
			continue
		}
		fmt.Fprintf(w.h, "file\x00%s\x00", child)
		w.file(path, info)
	}
}

func (w *walker) file(path string, info fs.FileInfo) {
	size := info.Size()
	fmt.Fprintf(w.h, "size\x00%d\x00", size)
	if !info.Mode().IsRegular() {
		fmt.Fprintf(w.h, "mode\x00%s\x00", info.Mode().Type())
		return
	}
	if size > w.budget {
		fmt.Fprintf(w.h, "mtime\x00%d\x00", info.ModTime().UnixNano())
		return
	}
	w.budget -= size
	f, err := os.Open(path)
	if err != nil {
		fmt.Fprintf(w.h, "unreadable\x00")
		return
	}
	defer f.Close()
	n, err := io.Copy(w.h, io.LimitReader(f, size))
	if err != nil || n != size {
		fmt.Fprintf(w.h, "short\x00%d\x00", n)
	}
}
