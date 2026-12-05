package sessions

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math/rand/v2"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
)

// oracleBranch is the reference reader: the whole file read forward, the
// active branch walked from its leaf, the context folded from the nearest
// compaction with a prompt snapshot, and the latest todo entry on the branch.
type oracleBranch struct {
	leaf    string
	entries []Entry
	context *ContextBreakdown
	todo    string
}

func oracle(t *testing.T, data []byte, leafID string) oracleBranch {
	t.Helper()
	byID := map[string]rawEntry{}
	var last string
	for _, line := range bytes.SplitAfter(data, []byte("\n")) {
		if len(line) == 0 || line[len(line)-1] != '\n' {
			continue
		}
		trimmed := bytes.TrimSpace(line)
		var re rawEntry
		if json.Unmarshal(trimmed, &re) != nil || re.ID == "" || re.Type == "session" {
			continue
		}
		re.Raw = append(json.RawMessage(nil), trimmed...)
		byID[re.ID] = re
		last = re.ID
	}
	out := oracleBranch{leaf: last}
	if leafID != "" {
		out.leaf = leafID
	}
	var chain []rawEntry // Newest first.
	for id := out.leaf; id != ""; {
		re, ok := byID[id]
		if !ok {
			break
		}
		chain = append(chain, re)
		id = re.ParentID
	}
	var system []rawEntry
	for _, re := range chain {
		if re.Type == "compaction" || (re.Type == "message" && bytes.Contains(re.Raw, systemToken)) {
			system = append(system, re)
		}
		if re.Type == "compaction" {
			var c struct {
				SystemMessage json.RawMessage `json:"systemMessage"`
			}
			if json.Unmarshal(re.Raw, &c) == nil && len(c.SystemMessage) > 0 && string(c.SystemMessage) != "null" {
				break
			}
		}
	}
	out.context = contextBreakdown(system)
	out.entries = []Entry{}
	for i := len(chain) - 1; i >= 0; i-- {
		if e, ok := displayEntry(chain[i]); ok {
			out.entries = append(out.entries, e)
			if carriesTodos(e) {
				out.todo = e.ID
			}
		}
	}
	return out
}

// readAllPages reads the first page and every earlier page.
func readAllPages(t *testing.T, data []byte, leafID string, lim limits) (Transcript, [][]Entry) {
	t.Helper()
	ctx := t.Context()
	size := int64(len(data))
	tr, err := readTranscript(ctx, bytes.NewReader(data), size, leafID, lim, true)
	if err != nil {
		t.Fatal(err)
	}
	pages := [][]Entry{tr.Entries}
	for c := tr.Earlier; c != nil; {
		page, err := readEarlier(ctx, bytes.NewReader(data), size, *c, lim)
		if err != nil {
			t.Fatalf("page %d: %v", len(pages), err)
		}
		if len(page.Entries) == 0 {
			t.Fatalf("page %d is empty", len(pages))
		}
		pages = append([][]Entry{page.Entries}, pages...)
		c = page.Earlier
	}
	return tr, pages
}

func concat(pages [][]Entry) []Entry {
	out := []Entry{}
	for _, p := range pages {
		out = append(out, p...)
	}
	return out
}

func ids(entries []Entry) string {
	out := make([]string, len(entries))
	for i, e := range entries {
		out[i] = e.ID
	}
	return strings.Join(out, ",")
}

