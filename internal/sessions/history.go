package sessions

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"math"
	"os"
	"path/filepath"
)

// History is read tail-first in pages (ADR-031). A page holds at most
// pageEntries displayable entries or pageBytes of active-branch lines,
// whichever comes first, and always at least one entry.
const (
	pageEntries = 1000
	pageBytes   = 2 << 20
)

// historyBlockBytes is the read size of the backward walk.
const historyBlockBytes = 64 << 10

// Cursor marks where the loaded history of a session begins. Before is the id
// of the oldest active-branch entry already returned, Offset the byte offset
// of its line, and Header the session header id, so a rewritten or replaced
// file is detected.
type Cursor struct {
	Before string `json:"before"`
	Offset int64  `json:"offset"`
	Header string `json:"header"`
}

// Page is a run of active-branch entries before a cursor, oldest first.
// Earlier is nil when the page starts at the branch root.
type Page struct {
	Entries []Entry `json:"entries"`
	Earlier *Cursor `json:"earlier,omitempty"`
}

// ErrHistoryChanged means a cursor no longer matches the file: pi rewrote it
// (a migration on open) or another file replaced it. The frontend matches
// this message, so keep it stable.
var ErrHistoryChanged = errors.New("session history changed")

// ErrLeafNotFound means the requested leaf is not in the session file. pi may
// not have written it yet. The frontend matches this message, so keep it
// stable.
var ErrLeafNotFound = errors.New("session leaf is not in the session file")

// Read returns the newest page of the active branch for display.
func Read(ctx context.Context, path string) (Transcript, error) {
	return ReadAt(ctx, path, "")
}

