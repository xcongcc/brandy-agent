// Package sessions reads pi's session JSONL files for display. It never
// writes them. pi remains authoritative for model context; this package only
// provides a fast first paint and a session index.
package sessions

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"
	"unicode"
	"unicode/utf8"

	"brandy-agent/internal/jsonx"
	"brandy-agent/internal/settings"
)

// maxIndexBytes bounds the prefix scanned for the header, the first user
// message, and the companion marker. The title is not bounded by it: pi
// appends renames at the end, so a session_info record after the prefix is
// found by latestSessionInfo. The companion marker is always in the prefix:
// the bridge writes it only when a fresh session starts, and pi flushes it
// before the first message.
const maxIndexBytes = 4 << 20

// titleScanBlockBytes is the read size of the backward title scan.
const titleScanBlockBytes = 64 << 10

// maxTitleLineBytes bounds a line the backward title scan parses. A
// session_info record is small; a longer line that contains the token is a
// message or tool payload that only mentions it.
const maxTitleLineBytes = 1 << 20

var sessionInfoToken = []byte(`"session_info"`)

// sessionInfoFilter is the token's tail. bytes.Index finds it several times
// faster than the whole token in quote-dense JSON, so it rejects blocks first.
var sessionInfoFilter = []byte(`_info"`)

// maxSearchBytes bounds one session's searchable body. A read can add one
// byte to distinguish an exact fit from a file that grew past the limit.
// Search is interactive, so it stops early instead of reading whole files.
const maxSearchBytes = 2 << 20

// Summary is one row in the session list.
type Summary struct {
	Path        string    `json:"path"`
	ID          string    `json:"id"`
	Title       string    `json:"title"`
	Cwd         string    `json:"cwd"`
	CreatedAt   time.Time `json:"createdAt"`
	UpdatedAt   time.Time `json:"updatedAt"`
	CompanionID string    `json:"companionId,omitempty"`
	listedSize  int64
}

// Entry is one displayable entry on the active branch. A context_edit entry
// carries TargetID and Replacement: pi's latest edit of a target on the branch
// decides what the model sees of it, and a null Replacement removes the
// target from model context. The target itself is unchanged, so the page
// still shows it; the frontend marks it.
type Entry struct {
	ID               string        `json:"id"`
	ParentID         string        `json:"parentId,omitempty"`
	Type             string        `json:"type"`
	Timestamp        string        `json:"timestamp,omitempty"`
	Role             string        `json:"role,omitempty"`
	Message          jsonx.RawJSON `json:"message,omitempty"`
	CustomType       string        `json:"customType,omitempty"`
	Data             jsonx.RawJSON `json:"data,omitempty"`
	Summary          string        `json:"summary,omitempty"`
	TokensBefore     int           `json:"tokensBefore,omitempty"`
	Usage            jsonx.RawJSON `json:"usage,omitempty"`
	FirstKeptEntryID string        `json:"firstKeptEntryId,omitempty"`
	FromID           string        `json:"fromId,omitempty"`
	TargetID         string        `json:"targetId,omitempty"`
	Replacement      jsonx.RawJSON `json:"replacement,omitempty"`
}

// Transcript is the newest page of a session's active branch, oldest first;
// Earlier is the cursor for the page before it, nil when the page starts at
// the branch root. Name is the latest explicit session_info name ("" when
// unnamed or cleared); it has no fallback. FirstMessage is the first user
// message with text in file order within the index prefix, whatever the
// active branch, cut like a list title. The display title is Name, else
// FirstMessage, else the frontend's "New chat", the same rule as
// Summary.Title. TodoSnapshot is the latest entry before the page that
// carries a todo set, when the page has none, so the todo list is right
// before earlier pages load.
type Transcript struct {
	Path         string            `json:"path"`
	ID           string            `json:"id"`
	Cwd          string            `json:"cwd"`
	Name         string            `json:"name"`
	FirstMessage string            `json:"firstMessage"`
	LeafID       string            `json:"leafId"`
	Entries      []Entry           `json:"entries"`
	Earlier      *Cursor           `json:"earlier,omitempty"`
	TodoSnapshot *Entry            `json:"todoSnapshot,omitempty"`
	Context      *ContextBreakdown `json:"context,omitempty"`
}

// ContextBreakdown estimates the system-side context in tokens. Pi does not
// expose exact per-category counts, so each value uses pi's character-based
// estimate (one token per four characters).
type ContextBreakdown struct {
	System  int `json:"system"`
	Tools   int `json:"tools"`
	Skills  int `json:"skills"`
	Project int `json:"project"`
	// Sections estimates each named prompt section on its own. A companion
	// can leave sections out of the request; the page subtracts those.
	Sections map[string]int `json:"sections,omitempty"`
}

type rawEntry struct {
	ID        string          `json:"id"`
	ParentID  string          `json:"parentId"`
	Type      string          `json:"type"`
	Timestamp string          `json:"timestamp"`
	Raw       json.RawMessage `json:"-"`
}

type sessionHeader struct {
	Type      string `json:"type"`
	Version   int    `json:"version"`
	ID        string `json:"id"`
	Timestamp string `json:"timestamp"`
	Cwd       string `json:"cwd"`
}

// AgentDir returns pi's agent data directory.
func AgentDir() string {
	if dir := os.Getenv("PI_CODING_AGENT_DIR"); dir != "" {
		return dir
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return ""
	}
	return filepath.Join(home, ".pi", "agent")
}

