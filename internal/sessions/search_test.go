package sessions

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
	"unicode"
	"unicode/utf8"
)

// searchWorkspace points the session root at a temporary directory and
// returns the workspace and its session directory.
func searchWorkspace(t *testing.T) (cwd, dir string) {
	t.Helper()
	base := t.TempDir()
	t.Setenv("PI_CODING_AGENT_SESSION_DIR", base)
	// t.TempDir names hold the test name, which the header's cwd would put
	// in the raw bytes, so a query could match the path instead of the text.
	cwd, err := os.MkdirTemp("", "ws")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.RemoveAll(cwd) })
	dir = filepath.Join(base, EncodeWorkspace(cwd))
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	return cwd, dir
}

// writeRawSession writes a session whose title is "start" and whose
// assistant reply is rawContent, a JSON string body written as given, so a
// test controls every escape.
func writeRawSession(t *testing.T, dir, name, cwd, rawContent string) string {
	t.Helper()
	path := filepath.Join(dir, name)
	cwdJSON := strings.ReplaceAll(cwd, `\`, `\\`)
	data := fmt.Sprintf(`{"type":"session","version":3,"id":%q,"timestamp":"2026-01-01T00:00:00Z","cwd":"%s"}
{"type":"message","id":"a","parentId":null,"timestamp":"2026-01-01T00:00:00Z","message":{"role":"user","content":"start","timestamp":1}}
{"type":"message","id":"b","parentId":"a","timestamp":"2026-01-01T00:00:00Z","message":{"role":"assistant","content":[{"type":"text","text":"%s"}],"timestamp":2}}
`, name, cwdJSON, rawContent)
	if err := os.WriteFile(path, []byte(data), 0o600); err != nil {
		t.Fatal(err)
	}
	return path
}

// decodedHit is the oracle: the decode path without the byte filter.
func decodedHit(t *testing.T, path, query string) (string, bool) {
	t.Helper()
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	tr, err := readTranscript(t.Context(), bytes.NewReader(data), int64(len(data)), "", noLimits, false)
	if err != nil {
		t.Fatal(err)
	}
	for _, entry := range tr.Entries {
		if entry.Role != "user" && entry.Role != "assistant" {
			continue
		}
		if snippet, ok := searchText(textFromMessage(entry.Message), strings.TrimSpace(query)); ok {
			return snippet, true
		}
	}
	return "", false
}

func TestSearchPrefilterNeverRejectsAMatch(t *testing.T) {
	cases := []struct {
		name, raw, query string
	}{
		{"mixed case", "Fix the Watcher Rename", "wATCHER rEN"},
		{"CJK", "修复会话搜索的问题", "会话搜索"},
		{"emoji", "ship it 🚀 today", "🚀 tod"},
		{"combining mark", "cafe\u0301 au lait", "e\u0301 au"},
		{"upper-case non-ASCII", "ÄRGER im Büro", "ärger"},
		{"Kelvin sign", "300 \u212aelvin", "kelvin"},
		{"capital I with dot", "\u0130stanbul trip", "istanbul"},
		{"quote", `she said \"hi there\" twice`, `"hi there"`},
		{"backslash", `open C:\\Users\\me now`, `:\users`},
		{"control character", `col one\tcol two`, "one\tcol"},
		{"spans a newline", `line one\nline two`, "one\nline"},
		{"escaped ASCII", `the \u0057atcher fired`, "watcher"},
		{"escaped slash", `see a\/b paths`, "a/b"},
		{"escaped non-ASCII", `\u00c4rger im B\u00fcro`, "ärger im bü"},
		{"escaped CJK", `\u4fee\u590d\u4f1a\u8bdd`, "会话"},
		{"escaped surrogate pair", `ship \ud83d\ude80 now`, "🚀 now"},
		{"escaped upper-case hex", `the \u0057ATCHER \u00C4rger`, "äRGER"},
		{"lone surrogate", `bad \ud800 rune`, "bad \ufffd"},
		{"invalid UTF-8", "bad \xff rune", "bad \ufffd"},
		{"escaped backslash before an escape", `path \\\u0057atcher`, "watcher"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			cwd, dir := searchWorkspace(t)
			path := writeRawSession(t, dir, "s.jsonl", cwd, tc.raw)
			want, ok := decodedHit(t, path, tc.query)
			if !ok {
				t.Fatalf("the decode path does not match %q in %q", tc.query, tc.raw)
			}
			hits, err := Search(t.Context(), cwd, tc.query, 10)
			if err != nil {
				t.Fatal(err)
			}
			if len(hits) != 1 || hits[0].Snippet != want || hits[0].Role != "assistant" {
				t.Fatalf("Search(%q) = %+v, want the snippet %q", tc.query, hits, want)
			}
		})
	}
}