// randomSession writes a pi-shaped tree: turns of a user message, assistant
// tool calls with approvals and results, and custom, label, system,
// compaction, and session_info entries, with the leaf moving to earlier
// entries now and then.
func randomSession(t *testing.T, seed uint64) []byte {
	t.Helper()
	r := rand.New(rand.NewPCG(seed, 1))
	lines := []map[string]any{{"type": "session", "version": 3, "id": fmt.Sprintf("sess-%d", seed), "timestamp": "2026-01-01T00:00:00Z", "cwd": "/work"}}
	var all []string
	leaf := ""
	n := 0
	add := func(entry map[string]any) string {
		n++
		id := fmt.Sprintf("%x", 0x1000+n)
		entry["id"] = id
		entry["parentId"] = leaf
		entry["timestamp"] = "2026-01-01T00:00:00Z"
		lines = append(lines, entry)
		all = append(all, id)
		leaf = id
		return id
	}
	text := func() string { return strings.Repeat("w", 20+r.IntN(260)) }
	message := func(m map[string]any) map[string]any { return map[string]any{"type": "message", "message": m} }
	calls := 0
	for range 40 + r.IntN(40) {
		if len(all) > 0 && r.IntN(6) == 0 {
			leaf = all[r.IntN(len(all))] // Tree navigation.
		}
		add(message(map[string]any{"role": "user", "content": text()}))
		for range r.IntN(3) {
			k := 1 + r.IntN(3)
			var blocks []any
			var callIDs []string
			for range k {
				calls++
				id := fmt.Sprintf("call-%d", calls)
				callIDs = append(callIDs, id)
				blocks = append(blocks, map[string]any{"type": "toolCall", "id": id, "name": "read", "arguments": map[string]any{}})
			}
			add(message(map[string]any{"role": "assistant", "content": append([]any{map[string]any{"type": "text", "text": text()}}, blocks...)}))
			for _, id := range callIDs {
				if r.IntN(2) == 0 {
					add(map[string]any{"type": "custom", "customType": approvalEntry, "data": map[string]any{"toolCallId": id, "tool": "read"}})
				}
				details := map[string]any{}
				if r.IntN(8) == 0 {
					details["todos"] = []any{map[string]any{"text": text(), "done": false}}
				}
				add(message(map[string]any{"role": "toolResult", "toolCallId": id, "toolName": "read", "content": []any{map[string]any{"type": "text", "text": text()}}, "details": details}))
			}
		}
		switch r.IntN(10) {
		case 0:
			add(map[string]any{"type": "custom", "customType": "rpiv-todo-state", "data": map[string]any{"tasks": []any{map[string]any{"subject": text()}}}})
		case 1:
			add(map[string]any{"type": "label", "targetId": leaf, "label": "x"})
		case 2:
			add(message(map[string]any{"role": "system", "content": text(), "sections": map[string]any{"tools": text()}}))
		case 3:
			c := map[string]any{"type": "compaction", "summary": text(), "tokensBefore": 100, "firstKeptEntryId": leaf}
			if r.IntN(2) == 0 {
				c["systemMessage"] = map[string]any{"role": "system", "content": text(), "sections": map[string]any{"skills": text()}}
			}
			add(c)
		case 4:
			add(map[string]any{"type": "session_info", "name": text()})
		case 5:
			add(map[string]any{"type": "custom_message", "customType": "note", "content": text(), "display": r.IntN(2) == 0})
		case 6:
			add(map[string]any{"type": "model_change", "provider": "p", "modelId": "m"})
		}
		add(message(map[string]any{"role": "assistant", "content": []any{map[string]any{"type": "text", "text": text()}}}))
	}
	return jsonl(t, lines...)
}

// pageOfCalls maps each tool call id to the page of the assistant entry
// that made it.
func pageOfCalls(t *testing.T, pages [][]Entry) map[string]int {
	t.Helper()
	out := map[string]int{}
	for i, page := range pages {
		for _, e := range page {
			if e.Type != "message" {
				continue
			}
			var m struct {
				Role    string `json:"role"`
				Content []struct {
					Type string `json:"type"`
					ID   string `json:"id"`
				} `json:"content"`
			}
			if json.Unmarshal(e.Message, &m) == nil && m.Role == "assistant" {
				for _, b := range m.Content {
					if b.Type == "toolCall" {
						out[b.ID] = i
					}
				}
			}
		}
	}
	return out
}

// resultCallID returns the call a tool result or approval belongs to.
func resultCallID(e Entry) string {
	if id := approvalCallID(e); id != "" {
		return id
	}
	var m struct {
		Role       string `json:"role"`
		ToolCallID string `json:"toolCallId"`
	}
	if e.Type == "message" && json.Unmarshal(e.Message, &m) == nil && m.Role == "toolResult" {
		return m.ToolCallID
	}
	return ""
}

