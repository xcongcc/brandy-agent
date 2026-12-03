package sessions

import (
	"bufio"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

func BenchmarkListCold150(b *testing.B) {
	b.Run("sparseEscapes", func(b *testing.B) { benchmarkListCold150(b, 100) })
	b.Run("coloredToolOutput", func(b *testing.B) { benchmarkListCold150(b, 5) })
}

func benchmarkListCold150(b *testing.B, escapeEvery int) {
	const count = 150
	base, cwd := b.TempDir(), b.TempDir()
	b.Setenv("PI_CODING_AGENT_SESSION_DIR", base)
	dir := filepath.Join(base, EncodeWorkspace(cwd))
	if err := os.MkdirAll(dir, 0o755); err != nil {
		b.Fatal(err)
	}
	var sizes [count]int64
	var prefixBytes int64
	for i := range count {
		sizes[i] = writeListBenchmarkSession(b, dir, cwd, i, escapeEvery)
		prefixBytes += min(sizes[i], maxIndexBytes)
	}
	slices.Sort(sizes[:])

	decode := decodeCompanionMarker
	b.Cleanup(func() { decodeCompanionMarker = decode })
	var decodeCalls, decodeBytes int64
	decodeCompanionMarker = func(line []byte) (string, bool) {
		decodeCalls++
		decodeBytes += int64(len(line))
		return decode(line)
	}
	b.ReportAllocs()
	b.ResetTimer()
	for range b.N {
		b.StopTimer()
		// Measure a cold summary cache, not a cold OS page cache.
		summaryCache.Lock()
		clear(summaryCache.entries)
		summaryCache.Unlock()
		b.StartTimer()
		rows, err := List(cwd, count)
		b.StopTimer()
		if err != nil || len(rows) != count {
			b.Fatalf("List returned %d rows, error: %v", len(rows), err)
		}
		var companions int
		for _, row := range rows {
			if row.CompanionID != "" {
				companions++
			}
		}
		if companions != 15 {
			b.Fatalf("List returned %d companion rows, want 15", companions)
		}
	}
	const mib = 1 << 20
	b.ReportMetric(float64(sizes[74])/mib, "p50-file-MiB")
	b.ReportMetric(float64(sizes[134])/mib, "p90-file-MiB")
	b.ReportMetric(float64(prefixBytes)/mib, "prefix-MiB/op")
	b.ReportMetric(float64(decodeCalls)/float64(b.N), "marker-decodes/op")
	b.ReportMetric(float64(decodeBytes)/float64(b.N)/mib, "marker-decode-MiB/op")
}

func writeListBenchmarkSession(b *testing.B, dir, cwd string, i, escapeEvery int) int64 {
	b.Helper()
	const stamp = "2026-01-01T00:00:00Z"
	path := filepath.Join(dir, fmt.Sprintf("session-%03d.jsonl", i))
	f, err := os.Create(path)
	if err != nil {
		b.Fatal(err)
	}
	defer f.Close()
	w := bufio.NewWriterSize(f, 64<<10)
	enc := json.NewEncoder(w)
	enc.SetEscapeHTML(false)
	write := func(value any) {
		if err := enc.Encode(value); err != nil {
			b.Fatal(err)
		}
	}
	write(map[string]any{"type": "session", "version": 3, "id": fmt.Sprintf("%08x", i), "timestamp": stamp, "cwd": cwd})
	if i%10 == 0 {
		write(map[string]any{"type": "custom", "customType": "brandy-agent:companion", "data": map[string]any{"id": "176bf29c-1ddf-4ed2-afc9-2ff46b2d6535"}})
	}
	turns := 90 + (i%9)*12
	if i%5 == 0 {
		turns *= 4
	}
	var text [4]string
	for k := range text {
		text[k] = strings.Repeat("worktree: modified frontend component; check the output. 检查完成。\n", (k+1)*14)
	}
	for turn := range turns {
		write(msg(fmt.Sprintf("u%05x", turn), "", "user", "Review the latest changes"))
		for j := range 4 {
			output := text[(turn+j)%len(text)]
			if (turn*4+j)%escapeEvery == 0 {
				output = "\x1b[32mPASS\x1b[0m\n" + output
			}
			write(map[string]any{"type": "message", "id": fmt.Sprintf("t%04x%d", turn, j), "timestamp": stamp, "message": map[string]any{"role": "toolResult", "toolName": "bash", "content": []any{map[string]any{"type": "text", "text": output}}}})
		}
		write(msg(fmt.Sprintf("a%05x", turn), "", "assistant", "I checked the changed files and ran the tests."))
	}
	if err := w.Flush(); err != nil {
		b.Fatal(err)
	}
	info, err := f.Stat()
	if err != nil {
		b.Fatal(err)
	}
	return info.Size()
}