// Every rune outside ASCII that lower-cases into ASCII must be one the
// ASCII path checks for.
func TestSearchPrefilterKnowsEveryRuneThatLowerCasesToASCII(t *testing.T) {
	for r := rune(utf8.RuneSelf); r <= unicode.MaxRune; r++ {
		if lower := unicode.ToLower(r); lower < utf8.RuneSelf && r != '\u212a' && r != '\u0130' {
			t.Errorf("%U lower-cases to %q but the ASCII path does not check for it", r, lower)
		}
	}
}

func TestSearchSnippetKeepsItsCase(t *testing.T) {
	cwd, dir := searchWorkspace(t)
	writeRawSession(t, dir, "s.jsonl", cwd, "The WATCHER Rename Branch")
	hits, err := Search(t.Context(), cwd, "watcher", 10)
	if err != nil {
		t.Fatal(err)
	}
	if len(hits) != 1 || hits[0].Snippet != "The WATCHER Rename Branch" {
		t.Fatalf("hits = %+v, want the snippet in its original case", hits)
	}
}

func TestSearchMatchesOversizedSessionsByTitleOnly(t *testing.T) {
	cwd, dir := searchWorkspace(t)
	for name, size := range map[string]int64{"at-limit.jsonl": maxSearchBytes, "over-limit.jsonl": maxSearchBytes + 1} {
		const body = "we can restart now"
		path := writeRawSession(t, dir, name, cwd, body)
		info, err := os.Stat(path)
		if err != nil {
			t.Fatal(err)
		}
		writeRawSession(t, dir, name, cwd, body+strings.Repeat(" ", int(size-info.Size())))
	}

	open := openSearchFile
	var opened []string
	openSearchFile = func(path string) (io.ReadCloser, error) {
		opened = append(opened, filepath.Base(path))
		return open(path)
	}
	t.Cleanup(func() { openSearchFile = open })

	hits, err := Search(t.Context(), cwd, "start", 10)
	if err != nil {
		t.Fatal(err)
	}
	if len(hits) != 2 || len(opened) != 0 {
		t.Fatalf("got %d title hits and opened %v; want 2 title hits without body reads", len(hits), opened)
	}
	for _, hit := range hits {
		if want := hit.ID == "over-limit.jsonl"; hit.TitleOnly != want {
			t.Errorf("%s titleOnly = %t, want %t", hit.ID, hit.TitleOnly, want)
		}
	}
	hits, err = Search(t.Context(), cwd, "restart", 10)
	if err != nil {
		t.Fatal(err)
	}
	if len(hits) != 1 || hits[0].ID != "at-limit.jsonl" || hits[0].TitleOnly || hits[0].Role != "assistant" {
		t.Fatalf("hits = %+v, want unmarked assistant text hit", hits)
	}
	if len(opened) != 1 || opened[0] != "at-limit.jsonl" {
		t.Fatalf("body search opened %v, want only at-limit.jsonl", opened)
	}
}