func TestPagesConcatenateToActiveBranch(t *testing.T) {
	for _, lim := range []limits{{entries: 8, bytes: 1 << 30}, {entries: 1 << 30, bytes: 6000}, pageLimits} {
		for seed := range uint64(150) {
			data := randomSession(t, seed)
			want := oracle(t, data, "")
			tr, pages := readAllPages(t, data, "", lim)
			got := concat(pages)
			if tr.LeafID != want.leaf {
				t.Fatalf("seed %d: leaf %q, want %q", seed, tr.LeafID, want.leaf)
			}
			if !reflect.DeepEqual(got, want.entries) {
				t.Fatalf("seed %d, limits %+v: pages\n%s\nwant\n%s", seed, lim, ids(got), ids(want.entries))
			}
			if !reflect.DeepEqual(tr.Context, want.context) {
				t.Fatalf("seed %d: context %+v, want %+v", seed, tr.Context, want.context)
			}
			todo := ""
			if tr.TodoSnapshot != nil {
				todo = tr.TodoSnapshot.ID
			}
			for _, e := range tr.Entries {
				if carriesTodos(e) {
					if tr.TodoSnapshot != nil {
						t.Fatalf("seed %d: snapshot %q although the page has a todo entry", seed, todo)
					}
					todo = e.ID
				}
			}
			if todo != want.todo {
				t.Fatalf("seed %d: latest todo %q, want %q", seed, todo, want.todo)
			}
			// No page holds a result or approval whose call is on an earlier page.
			owner := pageOfCalls(t, pages)
			for i, page := range pages {
				for _, e := range page {
					if id := resultCallID(e); id != "" {
						if p, ok := owner[id]; ok && p != i {
							t.Fatalf("seed %d, limits %+v: %s on page %d, its call on page %d", seed, lim, e.ID, i, p)
						}
					}
				}
			}
			// The whole branch in one read, as the palette search decodes it.
			whole, err := readTranscript(t.Context(), bytes.NewReader(data), int64(len(data)), "", noLimits, false)
			if err != nil || whole.Earlier != nil || !reflect.DeepEqual(whole.Entries, want.entries) {
				t.Fatalf("seed %d: unlimited read %s (%v)", seed, ids(whole.Entries), err)
			}
		}
	}
}

func TestReadAtLeafBeyondPage(t *testing.T) {
	data := randomSession(t, 7)
	// A leaf from the first quarter of the file, far behind a one-entry page.
	var early string
	for _, line := range bytes.Split(data, []byte("\n"))[1:] {
		var re rawEntry
		if json.Unmarshal(line, &re) == nil && re.Type == "message" {
			early = re.ID
			if bytes.Index(data, line) > len(data)/4 {
				break
			}
		}
	}
	want := oracle(t, data, early)
	tr, pages := readAllPages(t, data, early, limits{entries: 1, bytes: 1})
	if tr.LeafID != early || !reflect.DeepEqual(concat(pages), want.entries) {
		t.Fatalf("leaf %q: %s, want %s", tr.LeafID, ids(concat(pages)), ids(want.entries))
	}
	if _, err := readTranscript(t.Context(), bytes.NewReader(data), int64(len(data)), "missing", pageLimits, true); !errors.Is(err, ErrLeafNotFound) {
		t.Fatalf("missing leaf: err = %v, want ErrLeafNotFound", err)
	}
}

// frontend/src/store/chat.ts matches these messages, because mygo transports
// only err.Error() to the page. Change both together.
func TestHistoryErrorMessagesAreStable(t *testing.T) {
	if got := ErrHistoryChanged.Error(); got != "session history changed" {
		t.Fatalf("ErrHistoryChanged = %q", got)
	}
	if got := ErrLeafNotFound.Error(); got != "session leaf is not in the session file" {
		t.Fatalf("ErrLeafNotFound = %q", got)
	}
}

func header(id string) map[string]any {
	return map[string]any{"type": "session", "version": 3, "id": id, "timestamp": "2026-01-01T00:00:00Z", "cwd": "/work"}
}

// chainLines returns n alternating user and assistant messages from parent.
func chainLines(prefix, parent string, n, size int) []map[string]any {
	out := make([]map[string]any, 0, n)
	for i := range n {
		role := "user"
		if i%2 == 1 {
			role = "assistant"
		}
		id := fmt.Sprintf("%s%d", prefix, i)
		out = append(out, msg(id, parent, role, strings.Repeat("m", size)))
		parent = id
	}
	return out
}

func todoEntry(id, parent string) map[string]any {
	return map[string]any{"type": "custom", "id": id, "parentId": parent, "customType": "rpiv-todo-state",
		"data": map[string]any{"tasks": []any{map[string]any{"subject": "ship it"}}}}
}

func snapshotCompaction(id, parent string) map[string]any {
	return map[string]any{"type": "compaction", "id": id, "parentId": parent, "summary": "older", "tokensBefore": 10,
		"systemMessage": map[string]any{"role": "system", "content": "prompt", "sections": map[string]any{"tools": "12345678"}}}
}

