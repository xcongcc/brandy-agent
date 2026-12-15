package sessions

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"
)

func writeSession(t *testing.T, dir, name string, lines []map[string]any, cwd string) string {
	t.Helper()
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(dir, name)
	var b strings.Builder
	for _, line := range lines {
		data, err := json.Marshal(line)
		if err != nil {
			t.Fatal(err)
		}
		b.Write(data)
		b.WriteByte('\n')
	}
	if err := os.WriteFile(path, []byte(b.String()), 0o600); err != nil {
		t.Fatal(err)
	}
	return path
}

func msg(id, parent, role, text string) map[string]any {
	return map[string]any{
		"type": "message", "id": id, "parentId": parent, "timestamp": "2026-01-01T00:00:00Z",
		"message": map[string]any{"role": role, "content": text, "timestamp": 1},
	}
}

func TestReadActiveBranch(t *testing.T) {
	cwd := t.TempDir()
	path := writeSession(t, t.TempDir(), "s.jsonl", []map[string]any{
		{"type": "session", "version": 3, "id": "sess-1", "timestamp": "2026-01-01T00:00:00Z", "cwd": cwd},
		msg("a", "", "user", "hello"),
		msg("b", "a", "assistant", "hi"),
		msg("c", "b", "user", "abandoned"),
		msg("d", "b", "user", "follow this"),
		{"type": "custom", "id": "e", "parentId": "d", "customType": "rpiv-todo-state", "data": map[string]any{"tasks": []any{}}},
		msg("f", "e", "assistant", "done"),
		{"type": "session_info", "id": "g", "parentId": "f", "name": "Named session"},
	}, cwd)
	tr, err := Read(t.Context(), path)
	if err != nil {
		t.Fatal(err)
	}
	if tr.ID != "sess-1" || tr.LeafID != "g" || tr.Name != "Named session" {
		t.Fatalf("bad header: %+v", tr)
	}
	var texts []string
	for _, e := range tr.Entries {
		if e.Role == "user" || e.Role == "assistant" {
			var m struct {
				Content string `json:"content"`
			}
			_ = json.Unmarshal(e.Message, &m)
			texts = append(texts, m.Content)
		}
	}
	want := []string{"hello", "hi", "follow this", "done"}
	if strings.Join(texts, "|") != strings.Join(want, "|") {
		t.Fatalf("entries = %v, want %v", texts, want)
	}
}

func TestCustomMessageKeepsMetadata(t *testing.T) {
	cwd := t.TempDir()
	path := writeSession(t, t.TempDir(), "s.jsonl", []map[string]any{
		{"type": "session", "version": 3, "id": "sess-1", "timestamp": "2026-01-01T00:00:00Z", "cwd": cwd},
		{
			"type": "custom_message", "id": "a", "parentId": "",
			"timestamp":  "2026-01-01T00:00:00Z",
			"customType": "background-task-notification",
			"content":    "<background-task-notification>failed</background-task-notification>",
			"display":    true,
			"details":    map[string]any{"name": "Build", "status": "failed"},
		},
	}, cwd)
	tr, err := Read(t.Context(), path)
	if err != nil {
		t.Fatal(err)
	}
	if len(tr.Entries) != 1 {
		t.Fatalf("entries = %d, want 1", len(tr.Entries))
	}
	entry := tr.Entries[0]
	if entry.CustomType != "background-task-notification" {
		t.Fatalf("customType = %q", entry.CustomType)
	}
	var details struct {
		Name   string `json:"name"`
		Status string `json:"status"`
	}
	if err := json.Unmarshal(entry.Data, &details); err != nil {
		t.Fatal(err)
	}
	if details.Name != "Build" || details.Status != "failed" {
		t.Fatalf("details = %+v", details)
	}
}