func TestSearchReturnsTitleAndBodyHitsInSessionOrder(t *testing.T) {
	cwd, dir := searchWorkspace(t)
	older := writeRawSession(t, dir, "older.jsonl", cwd, "the assistant can start")
	newer := writeRawSession(t, dir, "newer.jsonl", cwd, "ordinary reply")
	appendText(t, newer, `{"type":"session_info","id":"c","parentId":"b","name":"renamed"}`+"\n")
	old := time.Unix(1_700_000_000, 0)
	for path, mtime := range map[string]time.Time{older: old, newer: old.Add(time.Minute)} {
		if err := os.Chtimes(path, mtime, mtime); err != nil {
			t.Fatal(err)
		}
	}

	open := openSearchFile
	var opened []string
	openSearchFile = func(path string) (io.ReadCloser, error) {
		opened = append(opened, path)
		return open(path)
	}
	t.Cleanup(func() { openSearchFile = open })

	hits, err := Search(t.Context(), cwd, "start", 10)
	if err != nil {
		t.Fatal(err)
	}
	if len(hits) != 2 || hits[0].ID != "newer.jsonl" || hits[0].Role != "user" || hits[1].ID != "older.jsonl" || hits[1].Role != "" {
		t.Fatalf("hits = %+v, want newer body followed by older title", hits)
	}
	if len(opened) != 1 || opened[0] != newer {
		t.Fatalf("body search opened %v, want only the newer session", opened)
	}
}

func TestSearchBoundsReadWhenFileGrowsAfterListing(t *testing.T) {
	cwd, dir := searchWorkspace(t)
	writeRawSession(t, dir, "growing.jsonl", cwd, "the needle")
	open := openSearchFile
	var read int
	openSearchFile = func(path string) (io.ReadCloser, error) {
		if err := os.Truncate(path, maxSearchBytes+searchReadBytes); err != nil {
			t.Fatal(err)
		}
		f, err := open(path)
		if err != nil {
			return nil, err
		}
		return countingFile{ReadCloser: f, onRead: func(n int) { read += n }}, nil
	}
	t.Cleanup(func() { openSearchFile = open })

	hits, err := Search(t.Context(), cwd, "needle", 10)
	if err != nil {
		t.Fatal(err)
	}
	if len(hits) != 0 || read != maxSearchBytes+1 {
		t.Fatalf("got %d hits and %d bytes read; want no hits and %d bytes", len(hits), read, maxSearchBytes+1)
	}
}

func TestSearchRechecksOversizedFileOnNextQuery(t *testing.T) {
	cwd, dir := searchWorkspace(t)
	shrinking := writeRawSession(t, dir, "shrinking.jsonl", cwd, "the needle")
	info, err := os.Stat(shrinking)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.Truncate(shrinking, maxSearchBytes+1); err != nil {
		t.Fatal(err)
	}
	first := writeRawSession(t, dir, "newer.jsonl", cwd, "ordinary reply")
	old := time.Unix(1_700_000_000, 0)
	for path, mtime := range map[string]time.Time{shrinking: old, first: old.Add(time.Minute)} {
		if err := os.Chtimes(path, mtime, mtime); err != nil {
			t.Fatal(err)
		}
	}

	open := openSearchFile
	didShrink := false
	openedShrinking := false
	openSearchFile = func(path string) (io.ReadCloser, error) {
		// The first body open happens after List collected the sizes.
		if path == first && !didShrink {
			if err := os.Truncate(shrinking, info.Size()); err != nil {
				t.Fatal(err)
			}
			didShrink = true
		} else if path == shrinking {
			openedShrinking = true
		}
		return open(path)
	}
	t.Cleanup(func() { openSearchFile = open })

	hits, err := Search(t.Context(), cwd, "needle", 10)
	if err != nil || !didShrink || openedShrinking || len(hits) != 0 {
		t.Fatalf("first query: hits = %+v, err = %v, didShrink = %t, openedShrinking = %t; want no open or hit after shrink", hits, err, didShrink, openedShrinking)
	}
	hits, err = Search(t.Context(), cwd, "needle", 10)
	if err != nil || len(hits) != 1 || hits[0].ID != "shrinking.jsonl" || hits[0].TitleOnly || hits[0].Role != "assistant" {
		t.Fatalf("second query: hits = %+v, err = %v; want unmarked assistant text hit", hits, err)
	}
}

