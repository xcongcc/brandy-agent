package auth

import (
	"errors"
	"strings"
	"unicode/utf16"
)

// environmentBlock encodes env for CreateProcess with
// CREATE_UNICODE_ENVIRONMENT: UTF-16 "key=value" entries, each ending in
// NUL, then one more NUL. Keys are compared without case, as Windows does,
// and a later entry replaces an earlier one in its place. SYSTEMROOT is
// added from systemRoot when env lacks it, because Windows needs it to load
// system libraries. Only the Windows terminal uses it; it is untagged so
// every platform tests it.
func environmentBlock(env []string, systemRoot string) ([]uint16, error) {
	out := make([]string, 0, len(env)+1)
	seen := make(map[string]int, len(env))
	for _, kv := range env {
		if strings.IndexByte(kv, 0) >= 0 {
			return nil, errors.New("environment entry contains NUL")
		}
		// A name can start with "=", as in the per-drive "=C:=C:\work".
		eq := strings.IndexByte(kv[min(len(kv), 1):], '=') + 1
		if eq <= 0 {
			out = append(out, kv)
			continue
		}
		k := strings.ToLower(kv[:eq])
		if i, dup := seen[k]; dup {
			out[i] = kv
			continue
		}
		seen[k] = len(out)
		out = append(out, kv)
	}
	if _, ok := seen["systemroot"]; !ok {
		out = append(out, "SYSTEMROOT="+systemRoot)
	}
	var block []uint16
	for _, kv := range out {
		block = append(block, utf16.Encode([]rune(kv))...)
		block = append(block, 0)
	}
	if len(block) == 0 {
		block = append(block, 0)
	}
	return append(block, 0), nil
}