// pi's context_edit entries reach the page with their target and raw
// replacement; an edit on another branch does not.
func TestReadContextEdits(t *testing.T) {
	cwd := t.TempDir()
	path := writeSession(t, t.TempDir(), "s.jsonl", []map[string]any{
		{"type": "session", "version": 3, "id": "sess-1", "timestamp": "2026-01-01T00:00:00Z", "cwd": cwd},
		msg("a", "", "user", "read the big file"),
		{
			"type": "message", "id": "b", "parentId": "a", "timestamp": "2026-01-01T00:00:01Z",
			"message": map[string]any{
				"role": "assistant", "content": []any{}, "stopReason": "error",
				"errorMessage": "prompt is too long: 213462 tokens > 200000 maximum", "timestamp": 2,
			},
		},
		{"type": "context_edit", "id": "x", "parentId": "b", "timestamp": "2026-01-01T00:00:02Z", "targetId": "a", "replacement": nil},
		{"type": "context_edit", "id": "c", "parentId": "b", "timestamp": "2026-01-01T00:00:02Z", "targetId": "b", "replacement": nil},
		{
			"type": "context_edit", "id": "d", "parentId": "c", "timestamp": "2026-01-01T00:00:03Z", "targetId": "a",
			"replacement": map[string]any{"content": "shorter"},
		},
		{"type": "context_edit", "id": "e", "parentId": "d", "timestamp": "2026-01-01T00:00:04Z", "targetId": ""},
		{
			"type": "compaction", "id": "f", "parentId": "e", "timestamp": "2026-01-01T00:00:05Z",
			"summary": "summary", "firstKeptEntryId": "a", "tokensBefore": 1000,
		},
	}, cwd)
	tr, err := Read(t.Context(), path)
	if err != nil {
		t.Fatal(err)
	}
	var got []string
	for _, e := range tr.Entries {
		if e.Type != "context_edit" {
			continue
		}
		got = append(got, e.ID+">"+e.TargetID+"="+string(e.Replacement))
	}
	want := []string{`c>b=null`, `d>a={"content":"shorter"}`}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("context edits = %q, want %q", got, want)
	}
	data, err := json.Marshal(tr.Entries[2])
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(data), `"targetId":"b","replacement":null`) {
		t.Fatalf("encoded edit = %s", data)
	}
	data, err = json.Marshal(tr.Entries[0])
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(data), "replacement") || strings.Contains(string(data), "targetId") {
		t.Fatalf("encoded message carries edit fields: %s", data)
	}
}

// The bridge's deletion records (ADR-037) reach the page with their data on
// the branch they were made on; a record on another branch does not.
func TestReadDeletionRecords(t *testing.T) {
	cwd := t.TempDir()
	path := writeSession(t, t.TempDir(), "s.jsonl", []map[string]any{
		{"type": "session", "version": 3, "id": "sess-1", "timestamp": "2026-01-01T00:00:00Z", "cwd": cwd},
		msg("a", "", "user", "first"),
		msg("b", "a", "assistant", "reply"),
		{
			"type": "custom", "id": "x", "parentId": "b", "timestamp": "2026-01-01T00:00:02Z",
			"customType": "brandy-agent-delete", "data": map[string]any{"ids": []string{"a"}},
		},
		{
			"type": "custom", "id": "c", "parentId": "b", "timestamp": "2026-01-01T00:00:03Z",
			"customType": "brandy-agent-delete", "data": map[string]any{"ids": []string{"a", "b"}},
		},
		{"type": "context_edit", "id": "d", "parentId": "c", "timestamp": "2026-01-01T00:00:04Z", "targetId": "a", "replacement": nil},
	}, cwd)
	tr, err := Read(t.Context(), path)
	if err != nil {
		t.Fatal(err)
	}
	var got []string
	for _, e := range tr.Entries {
		switch e.Type {
		case "custom":
			got = append(got, e.ID+":"+e.CustomType+"="+string(e.Data))
		case "context_edit":
			got = append(got, e.ID+">"+e.TargetID)
		}
	}
	want := []string{`c:brandy-agent-delete={"ids":["a","b"]}`, `d>a`}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("deletion entries = %q, want %q", got, want)
	}
}

// System messages patch the prompt; a compaction's snapshot replaces what
// came before it, as in pi's context.
func TestContextBreakdownMergesSystemPrompt(t *testing.T) {
	cwd := t.TempDir()
	path := writeSession(t, t.TempDir(), "s.jsonl", []map[string]any{
		{"type": "session", "version": 3, "id": "sess-1", "timestamp": "2026-01-01T00:00:00Z", "cwd": cwd},
		{
			"type": "message", "id": "s0", "parentId": "", "timestamp": "2026-01-01T00:00:00Z",
			"message": map[string]any{"role": "system", "content": strings.Repeat("x", 400)},
		},
		{
			"type": "compaction", "id": "c1", "parentId": "s0", "timestamp": "2026-01-01T00:00:01Z",
			"summary": "older work", "tokensBefore": 100,
			"systemMessage": map[string]any{
				"role":    "system",
				"content": "",
				"sections": map[string]any{
					"preamble":        "abcdefgh",
					"tools":           "12345678",
					"skills":          "1234",
					"project_context": "123456",
					"ponytail":        "12",
				},
			},
		},
		{
			"type": "message", "id": "s2", "parentId": "c1", "timestamp": "2026-01-01T00:00:02Z",
			"message": map[string]any{
				"role":    "system",
				"content": "",
				"sections": map[string]any{
					"preamble": "abcdefghijkl",
					"ponytail": nil,
					"skills":   "12345678",
				},
			},
		},
	}, cwd)
	tr, err := Read(t.Context(), path)
	if err != nil {
		t.Fatal(err)
	}
	want := &ContextBreakdown{System: 3, Tools: 2, Skills: 2, Project: 2, Sections: map[string]int{
		"preamble": 3, "tools": 2, "skills": 2, "project_context": 2,
	}}
	if !reflect.DeepEqual(tr.Context, want) {
		t.Fatalf("context = %+v, want %+v", tr.Context, want)
	}
}