// SessionDirs returns the directories that can hold this workspace's main
// sessions. Nested subagent runs live below them and are intentionally not
// scanned.
func SessionDirs(cwd string) []string {
	agentDir := AgentDir()
	base := os.Getenv("PI_CODING_AGENT_SESSION_DIR")
	if base == "" {
		base = settingSessionDir(filepath.Join(cwd, ".pi", "settings.json"))
	}
	if base == "" && agentDir != "" {
		base = settingSessionDir(filepath.Join(agentDir, "settings.json"))
	}
	if base == "" {
		if agentDir == "" {
			return nil
		}
		base = filepath.Join(agentDir, "sessions")
	}
	if !filepath.IsAbs(base) {
		base = filepath.Join(cwd, base)
	}
	dirs := []string{filepath.Join(base, EncodeWorkspace(cwd)), base}
	seen := map[string]bool{}
	out := dirs[:0]
	for _, d := range dirs {
		d = filepath.Clean(d)
		if !seen[d] {
			seen[d] = true
			out = append(out, d)
		}
	}
	return out
}

func settingSessionDir(path string) string {
	data, err := os.ReadFile(path)
	if err != nil {
		return ""
	}
	var cfg struct {
		SessionDir string `json:"sessionDir"`
	}
	if json.Unmarshal(data, &cfg) != nil {
		return ""
	}
	return cfg.SessionDir
}

