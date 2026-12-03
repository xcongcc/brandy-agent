package sessions

import (
	"bufio"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"testing"
)

func BenchmarkRead1000Messages(b *testing.B) {
	dir := b.TempDir()
	path := filepath.Join(dir, "big.jsonl")
	f, err := os.Create(path)
	if err != nil {
		b.Fatal(err)
	}
	enc := json.NewEncoder(f)
	_ = enc.Encode(map[string]any{"type": "session", "version": 3, "id": "big", "timestamp": "2026-01-01T00:00:00Z", "cwd": dir})
	parent := ""
	for i := 0; i < 1000; i++ {
		role := "user"
		if i%2 == 1 {
			role = "assistant"
		}
		id := fmt.Sprintf("e%d", i)
		content := "message " + string(rune('a'+i%26))
		msg := map[string]any{"role": role, "content": content, "timestamp": i}
		if role == "assistant" {
			msg["content"] = []any{map[string]any{"type": "text", "text": content}}
			msg["usage"] = map[string]any{"input": 10, "output": 2, "cacheRead": 0, "cacheWrite": 0, "totalTokens": 12, "cost": map[string]any{"input": 0, "output": 0, "cacheRead": 0, "cacheWrite": 0, "total": 0}}
		}
		_ = enc.Encode(map[string]any{"type": "message", "id": id, "parentId": parent, "timestamp": "2026-01-01T00:00:00Z", "message": msg})
		parent = id
	}
	_ = f.Close()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		tr, err := Read(b.Context(), path)
		if err != nil {
			b.Fatal(err)
		}
		if len(tr.Entries) != 1000 {
			b.Fatalf("got %d entries", len(tr.Entries))
		}
	}
}

// largeSession writes about 64 MB of tool-output-like lines after an early
// rename. Run with TMPDIR on a scratch disk; the file is not kept.
func largeSession(b *testing.B, tailRename bool) (string, os.FileInfo) {
	b.Helper()
	dir := b.TempDir()
	path := filepath.Join(dir, "large.jsonl")
	f, err := os.Create(path)
	if err != nil {
		b.Fatal(err)
	}
	w := bufio.NewWriterSize(f, 1<<20)
	enc := json.NewEncoder(w)
	enc.SetEscapeHTML(false) // Like JSON.stringify in pi.
	_ = enc.Encode(map[string]any{"type": "session", "version": 3, "id": "large", "timestamp": "2026-01-01T00:00:00Z", "cwd": dir})
	_ = enc.Encode(msg("u", "", "user", "first prompt"))
	_ = enc.Encode(map[string]any{"type": "session_info", "id": "n", "parentId": "u", "name": "early title"})
	// Tool output is this package's source: quotes, escapes, snake_case, and
	// escaped mentions of "session_info" that are not records.
	var source []byte
	for _, name := range []string{"sessions.go", "sessions_test.go"} {
		data, err := os.ReadFile(name)
		if err != nil {
			b.Fatal(err)
		}
		source = append(source, data...)
	}
	const chunk = 8 << 10
	parent := "n"
	for i, off := 0, 0; i < 6870; i, off = i+1, off+chunk {
		if off+chunk > len(source) {
			off = 0
		}
		id := fmt.Sprintf("t%d", i)
		_ = enc.Encode(map[string]any{"type": "message", "id": id, "parentId": parent, "timestamp": "2026-01-01T00:00:00Z",
			"message": map[string]any{"role": "toolResult", "toolName": "read", "content": []any{map[string]any{"type": "text", "text": string(source[off : off+chunk])}}}})
		parent = id
	}
	if tailRename {
		_ = enc.Encode(map[string]any{"type": "session_info", "id": "r", "parentId": parent, "name": "late title"})
	}
	if err := w.Flush(); err != nil {
		b.Fatal(err)
	}
	if err := f.Close(); err != nil {
		b.Fatal(err)
	}
	info, err := os.Stat(path)
	if err != nil {
		b.Fatal(err)
	}
	return path, info
}

func benchmarkScanFileLarge(b *testing.B, tailRename bool, want string) {
	path, info := largeSession(b, tailRename)
	b.SetBytes(info.Size())
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		sum, err := scanFile(path, filepath.Dir(path), info)
		if err != nil {
			b.Fatal(err)
		}
		if sum.Title != want {
			b.Fatalf("title = %q", sum.Title)
		}
	}
}

func BenchmarkScanFileLargeNoTailRename(b *testing.B) {
	benchmarkScanFileLarge(b, false, "early title")
}

func BenchmarkScanFileLargeTailRename(b *testing.B) {
	benchmarkScanFileLarge(b, true, "late title")
}

// BenchmarkReadFirstPageLarge reads the first page of a 64 MB session. Its
// tool results have no assistant call, so the page grows to twice the limits
// looking for one. Run it manually; testing.md records the numbers.
func BenchmarkReadFirstPageLarge(b *testing.B) {
	path, info := largeSession(b, false)
	b.SetBytes(info.Size())
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		tr, err := Read(b.Context(), path)
		if err != nil {
			b.Fatal(err)
		}
		if tr.Earlier == nil || len(tr.Entries) == 0 {
			b.Fatalf("first page: %d entries, earlier %v", len(tr.Entries), tr.Earlier)
		}
	}
}