func TestListExcludesNestedSubagentRuns(t *testing.T) {
	base := t.TempDir()
	t.Setenv("PI_CODING_AGENT_SESSION_DIR", base)
	cwd := t.TempDir()
	dir := filepath.Join(base, EncodeWorkspace(cwd))
	writeSession(t, dir, "main.jsonl", []map[string]any{
		{"type": "session", "version": 3, "id": "main-1", "timestamp": "2026-01-01T00:00:00Z", "cwd": cwd},
		msg("a", "", "user", "main task"),
	}, cwd)
	nested := filepath.Join(dir, "main", "run-0")
	writeSession(t, nested, "session.jsonl", []map[string]any{
		{"type": "session", "version": 3, "id": "child-1", "timestamp": "2026-01-01T00:00:00Z", "cwd": cwd},
		msg("a", "", "user", "child task"),
	}, cwd)
	list, err := List(cwd, 10)
	if err != nil {
		t.Fatal(err)
	}
	if len(list) != 1 || list[0].ID != "main-1" {
		t.Fatalf("unexpected list: %+v", list)
	}
	if list[0].Title != "main task" {
		t.Fatalf("title = %q", list[0].Title)
	}
}

func TestListRefreshesRewrittenSession(t *testing.T) {
	base := t.TempDir()
	t.Setenv("PI_CODING_AGENT_SESSION_DIR", base)
	cwd := t.TempDir()
	dir := filepath.Join(base, EncodeWorkspace(cwd))
	writeSession(t, dir, "main.jsonl", []map[string]any{
		{"type": "session", "version": 3, "id": "main-1", "timestamp": "2026-01-01T00:00:00Z", "cwd": cwd},
		msg("a", "", "user", "first title"),
		{"type": "session_info", "id": "b", "parentId": "a", "name": "first"},
	}, cwd)
	list, err := List(cwd, 10)
	if err != nil {
		t.Fatal(err)
	}
	if len(list) != 1 || list[0].Title != "first" {
		t.Fatalf("list = %#v", list)
	}
	writeSession(t, dir, "main.jsonl", []map[string]any{
		{"type": "session", "version": 3, "id": "main-1", "timestamp": "2026-01-01T00:00:00Z", "cwd": cwd},
		msg("a", "", "user", "first title"),
		{"type": "session_info", "id": "b", "parentId": "a", "name": "renamed after the cache"},
	}, cwd)
	list, err = List(cwd, 10)
	if err != nil {
		t.Fatal(err)
	}
	if len(list) != 1 || list[0].Title != "renamed after the cache" {
		t.Fatalf("cache returned a stale title: %#v", list)
	}
}

func TestListReadsCompanionHistory(t *testing.T) {
	base := t.TempDir()
	t.Setenv("PI_CODING_AGENT_SESSION_DIR", base)
	cwd := t.TempDir()
	dir := filepath.Join(base, EncodeWorkspace(cwd))
	const id = "176bf29c-1ddf-4ed2-afc9-2ff46b2d6535"
	const other = "fb46dd40-3dbe-4c1f-a718-2a9182695c16"
	const timestamp = "2026-01-01T00:00:00Z"
	marker := func(entryID string, parentID, data any) map[string]any {
		return map[string]any{"type": "custom", "id": entryID, "parentId": parentID, "timestamp": timestamp, "customType": "brandy-agent:companion", "data": data}
	}
	for _, tc := range []struct {
		name, want string
		entries    []map[string]any
	}{
		{"ordinary", "", nil},
		{"companion", id, []map[string]any{
			marker("1234abcd", nil, map[string]any{"id": id}),
			{"type": "custom", "id": "1234abce", "customType": "other:entry", "data": map[string]any{"id": other}},
		}},
		{"latest", other, []map[string]any{
			marker("1234abcd", nil, map[string]any{"id": id}),
			marker("1234abce", "1234abcd", map[string]any{"id": other}),
		}},
		{"invalid latest", "", []map[string]any{
			marker("1234abcd", nil, map[string]any{"id": id}),
			marker("1234abce", "1234abcd", map[string]any{"id": 42}),
		}},
		{"invalid shape", "", []map[string]any{
			marker("1234abcd", nil, id),
			marker("1234abce", "1234abcd", map[string]any{"id": strings.Repeat("a", 1024)}),
			marker("1234abcf", "1234abce", map[string]any{"ID": id}),
		}},
		{"unrelated records", "", []map[string]any{
			{"type": "custom_message", "customType": "brandy-agent:companion", "data": map[string]any{"id": id}},
			{"type": "custom", "CustomType": "brandy-agent:companion", "data": map[string]any{"id": id}},
			{"Type": "custom", "customType": "brandy-agent:companion", "data": map[string]any{"id": id}},
			{"type": "custom", "customType": "other:entry", "data": map[string]any{"id": id, "customType": "brandy-agent:companion"}},
			msg("1234abcd", "", "assistant", `{"type":"custom","customType":"brandy-agent:companion","data":{"id":"`+id+`"}}`),
		}},
		{"long with early marker", id, []map[string]any{
			marker("1234abcd", nil, map[string]any{"id": id}),
			msg("1234abce", "1234abcd", "assistant", strings.Repeat("x", maxIndexBytes)),
			marker("1234abcf", "1234abce", map[string]any{"id": other}),
		}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			lines := []map[string]any{{"type": "session", "version": 3, "id": tc.name, "timestamp": timestamp, "cwd": cwd}}
			lines = append(lines, tc.entries...)
			lines = append(lines, msg("1234abde", "", "user", "Hello"))
			path := writeSession(t, dir, tc.name+".jsonl", lines, cwd)
			sum, err := ReadSummary(path)
			if err != nil {
				t.Fatal(err)
			}
			if sum.CompanionID != tc.want {
				t.Fatalf("companionId = %q, want %q", sum.CompanionID, tc.want)
			}
			data, err := json.Marshal(sum)
			if err != nil {
				t.Fatal(err)
			}
			if strings.Contains(string(data), `"companionId":`) != (tc.want != "") {
				t.Fatalf("unexpected companionId presence: %s", data)
			}
		})
	}
	list, err := List(cwd, 10)
	if err != nil {
		t.Fatal(err)
	}
	for _, sum := range list {
		if sum.ID == "companion" {
			if sum.Title != "Hello" || sum.CompanionID != id {
				t.Fatalf("unexpected companion list row: %+v", sum)
			}
			return
		}
	}
	t.Fatal("companion session was omitted from list")
}