// historyWithTail writes earlier small entries, a compaction with a prompt
// snapshot, and the same last 300 entries with a todo entry among them.
func historyWithTail(t *testing.T, earlier int, todo bool) []byte {
	t.Helper()
	lines := []map[string]any{header("tail")}
	lines = append(lines, chainLines("e", "", earlier, 40)...)
	lines = append(lines, snapshotCompaction("c", fmt.Sprintf("e%d", earlier-1)))
	tail := chainLines("t", "c", 300, 40)
	if todo {
		tail[150] = todoEntry("t150", "t149")
	}
	return jsonl(t, append(lines, tail...)...)
}

// #18: the first page reads the same bytes for any history length.
func TestFirstPageReadsSameBytesForAnyHistoryLength(t *testing.T) {
	var first int64
	for _, earlier := range []int{5_000, 50_000, 200_000} {
		data := historyWithTail(t, earlier, true)
		counter := newCounter(data)
		tr, err := readTranscript(t.Context(), counter, int64(len(data)), "", pageLimits, true)
		if err != nil {
			t.Fatal(err)
		}
		if len(tr.Entries) != pageEntries || tr.Entries[len(tr.Entries)-1].ID != "t299" || tr.Earlier == nil {
			t.Fatalf("%d earlier: %d entries ending %q, earlier %v", earlier, len(tr.Entries), tr.Entries[len(tr.Entries)-1].ID, tr.Earlier)
		}
		if tr.Context == nil || tr.Context.Tools != 2 || tr.TodoSnapshot != nil {
			t.Fatalf("%d earlier: context %+v, snapshot %v", earlier, tr.Context, tr.TodoSnapshot)
		}
		if counter.n > pageBytes+2*historyBlockBytes+4<<10 {
			t.Fatalf("%d earlier: read %d bytes", earlier, counter.n)
		}
		if first == 0 {
			first = counter.n
		} else if counter.n != first {
			t.Fatalf("%d earlier: read %d bytes, the smallest history read %d", earlier, counter.n, first)
		}
	}
}

// Without a todo entry the walk goes to the root to rule one out: the cost
// ADR-031 accepts. With one before the page, it stops there.
func TestTodoSnapshotWalk(t *testing.T) {
	data := historyWithTail(t, 50_000, false)
	counter := newCounter(data)
	tr, err := readTranscript(t.Context(), counter, int64(len(data)), "", pageLimits, true)
	if err != nil {
		t.Fatal(err)
	}
	if tr.TodoSnapshot != nil || counter.lowest != 0 {
		t.Fatalf("no todo: snapshot %v, lowest offset read %d", tr.TodoSnapshot, counter.lowest)
	}

	lines := []map[string]any{header("walk")}
	lines = append(lines, chainLines("e", "", 20_000, 40)...)
	lines = append(lines, snapshotCompaction("c", "e19999"))
	lines = append(lines, todoEntry("todo", "c"))
	lines = append(lines, chainLines("f", "todo", 5_000, 40)...)
	data = jsonl(t, lines...)
	at := int64(bytes.Index(data, []byte(`"id":"todo"`)))
	counter = newCounter(data)
	tr, err = readTranscript(t.Context(), counter, int64(len(data)), "", pageLimits, true)
	if err != nil {
		t.Fatal(err)
	}
	if tr.TodoSnapshot == nil || tr.TodoSnapshot.ID != "todo" || !carriesTodos(*tr.TodoSnapshot) {
		t.Fatalf("snapshot = %+v", tr.TodoSnapshot)
	}
	if counter.lowest < at-2*historyBlockBytes {
		t.Fatalf("read down to %d, the todo entry is at %d", counter.lowest, at)
	}
}

// Todo sets the panel reads: data, message details, and details.data, with
// tasks taking precedence over todos unless it is null.
func TestCarriesTodosMatchesTheFrontend(t *testing.T) {
	cases := []struct {
		entry string
		want  bool
	}{
		{`{"type":"custom","data":{"tasks":[]}}`, true},
		{`{"type":"custom","data":{"todos":[{"text":"a"}]}}`, true},
		{`{"type":"custom","data":{"tasks":null,"todos":[]}}`, true},
		{`{"type":"custom","data":{"tasks":"x","todos":[]}}`, false},
		{`{"type":"custom","data":{"data":{"tasks":[]}}}`, false},
		{`{"type":"message","message":{"role":"toolResult","details":{"todos":[]}}}`, true},
		{`{"type":"message","message":{"role":"toolResult","details":{"data":{"tasks":[]}}}}`, true},
		{`{"type":"message","message":{"role":"toolResult","details":{"tasks":{}}}}`, false},
		{`{"type":"message","message":{"role":"user","content":"tasks todos"}}`, false},
	}
	for _, c := range cases {
		var e Entry
		if err := json.Unmarshal([]byte(c.entry), &e); err != nil {
			t.Fatal(err)
		}
		if got := carriesTodos(e); got != c.want {
			t.Fatalf("%s: %v, want %v", c.entry, got, c.want)
		}
	}
}

