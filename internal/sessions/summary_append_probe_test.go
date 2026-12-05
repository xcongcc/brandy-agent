package sessions

import (
	"os"
	"path/filepath"
	"testing"
)

func TestSummaryTitleRefreshesAfterPrefixAppend(t *testing.T) {
	base := t.TempDir()
	t.Setenv("PI_CODING_AGENT_SESSION_DIR", base)
	cwd := t.TempDir()
	path := writeSession(t, filepath.Join(base, EncodeWorkspace(cwd)), "small.jsonl", []map[string]any{
		{"type": "session", "version": 3, "id": "small-1", "timestamp": "2026-01-01T00:00:00Z", "cwd": cwd},
		msg("a", "", "user", "first prompt"),
		{"type": "session_info", "id": "b", "parentId": "a", "name": "old title"},
	}, cwd)
	check := func(stage, want string) {
		t.Helper()
		info, err := os.Stat(path)
		if err != nil {
			t.Fatal(err)
		}
		if info.Size() >= maxIndexBytes {
			t.Fatal("fixture exceeded prefix")
		}
		got := listTitle(t, cwd)
		sum, err := ReadSummary(path)
		if err != nil {
			t.Fatal(err)
		}
		t.Logf("%s (%d bytes): List=%q ReadSummary=%q want=%q", stage, info.Size(), got, sum.Title, want)
		if got != want || sum.Title != want {
			t.Errorf("%s: unexpected title", stage)
		}
	}
	check("initial", "old title")
	appendText(t, path, `{"type":"session_info","id":"c","parentId":"b","name":"new title"}`)
	check("before newline", "old title")
	appendText(t, path, "\n")
	check("after newline", "new title")
}