func TestSummaryIgnoresUnterminatedRecordAtIndexLimit(t *testing.T) {
	cwd := t.TempDir()
	path := writeSession(t, t.TempDir(), "growing.jsonl", []map[string]any{
		{"type": "session", "version": 3, "id": "session-1", "timestamp": "2026-01-01T00:00:00Z", "cwd": cwd},
	}, cwd)
	info, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	marker := `{"type":"custom","id":"1234abcd","parentId":null,"customType":"brandy-agent:companion","data":{"id":"176bf29c-1ddf-4ed2-afc9-2ff46b2d6535"}}`
	// The old stat can still be cached when pi appends a record. The prefix
	// ends in valid JSON whitespace, but the newline is outside the budget.
	f, err := os.OpenFile(path, os.O_APPEND|os.O_WRONLY, 0o600)
	if err != nil {
		t.Fatal(err)
	}
	_, err = f.WriteString(marker + strings.Repeat(" ", maxIndexBytes-int(info.Size())-len(marker)) + "\n")
	closeErr := f.Close()
	if err != nil || closeErr != nil {
		t.Fatalf("append marker: %v; close: %v", err, closeErr)
	}
	sum, err := scanFile(path, cwd, info)
	if err != nil || sum.CompanionID != "" {
		t.Fatalf("unexpected summary of a record crossing the scan limit: %+v, %v", sum, err)
	}
}

func TestSearchFindsActiveBranchText(t *testing.T) {
	base := t.TempDir()
	t.Setenv("PI_CODING_AGENT_SESSION_DIR", base)
	cwd := t.TempDir()
	dir := filepath.Join(base, EncodeWorkspace(cwd))
	writeSession(t, dir, "main.jsonl", []map[string]any{
		{"type": "session", "version": 3, "id": "main-1", "timestamp": "2026-01-01T00:00:00Z", "cwd": cwd},
		msg("a", "", "user", "please fix the cache invalidation bug"),
		msg("b", "a", "assistant", "I found the watcher rename branch."),
		msg("c", "b", "assistant", "abandoned branch mention"),
	}, cwd)

	hits, err := Search(t.Context(), cwd, "WATCHER", 10)
	if err != nil {
		t.Fatal(err)
	}
	if len(hits) != 1 {
		t.Fatalf("hits = %d, want 1: %+v", len(hits), hits)
	}
	if hits[0].ID != "main-1" || hits[0].Role != "assistant" {
		t.Fatalf("unexpected hit: %+v", hits[0])
	}
	if !strings.Contains(hits[0].Snippet, "watcher rename") {
		t.Fatalf("snippet = %q", hits[0].Snippet)
	}
}