// A todo key written with a \u escape still reaches the decode.
func TestTodoSnapshotFindsEscapedKey(t *testing.T) {
	lines := jsonl(t, header("esc"))
	lines = append(lines, []byte(`{"type":"custom","id":"todo","parentId":"","customType":"x","data":{"t\u0061sks":[]}}`+"\n")...)
	lines = append(lines, jsonl(t, chainLines("f", "todo", 3, 10)...)...)
	tr, err := readTranscript(t.Context(), bytes.NewReader(lines), int64(len(lines)), "", limits{entries: 1, bytes: 1 << 20}, true)
	if err != nil {
		t.Fatal(err)
	}
	if tr.TodoSnapshot == nil || tr.TodoSnapshot.ID != "todo" {
		t.Fatalf("snapshot = %+v", tr.TodoSnapshot)
	}
}

func TestContextStopsAtCompactionSnapshot(t *testing.T) {
	lines := []map[string]any{header("ctx"),
		{"type": "message", "id": "s0", "parentId": "", "message": map[string]any{"role": "system", "content": strings.Repeat("x", 4000)}},
	}
	lines = append(lines, chainLines("a", "s0", 20_000, 40)...)
	lines = append(lines, snapshotCompaction("cA", "a19999"))
	lines = append(lines, chainLines("b", "cA", 3_000, 40)...)
	lines = append(lines, map[string]any{"type": "compaction", "id": "cB", "parentId": "b2999", "summary": "no snapshot"})
	lines = append(lines, map[string]any{"type": "message", "id": "s1", "parentId": "cB",
		"message": map[string]any{"role": "system", "content": "", "sections": map[string]any{"skills": "1234"}}})
	lines = append(lines, todoEntry("todo", "s1"))
	lines = append(lines, chainLines("c", "todo", 1_500, 40)...)
	data := jsonl(t, lines...)
	at := int64(bytes.Index(data, []byte(`"id":"cA"`)))
	counter := newCounter(data)
	tr, err := readTranscript(t.Context(), counter, int64(len(data)), "", pageLimits, true)
	if err != nil {
		t.Fatal(err)
	}
	want := oracle(t, data, "")
	if !reflect.DeepEqual(tr.Context, want.context) || tr.Context.System != 2 || tr.Context.Skills != 1 {
		t.Fatalf("context %+v, want %+v", tr.Context, want.context)
	}
	if counter.lowest < at-2*historyBlockBytes {
		t.Fatalf("read down to %d, the snapshot is at %d", counter.lowest, at)
	}
}

func TestOversizedLeafLineIsReturned(t *testing.T) {
	data := jsonl(t, header("big"),
		msg("a", "", "user", "hello"),
		msg("b", "a", "assistant", strings.Repeat("x", 3*pageBytes)),
	)
	tr, pages := readAllPages(t, data, "", pageLimits)
	if ids(tr.Entries) != "b" || tr.Earlier == nil || ids(concat(pages)) != "a,b" {
		t.Fatalf("first page %s, earlier %v, all %s", ids(tr.Entries), tr.Earlier, ids(concat(pages)))
	}
}

// An append in progress or a damaged final line is skipped, as the forward
// read skipped lines it could not decode.
func TestFinalLineMustBeTerminatedAndDecodable(t *testing.T) {
	base := jsonl(t, header("s"), msg("a", "", "user", "hello"), msg("b", "a", "assistant", "hi"))
	complete, _ := json.Marshal(msg("c", "b", "user", "unterminated"))
	for name, data := range map[string][]byte{
		"unterminated": append(append([]byte(nil), base...), complete...),
		"partial":      append(append([]byte(nil), base...), complete[:20]...),
		"undecodable":  append(append([]byte(nil), base...), "{not json\n"...),
	} {
		tr, err := readTranscript(t.Context(), bytes.NewReader(data), int64(len(data)), "", pageLimits, true)
		if err != nil || tr.LeafID != "b" || ids(tr.Entries) != "a,b" {
			t.Fatalf("%s: leaf %q, entries %s, err %v", name, tr.LeafID, ids(tr.Entries), err)
		}
	}
}