// EncodeWorkspace maps a path to pi's session directory name.
func EncodeWorkspace(cwd string) string {
	trimmed := strings.TrimLeft(cwd, `/\`)
	trimmed = strings.ReplaceAll(trimmed, `\`, "-")
	trimmed = strings.ReplaceAll(trimmed, "/", "-")
	trimmed = strings.ReplaceAll(trimmed, ":", "-")
	return "--" + trimmed + "--"
}

// List returns recent main sessions for cwd, newest first.
func List(cwd string, limit int) ([]Summary, error) {
	return list(context.Background(), cwd, limit)
}

func list(ctx context.Context, cwd string, limit int) ([]Summary, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	abs, err := filepath.Abs(cwd)
	if ctxErr := ctx.Err(); ctxErr != nil {
		return nil, ctxErr
	}
	if err != nil {
		return nil, err
	}
	if limit <= 0 || limit > 500 {
		limit = 100
	}
	type candidate struct {
		sum  Summary
		info os.FileInfo
	}
	seen := map[string]bool{}
	var all []candidate
	for _, dir := range SessionDirs(abs) {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		if base := os.Getenv("PI_CODING_AGENT_SESSION_DIR"); base != "" {
			allowed := insideRoot(base, dir)
			if err := ctx.Err(); err != nil {
				return nil, err
			}
			if !allowed {
				continue
			}
		}
		entries, err := os.ReadDir(dir)
		if ctxErr := ctx.Err(); ctxErr != nil {
			return nil, ctxErr
		}
		if err != nil {
			continue
		}
		for _, ent := range entries {
			if err := ctx.Err(); err != nil {
				return nil, err
			}
			if !ent.Type().IsRegular() || !strings.HasSuffix(ent.Name(), ".jsonl") {
				continue
			}
			path := filepath.Join(dir, ent.Name())
			if seen[path] {
				continue
			}
			seen[path] = true
			info, err := ent.Info()
			if ctxErr := ctx.Err(); ctxErr != nil {
				return nil, ctxErr
			}
			if err != nil {
				continue
			}
			sum, err := scanFileCached(path, abs, info, false)
			if ctxErr := ctx.Err(); ctxErr != nil {
				return nil, ctxErr
			}
			if err != nil || sum.ID == "" {
				continue
			}
			all = append(all, candidate{sum, info})
		}
	}
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	// The order comes from the file time, so only the rows kept need the
	// title, which can read the whole tail of a large file.
	sort.SliceStable(all, func(i, j int) bool { return all[i].sum.UpdatedAt.After(all[j].sum.UpdatedAt) })
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	if len(all) > limit {
		all = all[:limit]
	}
	out := make([]Summary, 0, len(all))
	for _, c := range all {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		entry, err := cachedScanContext(ctx, c.sum.Path, abs, c.info, true)
		if ctxErr := ctx.Err(); ctxErr != nil {
			return nil, ctxErr
		}
		if err != nil {
			continue
		}
		sum := entry.sum
		sum.listedSize = c.info.Size()
		out = append(out, sum)
	}
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	return out, nil
}

// titleRunes bounds a list title.
const titleRunes = 90

// prefixScan is what the index prefix yields. The cache keeps it, so
// firstUser is already cut to titleRunes; name is kept whole for the
// transcript.
type prefixScan struct {
	sum       Summary // Title is not set.
	name      string  // The latest session_info name in the prefix, trimmed.
	firstUser string
	size      int64
	tailFrom  int64 // Start of the unread tail, or -1 when there is none.
}

func scanFile(path, cwd string, info os.FileInfo) (Summary, error) {
	f, err := os.Open(path)
	if err != nil {
		return Summary{}, err
	}
	defer f.Close()
	scan, err := scanPrefix(context.Background(), f, path, cwd, info)
	if err != nil {
		return Summary{}, err
	}
	sum, _, err := scan.titled(f)
	return sum, err
}

func scanPrefix(ctx context.Context, f io.Reader, path, cwd string, info os.FileInfo) (prefixScan, error) {
	sum := Summary{Path: path, UpdatedAt: info.ModTime()}
	if ctx.Done() != nil {
		f = ctxReader{ctx: ctx, r: f}
	}
	prefix := io.LimitedReader{R: f, N: maxIndexBytes}
	reader := bufio.NewReaderSize(&prefix, 64*1024)
	var header sessionHeader
	var firstUser string
	var latestName string
	// consumed ends the last line the prefix finished, so it is a line start.
	var consumed int64
	for {
		if err := ctx.Err(); err != nil {
			return prefixScan{}, err
		}
		line, err := reader.ReadSlice('\n')
		if err == bufio.ErrBufferFull {
			// Own the fragments of records that outlive the reader buffer.
			owned := append([]byte(nil), line...)
			for err == bufio.ErrBufferFull {
				line, err = reader.ReadSlice('\n')
				owned = append(owned, line...)
			}
			line = owned
		}
		if ctxErr := ctx.Err(); ctxErr != nil {
			return prefixScan{}, ctxErr
		}
		if err == io.EOF {
			break // An unterminated record is not part of the completed prefix.
		}
		if err != nil {
			return prefixScan{}, err
		}
		consumed += int64(len(line))
		if len(line) > 0 {
			trimmed := bytes.TrimSpace(line)
			if len(trimmed) > 0 {
				if header.Type == "" {
					if json.Unmarshal(trimmed, &header) == nil {
						if header.Type != "session" {
							return prefixScan{}, errors.New("not a session file")
						}
						if !samePath(header.Cwd, cwd) {
							return prefixScan{}, errors.New("different workspace")
						}
						sum.ID = header.ID
						sum.Cwd = header.Cwd
						if t, err := time.Parse(time.RFC3339, header.Timestamp); err == nil {
							sum.CreatedAt = t
						}
						continue
					}
				}
				if id, ok := companionMarker(trimmed); ok {
					sum.CompanionID = id
				}
				if bytes.Contains(trimmed, []byte(`"session_info"`)) {
					var entry struct {
						Type string `json:"type"`
						Name string `json:"name"`
					}
					if json.Unmarshal(trimmed, &entry) == nil && entry.Type == "session_info" {
						latestName = strings.TrimSpace(entry.Name)
					}
				}
				if firstUser == "" && bytes.Contains(trimmed, []byte(`"role":"user"`)) {
					firstUser = firstUserText(trimmed)
				}
			}
		}
	}
	if sum.ID == "" {
		return prefixScan{}, errors.New("no session header")
	}
	scan := prefixScan{sum: sum, name: latestName, firstUser: oneLine(firstUser, titleRunes), size: info.Size(), tailFrom: -1}
	if prefix.N == 0 && consumed < info.Size() {
		scan.tailFrom = consumed
	}
	return scan, nil
}

// titled returns the summary with its title: the latest session_info name in
// the whole file, else the first user message. Title is empty when there is
// neither; the frontend shows its localized "New chat" for it.
func (s prefixScan) titled(r io.ReaderAt) (Summary, string, error) {
	name := s.name
	if s.tailFrom >= 0 {
		tail, err := latestSessionInfo(r, s.tailFrom, s.size)
		if err != nil {
			return Summary{}, "", err
		}
		if tail.found {
			name = tail.name
		}
	}
	sum := s.sum
	sum.Title = name
	if sum.Title == "" {
		sum.Title = s.firstUser
	}
	sum.Title = oneLine(sum.Title, titleRunes)
	return sum, name, nil
}

type tailTitle struct {
	name   string
	found  bool
	parsed int // lines unmarshalled; the cost test reads it
}

// latestSessionInfo returns the name of the last complete session_info line
// in [from, size), as pi's getSessionName does; an empty name is a clear.
// from must be a line start. It reads 64 KiB blocks backwards and splits
// lines only around a token in a block that contains it. A final line without
// '\n' is an append in progress and is skipped.
func latestSessionInfo(r io.ReaderAt, from, size int64) (tailTitle, error) {
	var res tailTitle
	overlap := int64(len(sessionInfoToken) - 1)
	buf := make([]byte, titleScanBlockBytes+overlap)
	var scratch []byte
	hi := size // Only tokens that start before hi are left to check.
	for hi > from {
		lo := max(from, hi-titleScanBlockBytes)
		end := min(hi+overlap, size)
		block := buf[:end-lo]
		if err := readFullAt(r, block, lo); err != nil {
			return res, err
		}
		next := lo
		if bytes.Contains(block, sessionInfoFilter) && bytes.Contains(block, sessionInfoToken) {
			if scratch == nil {
				scratch = make([]byte, titleScanBlockBytes)
			}
			limit := len(block)
			for {
				i := bytes.LastIndex(block[:limit], sessionInfoToken)
				if i < 0 {
					break
				}
				skip, err := sessionInfoLine(r, lo+int64(i), from, size, scratch, &res)
				if err != nil || res.found {
					return res, err
				}
				if skip <= lo {
					next = skip
					break
				}
				limit = int(skip - lo)
			}
		}
		hi = next
	}
	return res, nil
}

// sessionInfoLine evaluates the line around the token at p. It returns the
// offset below which the scan continues.
func sessionInfoLine(r io.ReaderAt, p, from, size int64, scratch []byte, res *tailTitle) (int64, error) {
	low := max(from, p-maxTitleLineBytes)
	nl, err := lastNewline(r, low, p, scratch)
	if err != nil {
		return 0, err
	}
	start := nl + 1
	if nl < 0 {
		if low > from {
			return low, nil // Longer than maxTitleLineBytes.
		}
		start = from
	}
	end, err := firstNewline(r, p+int64(len(sessionInfoToken)), min(size, start+maxTitleLineBytes), scratch)
	if err != nil {
		return 0, err
	}
	if end < 0 {
		return start, nil // Unterminated, or longer than maxTitleLineBytes.
	}
	line := make([]byte, end-start)
	if err := readFullAt(r, line, start); err != nil {
		return 0, err
	}
	res.parsed++
	var entry struct {
		Type string `json:"type"`
		Name string `json:"name"`
	}
	if json.Unmarshal(bytes.TrimSpace(line), &entry) == nil && entry.Type == "session_info" {
		res.name = strings.TrimSpace(entry.Name)
		res.found = true
	}
	return start, nil
}

// lastNewline returns the offset of the last '\n' in [low, high), or -1.
func lastNewline(r io.ReaderAt, low, high int64, scratch []byte) (int64, error) {
	for high > low {
		lo := max(low, high-int64(len(scratch)))
		chunk := scratch[:high-lo]
		if err := readFullAt(r, chunk, lo); err != nil {
			return 0, err
		}
		if i := bytes.LastIndexByte(chunk, '\n'); i >= 0 {
			return lo + int64(i), nil
		}
		high = lo
	}
	return -1, nil
}

// firstNewline returns the offset of the first '\n' in [low, high), or -1.
func firstNewline(r io.ReaderAt, low, high int64, scratch []byte) (int64, error) {
	for low < high {
		hi := min(high, low+int64(len(scratch)))
		chunk := scratch[:hi-low]
		if err := readFullAt(r, chunk, low); err != nil {
			return 0, err
		}
		if i := bytes.IndexByte(chunk, '\n'); i >= 0 {
			return low + int64(i), nil
		}
		low = hi
	}
	return -1, nil
}

func readFullAt(r io.ReaderAt, p []byte, off int64) error {
	n, err := r.ReadAt(p, off)
	if n == len(p) {
		return nil
	}
	if err == nil || err == io.EOF {
		err = io.ErrUnexpectedEOF
	}
	return err
}

const companionMarkerType = "brandy-agent:companion"

// The bridge uses the latest matching record, even when its data is invalid.
func companionMarker(line []byte) (id string, matched bool) {
	if !bytes.Contains(line, []byte(`"`+companionMarkerType+`"`)) && !mayEscapeMarker(line) {
		return "", false
	}
	return decodeCompanionMarker(line)
}

// Tests replace decodeCompanionMarker to count full decodes in List.
var decodeCompanionMarker = func(line []byte) (id string, matched bool) {
	// Maps keep key lookups case-sensitive, as in the bridge.
	var entry map[string]json.RawMessage
	if json.Unmarshal(line, &entry) != nil {
		return "", false
	}
	var kind, customType string
	if json.Unmarshal(entry["type"], &kind) != nil || kind != "custom" ||
		json.Unmarshal(entry["customType"], &customType) != nil || customType != companionMarkerType {
		return "", false
	}
	var data map[string]json.RawMessage
	if json.Unmarshal(entry["data"], &data) != nil || json.Unmarshal(data["id"], &id) != nil || !settings.ValidCompanionID(id) {
		return "", true
	}
	return id, true
}

// An escaped spelling of the ASCII marker must escape at least one of its characters.
// Real escapes outside the marker value can still reach the JSON decoder.
func mayEscapeMarker(line []byte) bool {
	for {
		i := bytes.Index(line, []byte(`\u`))
		if i < 0 {
			return false
		}
		start := i
		for start > 0 && line[start-1] == '\\' {
			start--
		}
		line = line[i+2:]
		if (i-start)%2 != 0 {
			continue // The backslash before u is itself escaped.
		}
		if r, ok := hexRune(line); ok && strings.ContainsRune(companionMarkerType, r) {
			return true
		}
	}
}

type summaryCacheEntry struct {
	mod    time.Time
	size   int64
	scan   prefixScan
	sum    Summary
	name   string // The latest explicit name, once titled.
	titled bool   // sum.Title and name are final.
}

const summaryCacheLimit = 4096

// summaryCache keeps sidebar rows across refreshes. The workspace is part of
// the key because List filters one shared session directory by header cwd.
var summaryCache = struct {
	sync.Mutex
	entries map[string]summaryCacheEntry
}{entries: map[string]summaryCacheEntry{}}

// scanFileCached returns the summary of path. Without withTitle it may skip
// the tail scan and leave Title empty; List sorts and limits on that before
// it asks for the titles of the rows it keeps.
func scanFileCached(path, cwd string, info os.FileInfo, withTitle bool) (Summary, error) {
	entry, err := cachedScan(path, cwd, info, withTitle)
	return entry.sum, err
}

// cachedScan returns the cache entry of path, scanning what it lacks. The
// transcript reads its name and first user message from it as well.
func cachedScan(path, cwd string, info os.FileInfo, withTitle bool) (summaryCacheEntry, error) {
	return cachedScanContext(context.Background(), path, cwd, info, withTitle)
}

type summaryFile interface {
	io.ReadCloser
	io.ReaderAt
}

// Tests replace openSummaryFile to count title-tail reads.
var openSummaryFile = func(path string) (summaryFile, error) { return os.Open(path) }

func cachedScanContext(ctx context.Context, path, cwd string, info os.FileInfo, withTitle bool) (summaryCacheEntry, error) {
	key := path + "\x00" + cwd
	summaryCache.Lock()
	entry, ok := summaryCache.entries[key]
	summaryCache.Unlock()
	fresh := ok && entry.mod.Equal(info.ModTime()) && entry.size == info.Size()
	if fresh && (entry.titled || !withTitle) {
		return entry, nil
	}
	f, err := openSummaryFile(path)
	if err != nil {
		return summaryCacheEntry{}, err
	}
	defer f.Close()
	if !fresh {
		scan, err := scanPrefix(ctx, f, path, cwd, info)
		if err != nil {
			return summaryCacheEntry{}, err
		}
		entry = summaryCacheEntry{mod: info.ModTime(), size: info.Size(), scan: scan, sum: scan.sum}
	}
	if withTitle || entry.scan.tailFrom < 0 {
		var r io.ReaderAt = f
		if entry.scan.tailFrom >= 0 && ctx.Done() != nil {
			r = titleTailReaderAt{ctx: ctx, r: r}
		}
		sum, name, err := entry.scan.titled(r)
		if err != nil {
			return summaryCacheEntry{}, err
		}
		entry.sum, entry.name, entry.titled = sum, name, true
	}
	summaryCache.Lock()
	if err := ctx.Err(); err != nil {
		summaryCache.Unlock()
		return summaryCacheEntry{}, err
	}
	if len(summaryCache.entries) >= summaryCacheLimit {
		clear(summaryCache.entries)
	}
	summaryCache.entries[key] = entry
	summaryCache.Unlock()
	return entry, nil
}

type titleTailReaderAt struct {
	ctx context.Context
	r   io.ReaderAt
}

func (r titleTailReaderAt) ReadAt(p []byte, off int64) (int, error) {
	if err := r.ctx.Err(); err != nil {
		return 0, err
	}
	n, err := r.r.ReadAt(p, off)
	if ctxErr := r.ctx.Err(); ctxErr != nil {
		// readFullAt ignores errors on full reads, so discard n too.
		return 0, ctxErr
	}
	return n, err
}

// SearchHit is one session whose active branch contains the query.
type SearchHit struct {
	Summary
	Snippet   string `json:"snippet"`
	Role      string `json:"role,omitempty"`
	TitleOnly bool   `json:"titleOnly,omitempty"`
}

// Search scans recent sessions in cwd for a case-insensitive query. Bodies
// come from the active branch. A session larger than the search budget is
// matched by title only: its last entry within the budget may sit on an
// abandoned fork, so the prefix cannot stand in for the active branch.
//
// Search returns ctx.Err() instead of hits when it observes cancellation. It
// checks between list operations and at title-tail, body, and decode read
// boundaries. It does not interrupt an in-flight read or the raw filter. Only sessions
// whose raw bytes can contain the query are decoded (see rawFilter).
func Search(ctx context.Context, cwd, query string, limit int) ([]SearchHit, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	q := strings.TrimSpace(query)
	if len([]rune(q)) < 2 {
		return []SearchHit{}, nil
	}
	if limit <= 0 || limit > 50 {
		limit = 12
	}
	summaries, err := list(ctx, cwd, 150)
	if err != nil {
		return nil, err
	}
	filter := newRawFilter(q)
	var buf []byte
	hits := make([]SearchHit, 0, limit)
	for _, sum := range summaries {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		titleOnly := sum.listedSize > maxSearchBytes
		if snippet, ok := searchText(sum.Title, q); ok {
			hits = append(hits, SearchHit{Summary: sum, Snippet: snippet, TitleOnly: titleOnly})
			if len(hits) >= limit {
				break
			}
			continue
		}
		if titleOnly {
			continue
		}
		if buf == nil {
			buf = make([]byte, maxSearchBytes+1)
		}
		n, err := readSearchFile(ctx, sum.Path, buf)
		if err != nil {
			if ctxErr := ctx.Err(); ctxErr != nil {
				return nil, ctxErr
			}
			continue
		}
		if n > maxSearchBytes || !filter.mayContain(buf[:n]) {
			continue
		}
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		tr, err := decodeSearchSession(ctx, buf[:n])
		if ctxErr := ctx.Err(); ctxErr != nil {
			return nil, ctxErr
		}
		if err != nil {
			continue
		}
		for _, entry := range tr.Entries {
			if entry.Role != "user" && entry.Role != "assistant" {
				continue
			}
			text := textFromMessage(entry.Message)
			snippet, ok := searchText(text, q)
			if !ok {
				continue
			}
			hits = append(hits, SearchHit{Summary: sum, Snippet: snippet, Role: entry.Role})
			break
		}
		if len(hits) >= limit {
			break
		}
	}
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	return hits, nil
}

// searchReadBytes caps one body read between context checks.
const searchReadBytes = 64 << 10

// openSearchFile opens a session for Search. Tests replace it to count reads.
var openSearchFile = func(path string) (io.ReadCloser, error) { return os.Open(path) }

// decodeSearchSession decodes the whole active branch of a searched
// session's bytes. Tests replace it to count decodes.
var decodeSearchSession = func(ctx context.Context, data []byte) (Transcript, error) {
	return readTranscript(ctx, bytes.NewReader(data), int64(len(data)), "", noLimits, false)
}

// readSearchFile reads up to len(buf) bytes of path into buf. A result of
// len(buf) means the file may be longer.
func readSearchFile(ctx context.Context, path string, buf []byte) (int, error) {
	f, err := openSearchFile(path)
	if err != nil {
		return 0, err
	}
	defer f.Close()
	n, err := io.ReadFull(ctxReader{ctx: ctx, r: f}, buf)
	if errors.Is(err, io.ErrUnexpectedEOF) || errors.Is(err, io.EOF) {
		err = nil
	}
	return n, err
}

// ctxReader fails once ctx is cancelled. Each read is capped at
// searchReadBytes, so cancellation is checked at least that often.
type ctxReader struct {
	ctx context.Context
	r   io.Reader
}

func (c ctxReader) Read(p []byte) (int, error) {
	if err := c.ctx.Err(); err != nil {
		return 0, err
	}
	if len(p) > searchReadBytes {
		p = p[:searchReadBytes]
	}
	return c.r.Read(p)
}

// rawFilter rejects a session whose raw bytes cannot contain the query.
// searchText matches strings.ToLower(text) against strings.ToLower(query),
// and both map rune by rune, so a match in decoded text is a match in the
// lower-cased raw line as long as every matched rune is written literally.
// JSON writes a rune literally unless it is escaped, so the filter is off
// when the query holds a rune that may come from an escape or from invalid
// bytes, and a session with an escape that decodes to such a rune is
// decoded rather than filtered.
type rawFilter struct {
	needle  []byte
	ascii   bool
	off     bool
	scratch []byte
}

func newRawFilter(query string) *rawFilter {
	f := &rawFilter{}
	for _, r := range query {
		// `"`, `\`, and control characters are always escaped, and invalid
		// bytes or a lone surrogate escape decode to U+FFFD.
		if r == '"' || r == '\\' || r < 0x20 || r == utf8.RuneError {
			f.off = true
			return f
		}
	}
	lower := strings.ToLower(query)
	f.needle = []byte(lower)
	f.ascii = isASCII(f.needle)
	return f
}