func TestConfiguredHistoryUsesOnlyItsOwnSessionRoot(t *testing.T) {
	terminal := t.TempDir()
	private := t.TempDir()
	cwd := t.TempDir()
	t.Setenv("PI_CODING_AGENT_DIR", terminal)
	t.Setenv("PI_CODING_AGENT_SESSION_DIR", private)
	if err := os.Mkdir(filepath.Join(cwd, ".pi"), 0700); err != nil {
		t.Fatal(err)
	}
	cfg, err := json.Marshal(map[string]string{"sessionDir": filepath.Join(terminal, "sessions")})
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(cwd, ".pi", "settings.json"), cfg, 0600); err != nil {
		t.Fatal(err)
	}
	old := writeSession(t, filepath.Join(terminal, "sessions"), "old.jsonl", []map[string]any{
		{"type": "session", "version": 3, "id": "terminal-session", "cwd": cwd},
	}, cwd)
	new := writeSession(t, private, "new.jsonl", []map[string]any{
		{"type": "session", "version": 3, "id": "brandy-agent-session", "cwd": cwd},
	}, cwd)
	if AllowedPath(old) || !AllowedPath(new) {
		t.Fatal("profile path validation mixed private and terminal sessions")
	}
	link := filepath.Join(private, EncodeWorkspace(cwd))
	if err := os.Symlink(filepath.Dir(old), link); err == nil && AllowedPath(filepath.Join(link, filepath.Base(old))) {
		t.Fatal("accepted a path linked to terminal history")
	}
	list, err := List(cwd, 10)
	if err != nil || len(list) != 1 || list[0].ID != "brandy-agent-session" {
		t.Fatalf("listed sessions outside the active profile: %+v (%v)", list, err)
	}
}

func TestConfiguredHistoryRejectsSessionRootReplacedWithLink(t *testing.T) {
	base := t.TempDir()
	private := filepath.Join(base, "sessions")
	if err := os.Mkdir(private, 0700); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PI_CODING_AGENT_SESSION_DIR", private)
	cwd := t.TempDir()
	old := writeSession(t, t.TempDir(), "terminal.jsonl", []map[string]any{
		{"type": "session", "version": 3, "id": "old-terminal", "cwd": cwd},
		msg("user", "", "user", "legacy prompt"),
	}, cwd)
	if _, err := List(cwd, 10); err != nil {
		t.Fatal(err)
	}
	if err := os.Rename(private, filepath.Join(base, "old-profile-root")); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(filepath.Dir(old), private); err != nil {
		t.Skipf("cannot create fixture symbolic link: %v", err)
	}
	linked := filepath.Join(private, filepath.Base(old))
	if AllowedPath(linked) || CheckNewSessionRoot() == nil {
		t.Fatal("accepted terminal history via a replaced private session root")
	}
	list, err := List(cwd, 10)
	if err != nil || len(list) != 0 {
		t.Fatalf("listed history through a linked root: %+v (%v)", list, err)
	}
	hits, err := Search(t.Context(), cwd, "legacy prompt", 10)
	if err != nil || len(hits) != 0 {
		t.Fatalf("searched history through a linked root: %+v (%v)", hits, err)
	}
}

// countingReaderAt counts the bytes and reads of a history read. lowest is
// the lowest offset read after the first read, which is the header.
type countingReaderAt struct {
	r      io.ReaderAt
	n      int64
	reads  int
	lowest int64
	onRead func()
}

func newCounter(data []byte) *countingReaderAt {
	return &countingReaderAt{r: bytes.NewReader(data), lowest: int64(len(data))}
}

func (c *countingReaderAt) ReadAt(p []byte, off int64) (int, error) {
	n, err := c.r.ReadAt(p, off)
	c.n += int64(n)
	c.reads++
	if c.reads > 1 {
		c.lowest = min(c.lowest, off)
	}
	if c.onRead != nil {
		c.onRead()
	}
	return n, err
}

func jsonl(t *testing.T, lines ...map[string]any) []byte {
	t.Helper()
	var b bytes.Buffer
	for _, line := range lines {
		data, err := json.Marshal(line)
		if err != nil {
			t.Fatal(err)
		}
		b.Write(data)
		b.WriteByte('\n')
	}
	return b.Bytes()
}

func entryIDs(tr Transcript) string {
	ids := make([]string, 0, len(tr.Entries))
	for _, e := range tr.Entries {
		ids = append(ids, e.ID)
	}
	return strings.Join(ids, ",")
}

func TestSearchMatchesOnlyTitleOfTruncatedSession(t *testing.T) {
	base := t.TempDir()
	t.Setenv("PI_CODING_AGENT_SESSION_DIR", base)
	cwd := t.TempDir()
	dir := filepath.Join(base, EncodeWorkspace(cwd))
	padding := strings.Repeat("p", 64<<10)
	lines := []map[string]any{
		{"type": "session", "version": 3, "id": "big-1", "timestamp": "2026-01-01T00:00:00Z", "cwd": cwd},
		msg("a", "", "user", "refactor the billing module"),
		msg("b", "a", "assistant", "a zebra answer, possibly on an abandoned fork"),
	}
	// The prefix within the search budget ends on b's branch, but the file's
	// real leaf is past the budget and cannot be confirmed.
	parent := "b"
	for i := 0; int64(i*len(padding)) <= maxSearchBytes; i++ {
		id := fmt.Sprintf("pad-%d", i)
		lines = append(lines, msg(id, parent, "assistant", padding))
		parent = id
	}
	writeSession(t, dir, "big.jsonl", lines, cwd)

	hits, err := Search(t.Context(), cwd, "zebra", 10)
	if err != nil {
		t.Fatal(err)
	}
	if len(hits) != 0 {
		t.Fatalf("body of a truncated session matched: %+v", hits)
	}
	hits, err = Search(t.Context(), cwd, "billing", 10)
	if err != nil {
		t.Fatal(err)
	}
	if len(hits) != 1 || hits[0].ID != "big-1" || hits[0].Role != "" {
		t.Fatalf("title hits = %+v", hits)
	}
}