func TestSearchDecodesOnlyCandidateSessions(t *testing.T) {
	cwd, dir := searchWorkspace(t)
	// The raw filter sees the session header, including the workspace path.
	query, lowerCwd := "needle", strings.ToLower(cwd)
	for i := 0; strings.Contains(lowerCwd, query); i++ {
		query = fmt.Sprintf("needle%d", i)
	}
	for i := range 20 {
		text := fmt.Sprintf("ordinary reply number %d", i)
		if i == 7 {
			text = "the " + strings.ToUpper(query) + " is here"
		}
		writeRawSession(t, dir, fmt.Sprintf("s%02d.jsonl", i), cwd, text)
	}
	decodes := 0
	decode := decodeSearchSession
	decodeSearchSession = func(ctx context.Context, data []byte) (Transcript, error) {
		decodes++
		return decode(ctx, data)
	}
	t.Cleanup(func() { decodeSearchSession = decode })

	hits, err := Search(t.Context(), cwd, query, 10)
	if err != nil {
		t.Fatal(err)
	}
	if len(hits) != 1 || hits[0].ID != "s07.jsonl" {
		t.Fatalf("hits = %+v", hits)
	}
	if decodes != 1 {
		t.Fatalf("decoded %d sessions, want only the one that holds the query", decodes)
	}
}

func TestSearchRejectsCancelledShortQuery(t *testing.T) {
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	hits, err := Search(ctx, t.TempDir(), "x", 10)
	if hits != nil || !errors.Is(err, context.Canceled) {
		t.Fatalf("hits = %+v, err = %v; want nil hits and context.Canceled", hits, err)
	}
}

func TestSearchStopsListingAfterCancel(t *testing.T) {
	cwd, dir := searchWorkspace(t)
	const first = "176bf29c-1ddf-4ed2-afc9-2ff46b2d6535"
	const second = "176bf29c-1ddf-4ed2-afc9-2ff46b2d6536"
	marker := func(id string) string {
		return fmt.Sprintf(`{"type":"custom","customType":"brandy-agent:companion","data":{"id":%q}}`, id) + "\n"
	}
	// ReadDir returns a.jsonl before b.jsonl regardless of their modification times.
	writeMarkerFixture(t, dir, cwd, "a", marker(first))
	writeMarkerFixture(t, dir, cwd, "b", marker(second))
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()

	decode := decodeCompanionMarker
	t.Cleanup(func() { decodeCompanionMarker = decode })
	var scanned []string
	decodeCompanionMarker = func(line []byte) (string, bool) {
		id, matched := decode(line)
		scanned = append(scanned, id)
		if id == first {
			cancel()
		}
		return id, matched
	}
	open := openSearchFile
	t.Cleanup(func() { openSearchFile = open })
	openSearchFile = func(path string) (io.ReadCloser, error) {
		t.Errorf("opened session body %q after cancellation", path)
		return open(path)
	}

	hits, err := Search(ctx, cwd, "needle", 10)
	if hits != nil || !errors.Is(err, context.Canceled) {
		t.Errorf("hits = %+v, err = %v; want nil hits and context.Canceled", hits, err)
	}
	if len(scanned) != 1 || scanned[0] != first {
		t.Errorf("scanned markers = %v, want only the marker in a.jsonl (%s)", scanned, first)
	}
}