// pi appends only, so a cursor stays valid while the session keeps writing.
func TestReadEarlierAfterAppend(t *testing.T) {
	data := jsonl(t, append([]map[string]any{header("s")}, chainLines("m", "", 30, 20)...)...)
	lim := limits{entries: 10, bytes: 1 << 20}
	tr, err := readTranscript(t.Context(), bytes.NewReader(data), int64(len(data)), "", lim, true)
	if err != nil || tr.Earlier == nil {
		t.Fatalf("first page: %v, earlier %v", err, tr.Earlier)
	}
	before, err := readEarlier(t.Context(), bytes.NewReader(data), int64(len(data)), *tr.Earlier, lim)
	if err != nil {
		t.Fatal(err)
	}
	grown := append(append([]byte(nil), data...), jsonl(t, chainLines("n", "m29", 25, 20)...)...)
	after, err := readEarlier(t.Context(), bytes.NewReader(grown), int64(len(grown)), *tr.Earlier, lim)
	if err != nil || !reflect.DeepEqual(after, before) || ids(after.Entries) != "m10,m11,m12,m13,m14,m15,m16,m17,m18,m19" {
		t.Fatalf("after append: %s (%v), before %s", ids(after.Entries), err, ids(before.Entries))
	}
}

func TestReadEarlierAfterRewrite(t *testing.T) {
	entries := chainLines("m", "", 30, 20)
	data := jsonl(t, append([]map[string]any{header("s")}, entries...)...)
	lim := limits{entries: 10, bytes: 1 << 20}
	tr, err := readTranscript(t.Context(), bytes.NewReader(data), int64(len(data)), "", lim, true)
	if err != nil || tr.Earlier == nil {
		t.Fatalf("first page: %v, earlier %v", err, tr.Earlier)
	}
	c := *tr.Earlier
	shifted := header("s")
	shifted["migrated"] = true
	moved := append([]map[string]any(nil), entries...)
	moved[0] = msg("m0", "", "user", strings.Repeat("m", 21))
	cases := map[string]struct {
		data []byte
		c    Cursor
	}{
		"different offsets": {jsonl(t, append([]map[string]any{shifted}, moved...)...), c},
		"shorter file":      {data[:c.Offset/2], c},
		"another header":    {jsonl(t, append([]map[string]any{header("t")}, entries...)...), c},
		"not a line start":  {data, Cursor{Before: c.Before, Offset: c.Offset + 1, Header: c.Header}},
		"another entry":     {data, Cursor{Before: "m3", Offset: c.Offset, Header: c.Header}},
		"negative offset":   {data, Cursor{Before: c.Before, Offset: -1, Header: c.Header}},
	}
	// A line that starts with a space decodes from its second byte too.
	spaced := bytes.Replace(data, []byte(`{"id":"m20"`), []byte(` {"id":"m20"`), 1)
	tr, err = readTranscript(t.Context(), bytes.NewReader(spaced), int64(len(spaced)), "", lim, true)
	if err != nil || tr.Earlier == nil || tr.Earlier.Before != "m20" {
		t.Fatalf("spaced first page: %v, earlier %+v", err, tr.Earlier)
	}
	inside := *tr.Earlier
	inside.Offset++
	cases["inside a line"] = struct {
		data []byte
		c    Cursor
	}{spaced, inside}
	for name, tc := range cases {
		if _, err := readEarlier(t.Context(), bytes.NewReader(tc.data), int64(len(tc.data)), tc.c, lim); !errors.Is(err, ErrHistoryChanged) {
			t.Fatalf("%s: err = %v, want ErrHistoryChanged", name, err)
		}
	}
}