// bigSession writes a session whose "old title" rename sits in the index
// prefix and whose filler pushes the end of the file past it.
func bigSession(t *testing.T) (cwd, dir, path string) {
	t.Helper()
	base := t.TempDir()
	t.Setenv("PI_CODING_AGENT_SESSION_DIR", base)
	cwd = t.TempDir()
	dir = filepath.Join(base, EncodeWorkspace(cwd))
	path = writeSession(t, dir, "big.jsonl", []map[string]any{
		{"type": "session", "version": 3, "id": "big-1", "timestamp": "2026-01-01T00:00:00Z", "cwd": cwd},
		msg("a", "", "user", "first prompt"),
		{"type": "session_info", "id": "b", "parentId": "a", "name": "old title"},
		msg("c", "b", "assistant", strings.Repeat("x", maxIndexBytes)),
	}, cwd)
	return cwd, dir, path
}

func appendText(t *testing.T, path, text string) {
	t.Helper()
	f, err := os.OpenFile(path, os.O_APPEND|os.O_WRONLY, 0o600)
	if err != nil {
		t.Fatal(err)
	}
	_, err = f.WriteString(text)
	closeErr := f.Close()
	if err != nil || closeErr != nil {
		t.Fatalf("append: %v; close: %v", err, closeErr)
	}
}

func listTitle(t *testing.T, cwd string) string {
	t.Helper()
	list, err := List(cwd, 10)
	if err != nil {
		t.Fatal(err)
	}
	if len(list) != 1 {
		t.Fatalf("list = %+v", list)
	}
	return list[0].Title
}

func TestListTitleUsesRenameBeyondIndexPrefix(t *testing.T) {
	cwd, _, path := bigSession(t)
	appendText(t, path, `{"type":"session_info","id":"d","parentId":"c","name":"new title"}`+"\n")
	if got := listTitle(t, cwd); got != "new title" {
		t.Fatalf("list title = %q", got)
	}
	sum, err := ReadSummary(path)
	if err != nil || sum.Title != "new title" {
		t.Fatalf("summary title = %q, %v", sum.Title, err)
	}
}

func TestListTitleHonoursClearBeyondIndexPrefix(t *testing.T) {
	cwd, _, path := bigSession(t)
	appendText(t, path, `{"type":"session_info","id":"d","parentId":"c","name":""}`+"\n")
	appendText(t, path, `{"type":"message","id":"e","parentId":"d","message":{"role":"assistant","content":"mentions \"session_info\" in text"}}`+"\n")
	if got := listTitle(t, cwd); got != "first prompt" {
		t.Fatalf("list title = %q, want the first user message", got)
	}
}

// Regression guard: a record pi is still appending is never parsed.
func TestListTitleIgnoresUnterminatedTailRecord(t *testing.T) {
	cwd, _, path := bigSession(t)
	appendText(t, path, `{"type":"session_info","id":"d","parentId":"c","name":"half written"}`)
	if got := listTitle(t, cwd); got != "old title" {
		t.Fatalf("list title = %q", got)
	}
}

func TestListTitleRefreshesAfterTailAppend(t *testing.T) {
	cwd, _, path := bigSession(t)
	if got := listTitle(t, cwd); got != "old title" {
		t.Fatalf("list title = %q", got)
	}
	appendText(t, path, `{"type":"session_info","id":"d","parentId":"c","name":"renamed later"}`+"\n")
	if got := listTitle(t, cwd); got != "renamed later" {
		t.Fatalf("cached list title = %q", got)
	}
}

func TestSearchMatchesRenameBeyondIndexPrefix(t *testing.T) {
	cwd, _, path := bigSession(t)
	appendText(t, path, `{"type":"session_info","id":"d","parentId":"c","name":"quarterly zebra report"}`+"\n")
	hits, err := Search(t.Context(), cwd, "zebra", 10)
	if err != nil {
		t.Fatal(err)
	}
	if len(hits) != 1 || hits[0].ID != "big-1" || hits[0].Title != "quarterly zebra report" {
		t.Fatalf("hits = %+v", hits)
	}
}