// ReadAt returns the newest page of the active branch ending at leafID, or at
// the file's last entry when leafID is empty. It is used after tree
// navigation, which changes the leaf without appending an entry. A leafID
// that is not in the file returns ErrLeafNotFound.
func ReadAt(ctx context.Context, path, leafID string) (Transcript, error) {
	abs, err := filepath.Abs(path)
	if err != nil {
		return Transcript{}, err
	}
	f, err := os.Open(abs)
	if err != nil {
		return Transcript{}, err
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil {
		return Transcript{}, err
	}
	out, err := readTranscript(ctx, f, info.Size(), leafID, pageLimits, true)
	if err != nil {
		return Transcript{}, err
	}
	out.Path = abs
	if out.ID != "" {
		out.Name, out.FirstMessage = transcriptTitle(ctx, abs, out.Cwd, info)
	}
	if err := ctx.Err(); err != nil {
		return Transcript{}, err
	}
	return out, nil
}

// ReadEarlier returns the page of the active branch before c. It returns
// ErrHistoryChanged when c does not match the file.
func ReadEarlier(ctx context.Context, path string, c Cursor) (Page, error) {
	f, err := os.Open(path)
	if err != nil {
		return Page{}, err
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil {
		return Page{}, err
	}
	return readEarlier(ctx, f, info.Size(), c, pageLimits)
}

// transcriptTitle returns the latest explicit name and the first user message
// from the cached summary scan that the session list shares.
func transcriptTitle(ctx context.Context, path, cwd string, info os.FileInfo) (name, first string) {
	entry, err := cachedScanContext(ctx, path, cwd, info, true)
	if err != nil {
		return "", ""
	}
	return entry.name, entry.scan.firstUser
}

type limits struct {
	entries int
	bytes   int64
}

// full reports whether a page of n entries and b bytes has reached the
// limits.
func (l limits) full(n int, b int64) bool {
	return n >= l.entries || b > l.bytes
}

// over reports whether a page has grown to twice the limits. Extending a
// page to the call of its oldest tool result stops there: a result whose
// call is not in the file would otherwise extend it to the root.
func (l limits) over(n int, b int64) bool {
	return n-l.entries >= l.entries || b-l.bytes > l.bytes
}

var (
	pageLimits = limits{entries: pageEntries, bytes: pageBytes}
	// noLimits reads the whole active branch as one page.
	noLimits = limits{entries: math.MaxInt, bytes: math.MaxInt64}
)

// readTranscript reads the newest page of the active branch ending at leafID
// from r, whose first size bytes are the file. With extras it also walks
// back for the context breakdown and the todo snapshot; search leaves them
// out. Name and FirstMessage are left to the caller.
func readTranscript(ctx context.Context, r io.ReaderAt, size int64, leafID string, lim limits, extras bool) (Transcript, error) {
	out := Transcript{Entries: []Entry{}}
	header, err := readHeader(ctx, r, size)
	if err != nil {
		return Transcript{}, err
	}
	out.ID, out.Cwd = header.ID, header.Cwd
	w := walk{lines: newBackLines(ctx, r, size), limits: lim, header: header.ID, extras: extras}
	if err := w.run(leafID, leafID == ""); err != nil {
		return Transcript{}, err
	}
	if leafID != "" && w.leaf == "" {
		return Transcript{}, ErrLeafNotFound
	}
	out.LeafID = w.leaf
	out.Entries = w.entries()
	out.Earlier = w.earlier
	out.Context = w.contextBreakdown()
	out.TodoSnapshot = w.todos
	return out, nil
}

func readEarlier(ctx context.Context, r io.ReaderAt, size int64, c Cursor, lim limits) (Page, error) {
	header, err := readHeader(ctx, r, size)
	if err != nil {
		return Page{}, err
	}
	if header.ID != c.Header || c.Offset < 0 || c.Offset >= size || c.Before == "" {
		return Page{}, ErrHistoryChanged
	}
	if c.Offset > 0 {
		var prev [1]byte
		if err := readFullAt(r, prev[:], c.Offset-1); err != nil {
			return Page{}, err
		}
		if prev[0] != '\n' {
			return Page{}, ErrHistoryChanged
		}
	}
	line, err := lineAt(ctx, r, c.Offset, size)
	if err != nil {
		return Page{}, err
	}
	var re rawEntry
	if line == nil || json.Unmarshal(bytes.TrimSpace(line), &re) != nil || re.ID != c.Before || re.Type == "session" {
		return Page{}, ErrHistoryChanged
	}
	out := Page{Entries: []Entry{}}
	if re.ParentID == "" {
		return out, nil
	}
	w := walk{lines: newBackLines(ctx, r, c.Offset), limits: lim, header: header.ID}
	if err := w.run(re.ParentID, false); err != nil {
		return Page{}, err
	}
	out.Entries = w.entries()
	out.Earlier = w.earlier
	return out, nil
}

// readHeader decodes the first line when it is a session header. A file
// without one has an empty header id.
func readHeader(ctx context.Context, r io.ReaderAt, size int64) (sessionHeader, error) {
	var header sessionHeader
	line, err := lineAt(ctx, r, 0, size)
	if err != nil || line == nil {
		return header, err
	}
	if json.Unmarshal(bytes.TrimSpace(line), &header) != nil || header.Type != "session" {
		return sessionHeader{}, nil
	}
	return header, nil
}

// lineAt returns the line that starts at off without its '\n', or nil when it
// is not terminated before size.
func lineAt(ctx context.Context, r io.ReaderAt, off, size int64) ([]byte, error) {
	var line []byte
	chunk := int64(4 << 10)
	for pos := off; pos < size; {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		n := min(chunk, size-pos)
		start := len(line)
		line = append(line, make([]byte, n)...)
		if err := readFullAt(r, line[start:], pos); err != nil {
			return nil, err
		}
		if i := bytes.IndexByte(line[start:], '\n'); i >= 0 {
			return line[:start+i], nil
		}
		pos += n
		chunk = max(chunk, int64(len(line)))
	}
	return nil, nil
}

// backLines yields a file's lines from the end backwards. A final line
// without '\n' is an append in progress and is skipped.
type backLines struct {
	ctx context.Context
	r   io.ReaderAt
	// buf holds the file bytes [start, start+len(buf)); end marks where the
	// next line returned ends: the start of the line returned last, or the
	// size before the first call.
	buf   []byte
	start int64
	end   int64
	first bool
}

func newBackLines(ctx context.Context, r io.ReaderAt, end int64) *backLines {
	return &backLines{ctx: ctx, r: r, start: end, end: end, first: true}
}

// grow reads at least one more block before start. It returns false at the
// beginning of the file.
func (b *backLines) grow() (bool, error) {
	if b.start == 0 {
		return false, nil
	}
	if err := b.ctx.Err(); err != nil {
		return false, err
	}
	n := min(b.start, max(int64(historyBlockBytes), int64(len(b.buf))))
	next := make([]byte, int(n)+len(b.buf))
	if err := readFullAt(b.r, next[:n], b.start-n); err != nil {
		return false, err
	}
	copy(next[n:], b.buf)
	b.buf = next
	b.start -= n
	return true, nil
}

// lastNewline returns the offset of the last '\n' before pos, or -1.
func (b *backLines) lastNewline(pos int64) (int64, error) {
	for {
		if i := bytes.LastIndexByte(b.buf[:pos-b.start], '\n'); i >= 0 {
			return b.start + int64(i), nil
		}
		ok, err := b.grow()
		if err != nil || !ok {
			return -1, err
		}
	}
}

// prev returns the previous line and its offset, without the '\n'. ok is
// false at the beginning of the file. The line is valid until the next call.
func (b *backLines) prev() (off int64, line []byte, ok bool, err error) {
	if b.end == 0 {
		return 0, nil, false, nil
	}
	// The terminator of the line: end-1 after the first line, and before the
	// first one the last '\n' of the file.
	nl := b.end - 1
	if b.first {
		b.first = false
		if nl, err = b.lastNewline(b.end); err != nil || nl < 0 {
			b.end = 0
			return 0, nil, false, err
		}
	} else if b.start > nl {
		if _, err := b.grow(); err != nil {
			return 0, nil, false, err
		}
	}
	prevNL, err := b.lastNewline(nl)
	if err != nil {
		return 0, nil, false, err
	}
	off = prevNL + 1
	line = b.buf[off-b.start : nl-b.start]
	b.end = off
	b.buf = b.buf[:off-b.start]
	return off, line, true, nil
}

// walk follows the active branch backwards from its leaf and collects one
// page. With extras it then keeps following the branch, decoding only what
// the context breakdown and the todo snapshot need, until both are known.
type walk struct {
	lines  *backLines
	limits limits
	header string
	extras bool

	leaf    string
	page    []Entry // Newest first.
	bytes   int64
	stopped bool
	oldest  Cursor
	earlier *Cursor
	// needed holds the tool call ids of results and approvals in the page
	// whose call is not in it yet. A page does not start with one of them.
	needed map[string]bool

	system     []rawEntry // Context lines, newest first.
	contextEnd bool       // A compaction with a prompt snapshot was seen.
	todos      *Entry
	todosSeen  bool
}

// run walks from the line with id want, or from the last entry in the file
// when last is set.
func (w *walk) run(want string, last bool) error {
	for {
		if w.stopped && (!w.extras || (w.contextEnd && w.todosSeen)) {
			return nil
		}
		off, line, ok, err := w.lines.prev()
		if err != nil {
			return err
		}
		if !ok {
			return nil
		}
		trimmed := bytes.TrimSpace(line)
		if len(trimmed) == 0 {
			continue
		}
		// Only lines that can hold the wanted id are decoded. An escaped
		// spelling of the id is valid JSON too.
		if !last && !bytes.Contains(trimmed, quoted(want)) && !hasLiteralEscape(trimmed) {
			continue
		}
		var re rawEntry
		if json.Unmarshal(trimmed, &re) != nil || re.ID == "" || re.Type == "session" {
			continue
		}
		if !last && re.ID != want {
			continue
		}
		if w.leaf == "" {
			w.leaf = re.ID
		}
		last = false
		re.Raw = trimmed
		w.visit(re, off, int64(len(line))+1)
		if re.ParentID == "" {
			return nil
		}
		want = re.ParentID
	}
}

func quoted(id string) []byte {
	b := make([]byte, 0, len(id)+2)
	b = append(b, '"')
	b = append(b, id...)
	return append(b, '"')
}

var (
	systemToken     = []byte(`"role":"system"`)
	compactionToken = []byte(`"type":"compaction"`)
	tasksToken      = []byte(`"tasks"`)
	todosToken      = []byte(`"todos"`)
)

// visit handles one active-branch line, newest first.
func (w *walk) visit(re rawEntry, off, size int64) {
	escaped := -1 // Unknown until a filter needs it.
	mayHold := func(tokens ...[]byte) bool {
		for _, token := range tokens {
			if bytes.Contains(re.Raw, token) {
				return true
			}
		}
		if escaped < 0 {
			escaped = 0
			if hasLiteralEscape(re.Raw) {
				escaped = 1
			}
		}
		return escaped == 1
	}
	if w.extras && !w.contextEnd && mayHold(systemToken, compactionToken) {
		w.addContext(re)
	}
	if !w.stopped {
		entry, ok := displayEntry(re)
		n, b := len(w.page), w.bytes+size
		full := w.limits.full(n, b)
		if ok && n > 0 && full && (len(w.needed) == 0 || w.limits.over(n, b)) {
			w.stopped = true
			earlier := w.oldest
			w.earlier = &earlier
		} else {
			if ok {
				w.page = append(w.page, entry)
				w.track(entry, full)
				if w.extras && !w.todosSeen && carriesTodos(entry) {
					w.todosSeen = true
				}
			}
			w.bytes += size
			w.oldest = Cursor{Before: re.ID, Offset: off, Header: w.header}
			return
		}
	}
	if w.extras && !w.todosSeen && mayHold(tasksToken, todosToken) {
		if entry, ok := displayEntry(re); ok && carriesTodos(entry) {
			w.todosSeen = true
			w.todos = &entry
		}
	}
}

// track keeps the page from starting with a tool result or approval whose
// call is on an earlier page: the page extends back to the assistant entry
// that made the call, or to a user message once the page is full.
func (w *walk) track(entry Entry, full bool) {
	if id := approvalCallID(entry); id != "" {
		w.need(id)
		return
	}
	if entry.Type != "message" {
		return
	}
	var msg struct {
		Role       string          `json:"role"`
		ToolCallID string          `json:"toolCallId"`
		Content    json.RawMessage `json:"content"`
	}
	if json.Unmarshal(entry.Message, &msg) != nil {
		return
	}
	switch msg.Role {
	case "toolResult":
		if msg.ToolCallID != "" {
			w.need(msg.ToolCallID)
		}
	case "assistant":
		var blocks []struct {
			Type string `json:"type"`
			ID   string `json:"id"`
		}
		if json.Unmarshal(msg.Content, &blocks) == nil {
			for _, b := range blocks {
				if b.Type == "toolCall" {
					delete(w.needed, b.ID)
				}
			}
		}
	case "user":
		// Calls are answered before the next user message, so a result
		// still open here has no call to wait for.
		if full {
			clear(w.needed)
		}
	}
}

func (w *walk) need(id string) {
	if w.needed == nil {
		w.needed = map[string]bool{}
	}
	w.needed[id] = true
}

// approvalEntry is the custom entry the bridge writes for an automatic
// approval; frontend/src/lib/approval.ts reads the same shape.
const approvalEntry = "brandy-agent-approval"

func approvalCallID(entry Entry) string {
	if entry.Type != "custom" || entry.CustomType != approvalEntry {
		return ""
	}
	var data struct {
		ToolCallID string `json:"toolCallId"`
	}
	if json.Unmarshal(entry.Data, &data) != nil {
		return ""
	}
	return data.ToolCallID
}

func (w *walk) addContext(re rawEntry) {
	re.Raw = append(json.RawMessage(nil), re.Raw...)
	w.system = append(w.system, re)
	if re.Type != "compaction" {
		return
	}
	var c struct {
		SystemMessage json.RawMessage `json:"systemMessage"`
	}
	if json.Unmarshal(re.Raw, &c) == nil && len(c.SystemMessage) > 0 && string(c.SystemMessage) != "null" {
		w.contextEnd = true
	}
}

// contextBreakdown folds the system lines from the nearest compaction with a
// prompt snapshot, which replaces everything before it in pi's context.
func (w *walk) contextBreakdown() *ContextBreakdown {
	return contextBreakdown(w.system)
}

// entries returns the page oldest first.
func (w *walk) entries() []Entry {
	out := make([]Entry, len(w.page))
	for i, e := range w.page {
		out[len(w.page)-1-i] = e
	}
	return out
}

// carriesTodos mirrors extractTodos in frontend/src/lib/todos.ts: an entry
// carries a todo set in data.tasks or data.todos, or in its message's
// details, directly or under details.data.
func carriesTodos(e Entry) bool {
	if tasksArray(e.Data) {
		return true
	}
	var msg struct {
		Details json.RawMessage `json:"details"`
	}
	if len(e.Message) == 0 || json.Unmarshal(e.Message, &msg) != nil {
		return false
	}
	if tasksArray(msg.Details) {
		return true
	}
	var details struct {
		Data json.RawMessage `json:"data"`
	}
	return json.Unmarshal(msg.Details, &details) == nil && tasksArray(details.Data)
}

// tasksArray reports whether raw is an object whose tasks, or todos when
// tasks is missing or null, is an array.
func tasksArray(raw []byte) bool {
	var obj map[string]json.RawMessage
	if len(raw) == 0 || json.Unmarshal(raw, &obj) != nil || obj == nil {
		return false
	}
	tasks, ok := obj["tasks"]
	if !ok || string(tasks) == "null" {
		tasks = obj["todos"]
	}
	tasks = bytes.TrimSpace(tasks)
	return len(tasks) > 0 && tasks[0] == '['
}