// A page never starts with a result or approval whose call is on an earlier
// page; results without a call stop the extension at a user message, or at
// twice the limits.
func TestPageStartsAtTheCallOfItsResults(t *testing.T) {
	call := func(id, parent string, calls ...string) map[string]any {
		var blocks []any
		for _, c := range calls {
			blocks = append(blocks, map[string]any{"type": "toolCall", "id": c, "name": "read", "arguments": map[string]any{}})
		}
		return map[string]any{"type": "message", "id": id, "parentId": parent, "message": map[string]any{"role": "assistant", "content": blocks}}
	}
	result := func(id, parent, callID string) map[string]any {
		return map[string]any{"type": "message", "id": id, "parentId": parent,
			"message": map[string]any{"role": "toolResult", "toolCallId": callID, "content": []any{map[string]any{"type": "text", "text": "out"}}}}
	}
	approval := func(id, parent, callID string) map[string]any {
		return map[string]any{"type": "custom", "id": id, "parentId": parent, "customType": approvalEntry, "data": map[string]any{"toolCallId": callID}}
	}
	data := jsonl(t, header("s"),
		msg("u", "", "user", "go"),
		call("a", "u", "c1", "c2"),
		approval("p1", "a", "c1"),
		result("r1", "p1", "c1"),
		result("r2", "r1", "c2"),
		msg("f", "r2", "assistant", "done"),
	)
	tr, pages := readAllPages(t, data, "", limits{entries: 3, bytes: 1 << 20})
	if ids(tr.Entries) != "a,p1,r1,r2,f" || len(pages) != 2 {
		t.Fatalf("first page %s, pages %d", ids(tr.Entries), len(pages))
	}

	data = jsonl(t, header("s"),
		msg("u", "", "user", "go"),
		msg("v", "u", "user", "again"),
		result("o1", "v", "x1"),
		result("o2", "o1", "x2"),
		result("o3", "o2", "x3"),
		msg("f", "o3", "assistant", "done"),
	)
	tr, _ = readAllPages(t, data, "", limits{entries: 3, bytes: 1 << 20})
	if ids(tr.Entries) != "v,o1,o2,o3,f" {
		t.Fatalf("results without a call: first page %s, want it to start at the user message", ids(tr.Entries))
	}

	lines := []map[string]any{header("s"), msg("u", "", "user", "go")}
	parent := "u"
	for i := range 20 {
		id := fmt.Sprintf("o%d", i)
		lines = append(lines, result(id, parent, "x"+id))
		parent = id
	}
	data = jsonl(t, lines...)
	tr, _ = readAllPages(t, data, "", limits{entries: 3, bytes: 1 << 20})
	if len(tr.Entries) != 6 {
		t.Fatalf("results without a call or a user message: first page %s, want twice the limit", ids(tr.Entries))
	}
}

func TestReadStopsAfterCancel(t *testing.T) {
	data := historyWithTail(t, 50_000, false)
	ctx, cancel := context.WithCancel(t.Context())
	counter := newCounter(data)
	counter.onRead = func() {
		if counter.reads == 3 {
			cancel()
		}
	}
	_, err := readTranscript(ctx, counter, int64(len(data)), "", pageLimits, true)
	if !errors.Is(err, context.Canceled) || counter.reads != 3 {
		t.Fatalf("err = %v after %d reads, want context.Canceled after 3", err, counter.reads)
	}
	tr, err := readTranscript(t.Context(), bytes.NewReader(data), int64(len(data)), "", pageLimits, false)
	if err != nil || tr.Earlier == nil {
		t.Fatalf("first page: %v", err)
	}
	ctx, cancel = context.WithCancel(t.Context())
	counter = newCounter(data)
	counter.onRead = func() {
		// The header, the byte before the cursor, and the cursor's line.
		if counter.reads == 3 {
			cancel()
		}
	}
	_, err = readEarlier(ctx, counter, int64(len(data)), *tr.Earlier, pageLimits)
	if !errors.Is(err, context.Canceled) || counter.reads != 3 {
		t.Fatalf("earlier: err = %v after %d reads", err, counter.reads)
	}
}