func isASCII(b []byte) bool {
	for _, c := range b {
		if c >= utf8.RuneSelf {
			return false
		}
	}
	return true
}

// kelvinSign (U+212A) and capitalIDot (U+0130) are the runes outside ASCII
// that lower-case to ASCII ('k' and 'i'), so an ASCII needle can match them.
var (
	kelvinSign  = []byte("\u212a")
	capitalIDot = []byte("\u0130")
)

// mayContain reports whether data can hold a line whose decoded text
// contains the query. It writes the lower-cased bytes into a scratch buffer
// and leaves data as read, so the decode keeps the original case.
func (f *rawFilter) mayContain(data []byte) bool {
	if f.off || hasLiteralEscape(data) {
		return true
	}
	scratch := f.scratch[:0]
	if f.ascii && !bytes.Contains(data, kelvinSign) && !bytes.Contains(data, capitalIDot) {
		// Bytes of multi-byte runes are all >= 0x80, so ASCII bytes of the
		// needle can only match ASCII bytes of the data.
		for _, c := range data {
			if 'A' <= c && c <= 'Z' {
				c += 'a' - 'A'
			}
			scratch = append(scratch, c)
		}
	} else {
		for i := 0; i < len(data); {
			c := data[i]
			if c < utf8.RuneSelf {
				if 'A' <= c && c <= 'Z' {
					c += 'a' - 'A'
				}
				scratch = append(scratch, c)
				i++
				continue
			}
			r, size := utf8.DecodeRune(data[i:])
			scratch = utf8.AppendRune(scratch, unicode.ToLower(r))
			i += size
		}
	}
	f.scratch = scratch
	return bytes.Contains(scratch, f.needle)
}

