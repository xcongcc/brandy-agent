package sessions

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"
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
	tr, err := Read(path)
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
	tr, err := Read(path)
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

func TestContextBreakdownMergesSystemPrompt(t *testing.T) {
	cwd := t.TempDir()
	path := writeSession(t, t.TempDir(), "s.jsonl", []map[string]any{
		{"type": "session", "version": 3, "id": "sess-1", "timestamp": "2026-01-01T00:00:00Z", "cwd": cwd},
		{
			"type": "message", "id": "s1", "parentId": "", "timestamp": "2026-01-01T00:00:00Z",
			"message": map[string]any{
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
			"type": "message", "id": "s2", "parentId": "s1", "timestamp": "2026-01-01T00:00:01Z",
			"message": map[string]any{
				"role":    "system",
				"content": "",
				"sections": map[string]any{
					"preamble": "abcdefghijkl",
					"ponytail": nil,
				},
			},
		},
		{
			"type": "compaction", "id": "c1", "parentId": "s2", "timestamp": "2026-01-01T00:00:02Z",
			"summary": "older work", "tokensBefore": 100,
			"systemMessage": map[string]any{
				"role":    "system",
				"content": "",
				"sections": map[string]any{
					"skills": "12345678",
				},
			},
		},
	}, cwd)
	tr, err := Read(path)
	if err != nil {
		t.Fatal(err)
	}
	want := &ContextBreakdown{System: 3, Tools: 2, Skills: 2, Project: 2}
	if tr.Context == nil || *tr.Context != *want {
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

	hits, err := Search(cwd, "WATCHER", 10)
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
	hits, err := Search(cwd, "legacy prompt", 10)
	if err != nil || len(hits) != 0 {
		t.Fatalf("searched history through a linked root: %+v (%v)", hits, err)
	}
}

type countingReader struct {
	r io.Reader
	n int64
}

func (c *countingReader) Read(p []byte) (int, error) {
	n, err := c.r.Read(p)
	c.n += int64(n)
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

func TestReadBudgetBoundsOversizedLineAndFork(t *testing.T) {
	prefix := jsonl(t,
		map[string]any{"type": "session", "version": 3, "id": "s", "timestamp": "2026-01-01T00:00:00Z", "cwd": "/work"},
		msg("a", "", "user", "hello"),
		msg("b", "a", "assistant", "hi"),
	)
	// b is the last entry inside the budget; the active branch continues past
	// an oversized line and forks away from c after the budget.
	rest := jsonl(t,
		msg("c", "b", "user", strings.Repeat("x", 256<<10)),
		msg("d", "b", "user", "the real follow-up"),
		msg("e", "d", "assistant", "done"),
	)
	data := append(append([]byte(nil), prefix...), rest...)
	budget := int64(len(prefix) + 100)

	counter := &countingReader{r: bytes.NewReader(data)}
	tr, err := readFrom(counter, "", budget)
	if err != nil {
		t.Fatal(err)
	}
	if counter.n > budget+1 {
		t.Fatalf("read %d bytes, budget %d", counter.n, budget)
	}
	if !tr.Truncated || tr.LeafID != "b" || entryIDs(tr) != "a,b" {
		t.Fatalf("truncated read = truncated %v, leaf %q, entries %q", tr.Truncated, tr.LeafID, entryIDs(tr))
	}

	counter = &countingReader{r: bytes.NewReader(data)}
	if _, err := readFrom(counter, "e", budget); !errors.Is(err, ErrLeafNotLoaded) {
		t.Fatalf("leaf past the budget: err = %v, want ErrLeafNotLoaded", err)
	}
	if counter.n > budget+1 {
		t.Fatalf("read %d bytes, budget %d", counter.n, budget)
	}

	path := filepath.Join(t.TempDir(), "s.jsonl")
	if err := os.WriteFile(path, data, 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := readAt(path, "e", budget); !errors.Is(err, ErrLeafNotLoaded) {
		t.Fatalf("readAt leaf past the budget: err = %v, want ErrLeafNotLoaded", err)
	}
	tr, err = readAt(path, "e", int64(len(data)))
	if err != nil || tr.Truncated || entryIDs(tr) != "a,b,d,e" {
		t.Fatalf("full read = %q, truncated %v, err %v", entryIDs(tr), tr.Truncated, err)
	}
}

// frontend/src/store/chat.ts matches this message, because mygo transports
// only err.Error() to the page. Change both together.
func TestLeafNotLoadedMessageIsStable(t *testing.T) {
	if got := ErrLeafNotLoaded.Error(); got != "session leaf is not in the history read" {
		t.Fatalf("ErrLeafNotLoaded = %q", got)
	}
}

func TestReadMissingLeafWithinBudget(t *testing.T) {
	data := jsonl(t,
		map[string]any{"type": "session", "version": 3, "id": "s", "timestamp": "2026-01-01T00:00:00Z", "cwd": "/work"},
		msg("a", "", "user", "hello"),
	)
	if _, err := readFrom(bytes.NewReader(data), "missing", int64(len(data))); !errors.Is(err, ErrLeafNotLoaded) {
		t.Fatalf("err = %v, want ErrLeafNotLoaded", err)
	}
}

func TestReadBudgetExactSize(t *testing.T) {
	data := jsonl(t,
		map[string]any{"type": "session", "version": 3, "id": "s", "timestamp": "2026-01-01T00:00:00Z", "cwd": "/work"},
		msg("a", "", "user", "hello"),
		msg("b", "a", "assistant", "hi"),
	)
	tr, err := readFrom(bytes.NewReader(data), "", int64(len(data)))
	if err != nil || tr.Truncated || tr.LeafID != "b" || entryIDs(tr) != "a,b" {
		t.Fatalf("exact budget = %q, leaf %q, truncated %v, err %v", entryIDs(tr), tr.LeafID, tr.Truncated, err)
	}
	// One byte short: the last line's newline crosses the limit, so the line
	// is discarded even though its JSON is complete.
	tr, err = readFrom(bytes.NewReader(data), "", int64(len(data)-1))
	if err != nil || !tr.Truncated || tr.LeafID != "a" || entryIDs(tr) != "a" {
		t.Fatalf("short budget = %q, leaf %q, truncated %v, err %v", entryIDs(tr), tr.LeafID, tr.Truncated, err)
	}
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

	hits, err := Search(cwd, "zebra", 10)
	if err != nil {
		t.Fatal(err)
	}
	if len(hits) != 0 {
		t.Fatalf("body of a truncated session matched: %+v", hits)
	}
	hits, err = Search(cwd, "billing", 10)
	if err != nil {
		t.Fatal(err)
	}
	if len(hits) != 1 || hits[0].ID != "big-1" || hits[0].Role != "" {
		t.Fatalf("title hits = %+v", hits)
	}
}
