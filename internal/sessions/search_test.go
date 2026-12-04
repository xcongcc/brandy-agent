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

func TestSearchMarksOnlyOversizedTitleHits(t *testing.T) {
	cwd, dir := searchWorkspace(t)
	for name, size := range map[string]int64{"at-limit.jsonl": maxSearchBytes, "over-limit.jsonl": maxSearchBytes + 1} {
		path := writeRawSession(t, dir, name, cwd, "reply")
		if err := os.Truncate(path, size); err != nil {
			t.Fatal(err)
		}
	}
	writeRawSession(t, dir, "body.jsonl", cwd, "we can restart now")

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
	if len(hits) != 3 || len(opened) != 0 {
		t.Fatalf("got %d title hits and opened %v; want 3 title hits without body reads", len(hits), opened)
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
	if len(hits) != 1 || hits[0].ID != "body.jsonl" || hits[0].TitleOnly || hits[0].Role != "assistant" {
		t.Fatalf("hits = %+v, want unmarked assistant text hit", hits)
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
	decodeSearchSession = func(data []byte) (Transcript, error) {
		decodes++
		return decode(data)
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