// hasLiteralEscape reports whether data holds a JSON escape that decodes to
// a rune the query may contain: `\/`, a `\uXXXX` escape of a rune from
// U+0020 that is not a surrogate, or an escaped surrogate pair. Other
// escapes decode to `"`, `\`, a control character, or U+FFFD, which an
// enabled filter's query never holds. An escape is real when an odd number
// of backslashes precedes its letter.
func hasLiteralEscape(data []byte) bool {
	for i := 0; ; {
		j := bytes.IndexByte(data[i:], '\\')
		if j < 0 {
			return false
		}
		start := i + j
		end := start
		for end < len(data) && data[end] == '\\' {
			end++
		}
		i = end
		if (end-start)%2 == 0 || end >= len(data) {
			continue
		}
		switch data[end] {
		case '/':
			return true
		case 'u':
			r, ok := hexRune(data[end+1:])
			if !ok {
				continue
			}
			switch {
			case r < 0x20:
			case r < 0xd800 || r > 0xdfff:
				return true
			case r < 0xdc00:
				// A high surrogate decodes to a real rune only with a low one.
				if rest := data[end+5:]; len(rest) >= 2 && rest[0] == '\\' && rest[1] == 'u' {
					if low, ok := hexRune(rest[2:]); ok && low >= 0xdc00 && low <= 0xdfff {
						return true
					}
				}
			}
		}
	}
}