func TestSearchCancelsTitleTailReads(t *testing.T) {
	t.Run("already canceled", func(t *testing.T) {
		ctx, cancel := context.WithCancel(t.Context())
		cancel()
		counter := newCounter([]byte("\n"))
		scan := prefixScan{size: 1}
		_, _, err := scan.titled(titleTailReaderAt{ctx: ctx, r: counter})
		if counter.reads != 0 || !errors.Is(err, context.Canceled) {
			t.Fatalf("made %d reads, err = %v; want no reads and context.Canceled", counter.reads, err)
		}
	})
	const titleStart = `{"type":"session_info","name":"needle","padding":"`
	line := titleStart + strings.Repeat("x", maxTitleLineBytes-1-len(titleStart)-len(`"}`)) + `"}`
	for _, tc := range []struct {
		name, tail string
		cancelAt   func(reads int, n int64) bool
	}{
		{"reverse block", strings.Repeat("\n", 2*titleScanBlockBytes), func(reads int, _ int64) bool { return reads == 1 }},
		{"candidate newline", "{}\n" + titleStart + `"}` + "\n", func(reads int, _ int64) bool { return reads == 3 }},
		{"full candidate read", line + "\n", func(_ int, n int64) bool { return n == int64(len(line)) }},
	} {
		t.Run(tc.name, func(t *testing.T) {
			ctx, cancel := context.WithCancel(t.Context())
			defer cancel()
			counter := newCounter([]byte(tc.tail))
			var prev int64
			var stoppedAt int
			counter.onRead = func() {
				if tc.cancelAt(counter.reads, counter.n-prev) {
					stoppedAt = counter.reads
					cancel()
				}
				prev = counter.n
			}
			scan := prefixScan{size: int64(len(tc.tail))}
			sum, _, err := scan.titled(titleTailReaderAt{ctx: ctx, r: counter})
			if stoppedAt == 0 || counter.reads != stoppedAt || sum.Title != "" || !errors.Is(err, context.Canceled) {
				t.Fatalf("canceled on read %d, made %d reads, title = %q, err = %v; want no more reads or title and context.Canceled", stoppedAt, counter.reads, sum.Title, err)
			}
		})
	}
}

type countedSummaryFile struct {
	io.ReadCloser
	io.ReaderAt
}

func countSummaryReads(t *testing.T, target string, onRead func(*countingReaderAt)) {
	t.Helper()
	open := openSummaryFile
	t.Cleanup(func() { openSummaryFile = open })
	openSummaryFile = func(path string) (summaryFile, error) {
		f, err := open(path)
		if err != nil || path != target {
			return f, err
		}
		counter := &countingReaderAt{r: f}
		counter.onRead = func() { onRead(counter) }
		return countedSummaryFile{ReadCloser: f, ReaderAt: counter}, nil
	}
}

func TestSearchStopsListingDuringTitleTail(t *testing.T) {
	cwd, _, path := bigSession(t)
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	var reads int
	countSummaryReads(t, path, func(_ *countingReaderAt) {
		reads++
		cancel()
	})

	hits, err := Search(ctx, cwd, "needle", 10)
	if hits != nil || !errors.Is(err, context.Canceled) || reads != 1 {
		t.Fatalf("hits = %+v, err = %v, title-tail reads = %d; want nil hits and context.Canceled after one read", hits, err, reads)
	}
}

// afterErrContext can cancel after the final read's context check took its
// snapshot, but before the cache publication check.
type afterErrContext struct {
	context.Context
	afterErr func()
}

func (c *afterErrContext) Err() error {
	err := c.Context.Err()
	if c.afterErr != nil {
		c.afterErr()
		c.afterErr = nil
	}
	return err
}

func TestSearchCanceledTitleUpgradeKeepsPrefix(t *testing.T) {
	cwd, _, path := bigSession(t)
	const titleLine = `{"type":"session_info","name":"new title"}`
	appendText(t, path, titleLine+"\n")
	info, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	prefix, err := cachedScan(path, cwd, info, false)
	if err != nil || prefix.titled || prefix.scan.tailFrom < 0 {
		t.Fatalf("prefix = %+v, err = %v; want a prefix-only cache entry", prefix, err)
	}

	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	afterRead := &afterErrContext{Context: ctx}
	var prev int64
	countSummaryReads(t, path, func(counter *countingReaderAt) {
		if ctx.Err() == nil && counter.n-prev == int64(len(titleLine)) {
			afterRead.afterErr = cancel
		}
		prev = counter.n
	})
	key := path + "\x00" + cwd
	hits, err := Search(afterRead, cwd, "new title", 10)
	summaryCache.Lock()
	got := summaryCache.entries[key]
	summaryCache.Unlock()
	if !errors.Is(ctx.Err(), context.Canceled) || !errors.Is(err, context.Canceled) || hits != nil || got != prefix {
		t.Fatalf("ctx err = %v, search err = %v, hits = %+v, prefix unchanged = %t; want canceled upgrade with no hits and original prefix", ctx.Err(), err, hits, got == prefix)
	}
	if title := listTitle(t, cwd); title != "new title" {
		t.Fatalf("retried list title = %q, want new title", title)
	}
}

