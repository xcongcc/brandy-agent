package sessions

import (
	"errors"
	"os"
	"path/filepath"
	"testing"
)

// A transient read failure after completed records must not turn those
// records into a final summary of the entire unchanged file.
type interruptedSummaryFile struct {
	summaryFile
	remaining int
}

func (f *interruptedSummaryFile) Read(p []byte) (int, error) {
	if f.remaining == 0 {
		return 0, errors.New("synthetic transient filesystem read error")
	}
	if len(p) > f.remaining {
		p = p[:f.remaining]
	}
	n, err := f.summaryFile.Read(p)
	f.remaining -= n
	return n, err
}

func TestListRetriesTransientSummaryRead(t *testing.T) {
	base, cwd := t.TempDir(), t.TempDir()
	t.Setenv("PI_CODING_AGENT_SESSION_DIR", base)
	path := writeSession(t, filepath.Join(base, EncodeWorkspace(cwd)), "ordinary.jsonl", []map[string]any{
		{"type": "session", "version": 3, "id": "ordinary-1", "timestamp": "2026-01-01T00:00:00Z", "cwd": cwd},
		msg("a", "", "user", "hello"),
		{"type": "session_info", "id": "b", "parentId": "a", "name": "Ordinary session"},
	}, cwd)
	before, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	original := openSummaryFile
	t.Cleanup(func() {
		openSummaryFile = original
	})
	var opens int
	openSummaryFile = func(name string) (summaryFile, error) {
		f, err := original(name)
		if err != nil || name != path {
			return f, err
		}
		opens++
		if opens == 1 {
			// Only the final record is unavailable on the first read.
			return &interruptedSummaryFile{summaryFile: f, remaining: int(before.Size()) - 1}, nil
		}
		return f, nil
	}
	first, err := List(cwd, 10)
	if err != nil {
		t.Fatal(err)
	}
	if len(first) != 0 || opens != 1 {
		t.Fatalf("interrupted listing = %+v, opens = %d; want no summary and one open", first, opens)
	}
	second, err := List(cwd, 10)
	if err != nil {
		t.Fatal(err)
	}
	after, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	if after.Size() != before.Size() || !after.ModTime().Equal(before.ModTime()) {
		t.Fatal("unexpected file metadata change")
	}
	t.Logf("healthy listing: %+v; opens=%d; size and mtime unchanged", second, opens)
	if len(second) != 1 || second[0].Title != "Ordinary session" || opens != 2 {
		t.Fatalf("healthy retry did not recover the correct summary")
	}
}