func hexRune(b []byte) (rune, bool) {
	if len(b) < 4 {
		return 0, false
	}
	var r rune
	for _, c := range b[:4] {
		var v byte
		switch {
		case '0' <= c && c <= '9':
			v = c - '0'
		case 'a' <= c && c <= 'f':
			v = c - 'a' + 10
		case 'A' <= c && c <= 'F':
			v = c - 'A' + 10
		default:
			return 0, false
		}
		r = r<<4 | rune(v)
	}
	return r, true
}

func searchText(text, query string) (string, bool) {
	if text == "" {
		return "", false
	}
	runes := []rune(text)
	lower := []rune(strings.ToLower(text))
	needle := []rune(strings.ToLower(query))
	start := indexRunes(lower, needle)
	if start < 0 {
		return "", false
	}
	from := start - 60
	if from < 0 {
		from = 0
	}
	to := start + len(needle) + 90
	if to > len(runes) {
		to = len(runes)
	}
	snippet := string(runes[from:to])
	if from > 0 {
		snippet = "…" + snippet
	}
	if to < len(runes) {
		snippet += "…"
	}
	return oneLine(snippet, 200), true
}

func indexRunes(haystack, needle []rune) int {
	if len(needle) == 0 || len(needle) > len(haystack) {
		return -1
	}
	for i := 0; i <= len(haystack)-len(needle); i++ {
		match := true
		for j := range needle {
			if haystack[i+j] != needle[j] {
				match = false
				break
			}
		}
		if match {
			return i
		}
	}
	return -1
}

type pageMessage struct {
	Role       string          `json:"role"`
	ToolCallID string          `json:"toolCallId"`
	Content    json.RawMessage `json:"content"`
	valid      bool
}

func displayEntry(re rawEntry) (Entry, bool) {
	return displayEntryForPage(re, nil)
}