func TestListTitleReadsRecordCrossingIndexLimit(t *testing.T) {
	base := t.TempDir()
	t.Setenv("PI_CODING_AGENT_SESSION_DIR", base)
	cwd := t.TempDir()
	dir := filepath.Join(base, EncodeWorkspace(cwd))
	path := writeSession(t, dir, "cross.jsonl", []map[string]any{
		{"type": "session", "version": 3, "id": "cross-1", "timestamp": "2026-01-01T00:00:00Z", "cwd": cwd},
		msg("a", "", "user", "first prompt"),
		{"type": "session_info", "id": "b", "parentId": "a", "name": "old title"},
	}, cwd)
	info, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	// A filler message ends just before the prefix limit, so the record
	// starts before the limit and ends after it.
	record := `{"type":"session_info","id":"d","parentId":"c","name":"new title"}`
	empty := len(jsonl(t, msg("c", "b", "assistant", "")))
	filler := jsonl(t, msg("c", "b", "assistant", strings.Repeat("x", maxIndexBytes-int(info.Size())-empty-len(record)/2)))
	if start := int(info.Size()) + len(filler); start >= maxIndexBytes || start+len(record) <= maxIndexBytes {
		t.Fatalf("record spans [%d, %d), limit %d", start, start+len(record), maxIndexBytes)
	}
	appendText(t, path, string(filler)+record+"\n")
	appendText(t, path, `{"type":"message","id":"e","parentId":"d","message":{"role":"assistant","content":"done"}}`+"\n")
	if got := listTitle(t, cwd); got != "new title" {
		t.Fatalf("list title = %q", got)
	}
}

func TestListReadsTailsOnlyForKeptRows(t *testing.T) {
	cwd, dir, newer := bigSession(t)
	appendText(t, newer, `{"type":"session_info","id":"d","parentId":"c","name":"newer title"}`+"\n")
	data, err := os.ReadFile(newer)
	if err != nil {
		t.Fatal(err)
	}
	older := filepath.Join(dir, "older.jsonl")
	data = bytes.Replace(data, []byte(`"id":"big-1"`), []byte(`"id":"big-2"`), 1)
	data = bytes.Replace(data, []byte("newer title"), []byte("older title"), 1)
	if err := os.WriteFile(older, data, 0o600); err != nil {
		t.Fatal(err)
	}
	past := time.Now().Add(-time.Hour)
	if err := os.Chtimes(older, past, past); err != nil {
		t.Fatal(err)
	}
	titled := func(path string) bool {
		summaryCache.Lock()
		defer summaryCache.Unlock()
		return summaryCache.entries[path+"\x00"+cwd].titled
	}

	list, err := List(cwd, 1)
	if err != nil || len(list) != 1 || list[0].Title != "newer title" {
		t.Fatalf("list = %+v, %v", list, err)
	}
	if !titled(newer) || titled(older) {
		t.Fatalf("tail scans: kept row %v, dropped row %v", titled(newer), titled(older))
	}
	list, err = List(cwd, 2)
	if err != nil || len(list) != 2 || list[1].Title != "older title" {
		t.Fatalf("list = %+v, %v", list, err)
	}
}

// patternReaderAt serves size bytes of identical newline-terminated lines
// without storing them, and counts the bytes read.
type patternReaderAt struct {
	size int64
	line []byte
	n    int64
}

func (p *patternReaderAt) ReadAt(b []byte, off int64) (int, error) {
	if off >= p.size {
		return 0, io.EOF
	}
	n := int(min(int64(len(b)), p.size-off))
	for i := 0; i < n; {
		i += copy(b[i:n], p.line[(off+int64(i))%int64(len(p.line)):])
	}
	p.n += int64(n)
	if n < len(b) {
		return n, io.EOF
	}
	return n, nil
}

func TestTailScanParsesOnlyBlocksWithToken(t *testing.T) {
	// Quote-dense JSON that mentions session_info only in escaped text.
	line := []byte(`{"type":"message","message":{"content":"\"session_info\" \"key\": \"value\"`)
	line = append(line, bytes.Repeat([]byte(`\"x\" `), 4096/6)...)
	line = append(line, "\"}}\n"...)
	r := &patternReaderAt{size: 64 << 20, line: line}
	from := int64(maxIndexBytes)
	tail, err := latestSessionInfo(r, from, r.size)
	if err != nil {
		t.Fatal(err)
	}
	if tail.found || tail.parsed != 0 {
		t.Fatalf("tail = %+v, want no record and no parsed lines", tail)
	}
	if r.n > r.size-from+titleScanBlockBytes {
		t.Fatalf("read %d bytes for a %d byte tail", r.n, r.size-from)
	}

	// The same lines followed by a rename: only the record line is parsed.
	data := append(bytes.Repeat(line, 4*titleScanBlockBytes/len(line)), `{"type":"session_info","id":"r","name":"late title"}`+"\n"...)
	tail, err = latestSessionInfo(bytes.NewReader(data), 0, int64(len(data)))
	if err != nil || !tail.found || tail.name != "late title" || tail.parsed != 1 {
		t.Fatalf("tail = %+v, %v", tail, err)
	}
}