func TestSearchPassesCancellationToBodyDecode(t *testing.T) {
	cwd, dir := searchWorkspace(t)
	writeRawSession(t, dir, "body.jsonl", cwd, "there is the needle")
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()

	decode := decodeSearchSession
	var decodeErr error
	decodeSearchSession = func(ctx context.Context, data []byte) (Transcript, error) {
		cancel()
		tr, err := decode(ctx, data)
		decodeErr = err
		return tr, err
	}
	t.Cleanup(func() { decodeSearchSession = decode })

	hits, err := Search(ctx, cwd, "needle", 10)
	if !errors.Is(decodeErr, context.Canceled) || hits != nil || !errors.Is(err, context.Canceled) {
		t.Fatalf("decode err = %v, hits = %+v, search err = %v; want both cancelled and no hits", decodeErr, hits, err)
	}
}

func searchTitleBeforeBody(t *testing.T, bodyMatches bool) (cwd, body, query string) {
	t.Helper()
	cwd, dir := searchWorkspace(t)
	body = writeRawSession(t, dir, "body.jsonl", cwd, "ordinary reply")
	raw, err := os.ReadFile(body)
	if err != nil {
		t.Fatal(err)
	}
	// The session header includes cwd. Pick a query absent even if the
	// temporary directory whose path it stores contains "needle".
	lower := strings.ToLower(string(raw))
	for i := 0; ; i++ {
		query = fmt.Sprintf("needle%d", i)
		if !strings.Contains(lower, query) {
			break
		}
	}
	if bodyMatches {
		writeRawSession(t, dir, "body.jsonl", cwd, "there is the "+query)
	}
	title := writeRawSession(t, dir, "title.jsonl", cwd, "ordinary reply")
	appendText(t, title, fmt.Sprintf(`{"type":"session_info","id":"c","parentId":"b","name":%q}`+"\n", query+" title"))
	old := time.Unix(1_700_000_000, 0)
	for path, mtime := range map[string]time.Time{body: old, title: old.Add(time.Minute)} {
		if err := os.Chtimes(path, mtime, mtime); err != nil {
			t.Fatal(err)
		}
	}
	return cwd, body, query
}

func TestSearchDiscardsHitsWhenCancelledAfterDecode(t *testing.T) {
	cwd, _, query := searchTitleBeforeBody(t, true)
	before, err := Search(t.Context(), cwd, query, 2)
	if err != nil || len(before) != 2 || before[0].ID != "title.jsonl" || before[1].ID != "body.jsonl" {
		t.Fatalf("control: hits = %+v, err = %v; want title then body", before, err)
	}

	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	decode := decodeSearchSession
	decoded := false
	decodeSearchSession = func(ctx context.Context, data []byte) (Transcript, error) {
		tr, err := decode(ctx, data)
		decoded = err == nil && len(tr.Entries) > 0
		cancel()
		return tr, err
	}
	t.Cleanup(func() { decodeSearchSession = decode })

	hits, err := Search(ctx, cwd, query, 2)
	if !decoded || hits != nil || !errors.Is(err, context.Canceled) {
		t.Fatalf("decoded = %t, hits = %+v, err = %v; want successful decode but no hits and context.Canceled", decoded, hits, err)
	}
}

func TestSearchDiscardsHitsWhenCancelledBeforeFinalMiss(t *testing.T) {
	cwd, body, query := searchTitleBeforeBody(t, false)
	before, err := Search(t.Context(), cwd, query, 2)
	if err != nil || len(before) != 1 || before[0].ID != "title.jsonl" || before[0].Role != "" {
		t.Fatalf("control: hits = %+v, err = %v; want the title hit", before, err)
	}

	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	open := openSearchFile
	openSearchFile = func(path string) (io.ReadCloser, error) {
		f, err := open(path)
		if err != nil || path != body {
			return f, err
		}
		return countingFile{ReadCloser: f, onRead: func(n int) {
			if n == 0 {
				cancel() // EOF has already been read, so the body read can succeed.
			}
		}}, nil
	}
	t.Cleanup(func() { openSearchFile = open })
	decode := decodeSearchSession
	decodeSearchSession = func(ctx context.Context, data []byte) (Transcript, error) {
		t.Error("decoded a session whose body does not contain the query")
		return decode(ctx, data)
	}
	t.Cleanup(func() { decodeSearchSession = decode })

	hits, err := Search(ctx, cwd, query, 2)
	if hits != nil || !errors.Is(err, context.Canceled) {
		t.Fatalf("hits = %+v, err = %v; want nil hits and context.Canceled", hits, err)
	}
}