func displayEntryForPage(re rawEntry, page *pageMessage) (Entry, bool) {
	e := Entry{ID: re.ID, ParentID: re.ParentID, Type: re.Type, Timestamp: re.Timestamp}
	switch re.Type {
	case "message":
		var wrapper struct {
			Message json.RawMessage `json:"message"`
		}
		if json.Unmarshal(re.Raw, &wrapper) != nil {
			return Entry{}, false
		}
		e.Message = jsonx.RawJSON(wrapper.Message)
		if page != nil && json.Unmarshal(wrapper.Message, page) == nil {
			page.valid = true
			e.Role = page.Role
		} else {
			// Display only requires the role, even if the other fields cannot
			// be decoded for page dependency tracking.
			var msg struct {
				Role string `json:"role"`
			}
			if json.Unmarshal(wrapper.Message, &msg) == nil {
				e.Role = msg.Role
			}
		}
		if e.Role == "system" {
			return Entry{}, false
		}
		return e, true
	case "custom_message":
		var wrapper struct {
			Message    json.RawMessage `json:"message"`
			Content    json.RawMessage `json:"content"`
			Display    bool            `json:"display"`
			CustomType string          `json:"customType"`
			Details    json.RawMessage `json:"details"`
		}
		_ = json.Unmarshal(re.Raw, &wrapper)
		if !wrapper.Display {
			return Entry{}, false
		}
		if len(wrapper.Message) > 0 {
			e.Message = jsonx.RawJSON(wrapper.Message)
		} else {
			e.Message = jsonx.RawJSON(wrapper.Content)
		}
		e.CustomType = wrapper.CustomType
		if len(wrapper.Details) > 0 {
			e.Data = jsonx.RawJSON(wrapper.Details)
		}
		return e, true
	case "compaction":
		var c struct {
			Summary          string          `json:"summary"`
			TokensBefore     int             `json:"tokensBefore"`
			FirstKeptEntryID string          `json:"firstKeptEntryId"`
			Usage            json.RawMessage `json:"usage"`
		}
		_ = json.Unmarshal(re.Raw, &c)
		e.Summary = c.Summary
		e.TokensBefore = c.TokensBefore
		e.FirstKeptEntryID = c.FirstKeptEntryID
		e.Usage = jsonx.RawJSON(c.Usage)
		return e, true
	case "branch_summary":
		var c struct {
			Summary string `json:"summary"`
			FromID  string `json:"fromId"`
		}
		_ = json.Unmarshal(re.Raw, &c)
		e.Summary = c.Summary
		e.FromID = c.FromID
		return e, true
	case "context_edit":
		var c struct {
			TargetID    string          `json:"targetId"`
			Replacement json.RawMessage `json:"replacement"`
		}
		// pi's appendContextEdit always writes replacement, null or an object.
		if json.Unmarshal(re.Raw, &c) != nil || c.TargetID == "" || len(c.Replacement) == 0 {
			return Entry{}, false
		}
		e.TargetID = c.TargetID
		e.Replacement = jsonx.RawJSON(c.Replacement)
		return e, true
	case "custom":
		var c struct {
			CustomType string          `json:"customType"`
			Data       json.RawMessage `json:"data"`
		}
		_ = json.Unmarshal(re.Raw, &c)
		e.CustomType = c.CustomType
		e.Data = jsonx.RawJSON(c.Data)
		return e, true
	default:
		return Entry{}, false
	}
}

func textFromMessage(raw jsonx.RawJSON) string {
	if len(raw) == 0 {
		return ""
	}
	var msg struct {
		Content json.RawMessage `json:"content"`
	}
	if json.Unmarshal(raw, &msg) != nil {
		return ""
	}
	return textFromContent(msg.Content)
}

// firstUserText returns the text of a user message line, or "" when the line
// is not one or has no text (an image-only prompt). The session list and the
// transcript both take the first line where it is not empty as the title
// fallback.
func firstUserText(line []byte) string {
	var entry struct {
		Message struct {
			Role    string          `json:"role"`
			Content json.RawMessage `json:"content"`
		} `json:"message"`
	}
	if json.Unmarshal(line, &entry) != nil || entry.Message.Role != "user" {
		return ""
	}
	return strings.TrimSpace(textFromContent(entry.Message.Content))
}

func textFromContent(raw json.RawMessage) string {
	if len(raw) == 0 {
		return ""
	}
	var s string
	if json.Unmarshal(raw, &s) == nil {
		return s
	}
	var blocks []struct {
		Type string `json:"type"`
		Text string `json:"text"`
	}
	if json.Unmarshal(raw, &blocks) == nil {
		var parts []string
		for _, b := range blocks {
			if b.Type == "text" && b.Text != "" {
				parts = append(parts, b.Text)
			}
		}
		return strings.Join(parts, "\n")
	}
	return ""
}

type rawSystemMessage struct {
	Role         string             `json:"role"`
	Content      json.RawMessage    `json:"content"`
	Sections     map[string]*string `json:"sections"`
	ToolsAdded   []json.RawMessage  `json:"toolsAdded"`
	ToolsRemoved []json.RawMessage  `json:"toolsRemoved"`
}

type contextState struct {
	contents []string
	sections map[string]string
	tools    map[string]json.RawMessage
	seen     bool
}

func (s *contextState) apply(msg rawSystemMessage) {
	if msg.Role != "system" {
		return
	}
	s.seen = true
	if text := textFromContent(msg.Content); text != "" {
		s.contents = append(s.contents, text)
	}
	if s.sections == nil {
		s.sections = map[string]string{}
	}
	for name, value := range msg.Sections {
		if value == nil {
			delete(s.sections, name)
		} else {
			s.sections[name] = *value
		}
	}
	if s.tools == nil {
		s.tools = map[string]json.RawMessage{}
	}
	for _, raw := range msg.ToolsRemoved {
		var tool struct {
			Name string `json:"name"`
		}
		if json.Unmarshal(raw, &tool) == nil && tool.Name != "" {
			delete(s.tools, tool.Name)
		}
	}
	for _, raw := range msg.ToolsAdded {
		var tool struct {
			Name string `json:"name"`
		}
		if json.Unmarshal(raw, &tool) == nil && tool.Name != "" {
			s.tools[tool.Name] = raw
		}
	}
}