// The transcript's title inputs follow the list: Name is only the explicit
// name, and FirstMessage is the first user text in file order, not on the
// active branch.
func TestTranscriptTitleMatchesListAcrossBranches(t *testing.T) {
	base := t.TempDir()
	t.Setenv("PI_CODING_AGENT_SESSION_DIR", base)
	cwd := t.TempDir()
	dir := filepath.Join(base, EncodeWorkspace(cwd))
	image := map[string]any{
		"type": "message", "id": "img", "parentId": nil, "timestamp": "2026-01-01T00:00:00Z",
		"message": map[string]any{"role": "user", "content": []any{map[string]any{"type": "image", "data": "AAAA", "mimeType": "image/png"}}},
	}
	path := writeSession(t, dir, "branches.jsonl", []map[string]any{
		{"type": "session", "version": 3, "id": "branches-1", "timestamp": "2026-01-01T00:00:00Z", "cwd": cwd},
		image,
		msg("blank", "", "user", " \n\t"),
		msg("a", "", "user", "  first\n  root  "),
		msg("a2", "a", "assistant", "reply A"),
		msg("b", "", "user", "second root"),
		msg("b2", "b", "assistant", "reply B"),
	}, cwd)

	tr, err := ReadAt(t.Context(), path, "b2")
	if err != nil {
		t.Fatal(err)
	}
	if tr.Name != "" {
		t.Fatalf("Name = %q, want empty without a session_info", tr.Name)
	}
	if tr.FirstMessage != "first root" {
		t.Fatalf("FirstMessage = %q, want the first user text in file order", tr.FirstMessage)
	}
	for _, e := range tr.Entries {
		if e.ID == "a" {
			t.Fatalf("branch B contains entry a: %s", entryIDs(tr))
		}
	}
	sum, err := ReadSummary(path)
	if err != nil || sum.Title != tr.FirstMessage {
		t.Fatalf("summary title = %q, %v; want %q", sum.Title, err, tr.FirstMessage)
	}
}

func TestTranscriptNameIsExplicitAndTrimmed(t *testing.T) {
	cwd := t.TempDir()
	path := writeSession(t, t.TempDir(), "s.jsonl", []map[string]any{
		{"type": "session", "version": 3, "id": "s-1", "timestamp": "2026-01-01T00:00:00Z", "cwd": cwd},
		msg("a", "", "user", "hello"),
		{"type": "session_info", "id": "b", "parentId": "a", "name": "  Named  "},
		{"type": "session_info", "id": "c", "parentId": "b", "name": "   "},
	}, cwd)
	tr, err := Read(t.Context(), path)
	if err != nil {
		t.Fatal(err)
	}
	if tr.Name != "" || tr.FirstMessage != "hello" {
		t.Fatalf("cleared name: Name = %q, FirstMessage = %q", tr.Name, tr.FirstMessage)
	}
}

func TestExplicitNameSummaryProjection(t *testing.T) {
	cwd := t.TempDir()
	path := writeSession(t, t.TempDir(), "s.jsonl", []map[string]any{
		{"type": "session", "version": 3, "id": "s-1", "timestamp": "2026-01-01T00:00:00Z", "cwd": cwd},
		msg("a", "", "user", "hello"),
		{"type": "session_info", "id": "b", "parentId": "a", "name": "Second  chat"},
	}, cwd)
	tr, err := Read(t.Context(), path)
	if err != nil || tr.Name != "Second  chat" {
		t.Fatalf("transcript name = %q, %v", tr.Name, err)
	}
	sum, err := ReadSummary(path)
	if err != nil || sum.Title != "Second chat" {
		t.Fatalf("summary title = %q, %v", sum.Title, err)
	}
}

func TestSummaryTitleEmptyWithoutNameOrText(t *testing.T) {
	cwd := t.TempDir()
	path := writeSession(t, t.TempDir(), "s.jsonl", []map[string]any{
		{"type": "session", "version": 3, "id": "s-1", "timestamp": "2026-01-01T00:00:00Z", "cwd": cwd},
		{
			"type": "message", "id": "a", "parentId": nil, "timestamp": "2026-01-01T00:00:00Z",
			"message": map[string]any{"role": "user", "content": []any{map[string]any{"type": "image", "data": "AAAA", "mimeType": "image/png"}}},
		},
	}, cwd)
	sum, err := ReadSummary(path)
	if err != nil || sum.Title != "" {
		t.Fatalf("summary title = %q, %v; want empty for the frontend's placeholder", sum.Title, err)
	}
	tr, err := Read(t.Context(), path)
	if err != nil || tr.Name != "" || tr.FirstMessage != "" {
		t.Fatalf("transcript = %+v, %v", tr, err)
	}
}