// The exported calls read a real file: the name and first message come from
// the summary scan, and ReadEarlier continues where Read stopped.
func TestReadAndReadEarlierOnFile(t *testing.T) {
	cwd := t.TempDir()
	lines := []map[string]any{{"type": "session", "version": 3, "id": "file", "timestamp": "2026-01-01T00:00:00Z", "cwd": cwd},
		{"type": "session_info", "id": "n", "parentId": "", "name": " Long one "}}
	lines = append(lines, chainLines("m", "n", pageEntries+5, 10)...)
	path := writeSession(t, t.TempDir(), "s.jsonl", lines, cwd)
	tr, err := Read(t.Context(), path)
	if err != nil {
		t.Fatal(err)
	}
	if tr.Name != "Long one" || tr.FirstMessage != strings.Repeat("m", 10) || len(tr.Entries) != pageEntries || tr.Earlier == nil {
		t.Fatalf("name %q, first %q, %d entries, earlier %v", tr.Name, tr.FirstMessage, len(tr.Entries), tr.Earlier)
	}
	page, err := ReadEarlier(t.Context(), path, *tr.Earlier)
	if err != nil || ids(page.Entries) != "m0,m1,m2,m3,m4" || page.Earlier != nil {
		t.Fatalf("earlier page %s, cursor %v, err %v", ids(page.Entries), page.Earlier, err)
	}
	if err := os.WriteFile(path, jsonl(t, lines[:3]...), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := ReadEarlier(t.Context(), path, *tr.Earlier); !errors.Is(err, ErrHistoryChanged) {
		t.Fatalf("rewritten file: err = %v", err)
	}
	if _, err := ReadEarlier(t.Context(), filepath.Join(t.TempDir(), "gone.jsonl"), *tr.Earlier); err == nil {
		t.Fatal("missing file read")
	}
}

// metadataReadFile observes only the separate summary scan, not the history page read.
type metadataReadFile struct {
	summaryFile
	onRead   func()
	onReadAt func()
}

func (f metadataReadFile) Read(p []byte) (int, error) {
	n, err := f.summaryFile.Read(p)
	f.onRead()
	return n, err
}

func (f metadataReadFile) ReadAt(p []byte, off int64) (int, error) {
	n, err := f.summaryFile.ReadAt(p, off)
	f.onReadAt()
	return n, err
}

func TestReadAtCancelsMetadataScan(t *testing.T) {
	for _, phase := range []string{"prefix", "tail"} {
		t.Run(phase, func(t *testing.T) {
			cwd, _, path := bigSession(t)
			appendText(t, path, `{"type":"session_info","id":"d","parentId":"c","name":"new title"}`+"\n")
			ctx, cancel := context.WithCancel(t.Context())
			defer cancel()
			open := openSummaryFile
			t.Cleanup(func() { openSummaryFile = open })
			var prefixReads, tailReads, readsAfterCancel int
			openSummaryFile = func(p string) (summaryFile, error) {
				f, err := open(p)
				if err != nil || p != path {
					return f, err
				}
				return metadataReadFile{summaryFile: f, onRead: func() {
					if ctx.Err() != nil {
						readsAfterCancel++
					}
					prefixReads++
					if phase == "prefix" {
						cancel()
					}
				}, onReadAt: func() {
					if ctx.Err() != nil {
						readsAfterCancel++
					}
					tailReads++
					if phase == "tail" {
						cancel()
					}
				}}, nil
			}
			tr, err := ReadAt(ctx, path, "a")
			if !errors.Is(err, context.Canceled) || !reflect.DeepEqual(tr, Transcript{}) {
				t.Errorf("transcript id = %q, err = %v; want zero transcript and context.Canceled", tr.ID, err)
			}
			if readsAfterCancel != 0 || prefixReads == 0 || (phase == "prefix" && (prefixReads != 1 || tailReads != 0)) || (phase == "tail" && tailReads != 1) {
				t.Errorf("prefix reads = %d, tail reads = %d, after cancel = %d", prefixReads, tailReads, readsAfterCancel)
			}
			summaryCache.Lock()
			_, cached := summaryCache.entries[path+"\x00"+cwd]
			summaryCache.Unlock()
			if cached {
				t.Error("canceled metadata scan published a cache entry")
			}
			openSummaryFile = open
			tr, err = ReadAt(t.Context(), path, "a")
			if err != nil || tr.LeafID != "a" || tr.Name != "new title" || tr.FirstMessage != "first prompt" {
				t.Fatalf("retry id = %q, leaf = %q, name = %q, first = %q, err = %v", tr.ID, tr.LeafID, tr.Name, tr.FirstMessage, err)
			}
		})
	}
}

func TestReadAtMetadataErrorIsBestEffort(t *testing.T) {
	cwd := t.TempDir()
	path := writeSession(t, cwd, "small.jsonl", []map[string]any{
		{"type": "session", "version": 3, "id": "small", "cwd": cwd},
		msg("a", "", "user", "first prompt"),
	}, cwd)
	open := openSummaryFile
	t.Cleanup(func() { openSummaryFile = open })
	openSummaryFile = func(p string) (summaryFile, error) {
		if p == path {
			return nil, io.ErrUnexpectedEOF
		}
		return open(p)
	}
	tr, err := ReadAt(t.Context(), path, "a")
	if err != nil || tr.ID != "small" || tr.LeafID != "a" || len(tr.Entries) != 1 || tr.Name != "" || tr.FirstMessage != "" {
		t.Fatalf("unexpected transcript metadata or error: %+v, %v", tr, err)
	}
}