// contextBreakdown mirrors pi's getCurrentSystemMessage: system messages are
// patches, and a compaction carries a full prompt snapshot.
func contextBreakdown(chain []rawEntry) *ContextBreakdown {
	var state contextState
	for i := len(chain) - 1; i >= 0; i-- {
		entry := chain[i]
		switch entry.Type {
		case "message":
			var wrapper struct {
				Message rawSystemMessage `json:"message"`
			}
			if json.Unmarshal(entry.Raw, &wrapper) == nil {
				state.apply(wrapper.Message)
			}
		case "compaction":
			var wrapper struct {
				SystemMessage *rawSystemMessage `json:"systemMessage"`
			}
			if json.Unmarshal(entry.Raw, &wrapper) == nil && wrapper.SystemMessage != nil {
				state.apply(*wrapper.SystemMessage)
			}
		}
	}
	if !state.seen {
		return nil
	}
	promptChars := 0
	for _, text := range state.contents {
		promptChars += utf8.RuneCountInString(text)
	}
	if len(state.contents) > 1 {
		promptChars += 2 * (len(state.contents) - 1)
	}
	toolsChars := 0
	skillsChars := 0
	projectChars := 0
	estimate := func(chars int) int { return (chars + 3) / 4 }
	sections := map[string]int{}
	for name, text := range state.sections {
		sections[name] = estimate(utf8.RuneCountInString(text))
		switch name {
		case "tools":
			toolsChars += utf8.RuneCountInString(text)
		case "skills":
			skillsChars += utf8.RuneCountInString(text)
		case "project_context":
			projectChars += utf8.RuneCountInString(text)
		default:
			promptChars += utf8.RuneCountInString(text)
		}
	}
	if len(state.tools) > 0 {
		toolsChars += 2 + len(state.tools) - 1
		for _, raw := range state.tools {
			toolsChars += utf8.RuneCountInString(string(raw))
		}
	}
	return &ContextBreakdown{
		System:   estimate(promptChars),
		Tools:    estimate(toolsChars),
		Skills:   estimate(skillsChars),
		Project:  estimate(projectChars),
		Sections: sections,
	}
}

func oneLine(s string, max int) string {
	s = strings.Join(strings.Fields(s), " ")
	if s == "" {
		return ""
	}
	runes := []rune(s)
	if len(runes) > max {
		return string(runes[:max-1]) + "…"
	}
	return s
}

func samePath(a, b string) bool {
	if a == "" || b == "" {
		return false
	}
	ca, err1 := filepath.Abs(a)
	cb, err2 := filepath.Abs(b)
	if err1 != nil || err2 != nil {
		return false
	}
	return filepath.Clean(ca) == filepath.Clean(cb)
}

// ReadSummary returns a single file's summary without a workspace filter.
func ReadSummary(path string) (Summary, error) {
	info, err := os.Stat(path)
	if err != nil {
		return Summary{}, err
	}
	return scanFileCached(path, readCwd(path), info, true)
}

func readCwd(path string) string {
	f, err := os.Open(path)
	if err != nil {
		return ""
	}
	defer f.Close()
	buf := make([]byte, 64*1024)
	n, _ := f.Read(buf)
	var header sessionHeader
	line := bytes.SplitN(buf[:n], []byte("\n"), 2)[0]
	_ = json.Unmarshal(line, &header)
	return header.Cwd
}

// CheckNewSessionRoot checks the configured directory before pi performs its
// --session-id discovery. pi reads the headers of .jsonl links during lookup.
func CheckNewSessionRoot() error {
	base := os.Getenv("PI_CODING_AGENT_SESSION_DIR")
	if base == "" {
		return nil
	}
	root, err := realSessionDirectory(base)
	if err != nil {
		return err
	}
	entries, err := os.ReadDir(root)
	if err != nil {
		return err
	}
	for _, entry := range entries {
		if strings.HasSuffix(entry.Name(), ".jsonl") && entry.Type()&os.ModeSymlink != 0 {
			return fmt.Errorf("pi session directory contains a symbolic link: %s", filepath.Join(base, entry.Name()))
		}
	}
	return nil
}

// AllowedPath reports whether path is a JSONL file under a pi session
// directory. It is a defense-in-depth check for UI requests, not a sandbox.
func AllowedPath(path string) bool {
	if !strings.HasSuffix(strings.ToLower(path), ".jsonl") {
		return false
	}
	abs, err := filepath.Abs(path)
	if err != nil {
		return false
	}
	info, err := os.Stat(abs)
	if err != nil || info.IsDir() {
		return false
	}
	if base := os.Getenv("PI_CODING_AGENT_SESSION_DIR"); base != "" {
		return insideRoot(base, abs)
	}
	roots := []string{}
	if agent := AgentDir(); agent != "" {
		roots = append(roots, filepath.Join(agent, "sessions"))
	}
	if cwd := readCwd(abs); cwd != "" {
		roots = append(roots, SessionDirs(cwd)...)
	}
	for _, root := range roots {
		rootAbs, err := filepath.Abs(root)
		if err != nil {
			continue
		}
		if within(rootAbs, abs) {
			return true
		}
	}
	return false
}

// insideRoot verifies both the supplied path and its symlink destination so an
// old profile reached through a session-directory link does not get indexed.
func insideRoot(root, path string) bool {
	rootAbs, err := filepath.Abs(root)
	if err != nil {
		return false
	}
	pathAbs, err := filepath.Abs(path)
	if err != nil || !within(rootAbs, pathAbs) {
		return false
	}
	rootReal, err := realSessionDirectory(rootAbs)
	if err != nil {
		return false
	}
	pathReal, err := filepath.EvalSymlinks(pathAbs)
	return err == nil && within(rootReal, pathReal)
}

func realSessionDirectory(path string) (string, error) {
	st, err := os.Lstat(path)
	if err != nil {
		return "", err
	}
	if !st.IsDir() {
		return "", fmt.Errorf("pi session directory %s must be a directory, not a link", path)
	}
	return filepath.EvalSymlinks(path)
}

func within(root, path string) bool {
	rel, err := filepath.Rel(root, path)
	return err == nil && rel != ".." && !strings.HasPrefix(rel, ".."+string(filepath.Separator))
}