func TestSearchSkipsOrdinaryDecodeError(t *testing.T) {
	cwd, dir := searchWorkspace(t)
	old := time.Unix(1_700_000_000, 0)
	for i, name := range []string{"older.jsonl", "skip.jsonl", "newer.jsonl"} {
		path := writeRawSession(t, dir, name, cwd, "needle in "+name)
		mtime := old.Add(time.Duration(i) * time.Minute)
		if err := os.Chtimes(path, mtime, mtime); err != nil {
			t.Fatal(err)
		}
	}
	decode := decodeSearchSession
	decodeSearchSession = func(ctx context.Context, data []byte) (Transcript, error) {
		if bytes.Contains(data, []byte("needle in skip.jsonl")) {
			return Transcript{}, errors.New("decode failed")
		}
		return decode(ctx, data)
	}
	t.Cleanup(func() { decodeSearchSession = decode })

	hits, err := Search(t.Context(), cwd, "needle", 10)
	if err != nil || len(hits) != 2 || hits[0].ID != "newer.jsonl" || hits[1].ID != "older.jsonl" {
		t.Fatalf("hits = %+v, err = %v; want newer then older, without failed candidate", hits, err)
	}
}

// countingFile counts the bytes read from a session and runs onRead after
// every read.
type countingFile struct {
	io.ReadCloser
	onRead func(n int)
}

func (c countingFile) Read(p []byte) (int, error) {
	n, err := c.ReadCloser.Read(p)
	c.onRead(n)
	return n, err
}

// A superseded search stops reading: once its context is cancelled, the
// bytes it has read stop growing.
func TestSearchStopsReadingAfterCancel(t *testing.T) {
	cwd, dir := searchWorkspace(t)
	filler := strings.Repeat("no match in this tool output ", 10_000) // about 290 KB
	for i := range 5 {
		writeRawSession(t, dir, fmt.Sprintf("s%d.jsonl", i), cwd, filler)
	}
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	var read, afterCancel int
	open := openSearchFile
	openSearchFile = func(path string) (io.ReadCloser, error) {
		f, err := open(path)
		if err != nil {
			return nil, err
		}
		return countingFile{ReadCloser: f, onRead: func(n int) {
			if ctx.Err() != nil {
				afterCancel += n
			}
			read += n
			cancel()
		}}, nil
	}
	t.Cleanup(func() { openSearchFile = open })

	_, err := Search(ctx, cwd, "needle", 10)
	if !errors.Is(err, context.Canceled) {
		t.Fatalf("err = %v, want context.Canceled", err)
	}
	if afterCancel != 0 {
		t.Fatalf("read %d bytes after the search was cancelled", afterCancel)
	}
	if read == 0 || read > searchReadBytes {
		t.Fatalf("read %d bytes before stopping, want one read of at most %d", read, searchReadBytes)
	}
}

func TestSearchWithCancelledContextOpensNoSession(t *testing.T) {
	cwd, dir := searchWorkspace(t)
	writeRawSession(t, dir, "s.jsonl", cwd, "the needle")
	opened := 0
	open := openSearchFile
	openSearchFile = func(path string) (io.ReadCloser, error) {
		opened++
		return open(path)
	}
	t.Cleanup(func() { openSearchFile = open })
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	if _, err := Search(ctx, cwd, "needle", 10); !errors.Is(err, context.Canceled) {
		t.Fatalf("err = %v, want context.Canceled", err)
	}
	if opened != 0 {
		t.Fatalf("opened %d sessions after cancellation", opened)
	}
}
