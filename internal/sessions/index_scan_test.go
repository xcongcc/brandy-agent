package sessions

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestIndexScanOrdinaryRecordAllocations(t *testing.T) {
	cwd := t.TempDir()
	path := filepath.Join(cwd, "session.jsonl")
	data := jsonl(t, map[string]any{"type": "session", "version": 3, "id": "small-fixture", "timestamp": "2026-01-01T00:00:00Z", "cwd": cwd})
	input := string(data) + strings.Repeat(`{"type":"message","message":{"role":"assistant","content":"Synthetic result"}}`+"\n", 512)
	if err := os.WriteFile(path, []byte(input), 0o600); err != nil {
		t.Fatal(err)
	}
	info, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	allocs := testing.AllocsPerRun(5, func() {
		scan, err := scanPrefix(context.Background(), strings.NewReader(input), path, cwd, info)
		if err != nil || scan.sum.ID != "small-fixture" || scan.tailFrom != -1 {
			t.Fatalf("scan=%+v, err=%v", scan, err)
		}
	})
	// Ordinary records fit in the buffer; allocations must not scale per record.
	t.Logf("allocations per scan: %.0f", allocs)
	if allocs > 64 {
		t.Fatalf("allocations per scan: %.0f, want <= 64", allocs)
	}
}

func TestIndexScanCompleteLongRecord(t *testing.T) {
	base, cwd := t.TempDir(), t.TempDir()
	t.Setenv("PI_CODING_AGENT_SESSION_DIR", base)
	dir := filepath.Join(base, EncodeWorkspace(cwd))
	path := writeSession(t, dir, "long.jsonl", []map[string]any{
		{"type": "session", "version": 3, "id": "long-1", "timestamp": "2026-01-01T00:00:00Z", "cwd": cwd},
		msg("a", "", "user", "long prompt"+strings.Repeat(" ", 180<<10)),
		{"type": "session_info", "name": "complete long title" + strings.Repeat(" ", 180<<10)},
	}, cwd)
	appendText(t, path, `{"type":"session_info","name":"unfinished"}`)
	if got := listTitle(t, cwd); got != "complete long title" {
		t.Fatalf("title = %q", got)
	}
	appendText(t, path, "\n")
	if got := listTitle(t, cwd); got != "unfinished" {
		t.Fatalf("title after newline = %q", got)
	}
}

func TestIndexScanBenchmarkSummaryFixture(t *testing.T) {
	for _, escapeEvery := range []int{100, 5} {
		t.Run(fmt.Sprint(escapeEvery), func(t *testing.T) {
			base, cwd := t.TempDir(), t.TempDir()
			t.Setenv("PI_CODING_AGENT_SESSION_DIR", base)
			dir := filepath.Join(base, EncodeWorkspace(cwd))
			if err := os.MkdirAll(dir, 0755); err != nil {
				t.Fatal(err)
			}
			stamp := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
			wants := make([]Summary, 150)
			for i := range 150 {
				size := writeListBenchmarkSession(t, dir, cwd, i, escapeEvery)
				path := filepath.Join(dir, fmt.Sprintf("session-%03d.jsonl", i))
				modified := stamp.Add(time.Duration(i) * time.Second)
				if err := os.Chtimes(path, modified, modified); err != nil {
					t.Fatal(err)
				}
				want := Summary{Path: path, ID: fmt.Sprintf("%08x", i), Title: "Review the latest changes", Cwd: cwd, CreatedAt: stamp, UpdatedAt: modified, listedSize: size}
				if i%10 == 0 {
					want.CompanionID = "176bf29c-1ddf-4ed2-afc9-2ff46b2d6535"
				}
				wants[149-i] = want
			}
			rows, err := List(cwd, 150)
			if err != nil || len(rows) != 150 {
				t.Fatalf("rows=%d err=%v", len(rows), err)
			}
			for i, row := range rows {
				want := wants[i]
				if !row.UpdatedAt.Equal(want.UpdatedAt) {
					t.Fatalf("updatedAt=%v want=%v", row.UpdatedAt, want.UpdatedAt)
				}
				row.UpdatedAt = want.UpdatedAt
				if row != want {
					t.Fatalf("summary=%+v want=%+v", row, want)
				}
			}
		})
	}
}
