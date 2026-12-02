// Package sessions reads pi's session JSONL files for display. It never
// writes them. pi remains authoritative for model context; this package only
// provides a fast first paint and a session index.
package sessions

import (
	"bufio"
	"bytes"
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

// maxTranscriptBytes bounds a single display read.
const maxTranscriptBytes = 128 << 20

// maxSearchBytes bounds how much of one session a palette search reads.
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
}

// Entry is one displayable entry on the active branch.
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
}

// Transcript is the active branch of a session, oldest first. Name is the
// latest explicit session_info name ("" when unnamed or cleared); it has no
// fallback. FirstMessage is the first user message with text in file order
// within the index prefix, whatever the active branch, cut like a list title. The display title is
// Name, else FirstMessage, else the frontend's "New chat", the same rule as
// Summary.Title.
type Transcript struct {
	Path         string            `json:"path"`
	ID           string            `json:"id"`
	Cwd          string            `json:"cwd"`
	Name         string            `json:"name"`
	FirstMessage string            `json:"firstMessage"`
	LeafID       string            `json:"leafId"`
	Entries      []Entry           `json:"entries"`
	Truncated    bool              `json:"truncated"`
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
	abs, err := filepath.Abs(cwd)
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
		if base := os.Getenv("PI_CODING_AGENT_SESSION_DIR"); base != "" && !insideRoot(base, dir) {
			continue
		}
		entries, err := os.ReadDir(dir)
		if err != nil {
			continue
		}
		for _, ent := range entries {
			if !ent.Type().IsRegular() || !strings.HasSuffix(ent.Name(), ".jsonl") {
				continue
			}
			path := filepath.Join(dir, ent.Name())
			if seen[path] {
				continue
			}
			seen[path] = true
			info, err := ent.Info()
			if err != nil {
				continue
			}
			sum, err := scanFileCached(path, abs, info, false)
			if err != nil || sum.ID == "" {
				continue
			}
			all = append(all, candidate{sum, info})
		}
	}
	// The order comes from the file time, so only the rows kept need the
	// title, which can read the whole tail of a large file.
	sort.SliceStable(all, func(i, j int) bool { return all[i].sum.UpdatedAt.After(all[j].sum.UpdatedAt) })
	if len(all) > limit {
		all = all[:limit]
	}
	out := make([]Summary, 0, len(all))
	for _, c := range all {
		sum, err := scanFileCached(c.sum.Path, abs, c.info, true)
		if err != nil {
			continue
		}
		out = append(out, sum)
	}
	return out, nil
}

// titleRunes bounds a list title.
const titleRunes = 90

// prefixScan is what the index prefix yields. The cache keeps it, so its
// texts are already cut to titleRunes.
type prefixScan struct {
	sum       Summary // Title is not set.
	name      string  // The latest session_info name in the prefix.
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
	scan, err := scanPrefix(f, path, cwd, info)
	if err != nil {
		return Summary{}, err
	}
	return scan.titled(f)
}

func scanPrefix(f io.Reader, path, cwd string, info os.FileInfo) (prefixScan, error) {
	sum := Summary{Path: path, UpdatedAt: info.ModTime()}
	prefix := io.LimitedReader{R: f, N: maxIndexBytes}
	reader := bufio.NewReaderSize(&prefix, 64*1024)
	var header sessionHeader
	var firstUser string
	var latestName string
	// consumed ends the last line the prefix finished, so it is a line start.
	var consumed int64
	for {
		line, err := reader.ReadBytes('\n')
		if err != nil && prefix.N == 0 {
			break // Budget exhausted before a line delimiter.
		}
		if err == nil {
			consumed += int64(len(line))
		}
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
		if err != nil {
			break
		}
	}
	if sum.ID == "" {
		return prefixScan{}, errors.New("no session header")
	}
	scan := prefixScan{sum: sum, name: oneLine(latestName, titleRunes), firstUser: oneLine(firstUser, titleRunes), size: info.Size(), tailFrom: -1}
	if prefix.N == 0 && consumed < info.Size() {
		scan.tailFrom = consumed
	}
	return scan, nil
}

// titled returns the summary with its title: the latest session_info name in
// the whole file, else the first user message. Title is empty when there is
// neither; the frontend shows its localized "New chat" for it.
func (s prefixScan) titled(r io.ReaderAt) (Summary, error) {
	name := s.name
	if s.tailFrom >= 0 {
		tail, err := latestSessionInfo(r, s.tailFrom, s.size)
		if err != nil {
			return Summary{}, err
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
	return sum, nil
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

// The bridge uses the latest matching record, even when its data is invalid.
func companionMarker(line []byte) (id string, matched bool) {
	// pi emits literal keys and values, but escaped spellings are valid JSON too.
	if !bytes.Contains(line, []byte(`"brandy-agent:companion"`)) && !bytes.Contains(line, []byte(`\u`)) {
		return "", false
	}
	// Maps keep key lookups case-sensitive, as in the bridge.
	var entry map[string]json.RawMessage
	if json.Unmarshal(line, &entry) != nil {
		return "", false
	}
	var kind, customType string
	if json.Unmarshal(entry["type"], &kind) != nil || kind != "custom" ||
		json.Unmarshal(entry["customType"], &customType) != nil || customType != "brandy-agent:companion" {
		return "", false
	}
	var data map[string]json.RawMessage
	if json.Unmarshal(entry["data"], &data) != nil || json.Unmarshal(data["id"], &id) != nil || !settings.ValidCompanionID(id) {
		return "", true
	}
	return id, true
}

type summaryCacheEntry struct {
	mod    time.Time
	size   int64
	scan   prefixScan
	sum    Summary
	titled bool // sum.Title is final.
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
	key := path + "\x00" + cwd
	summaryCache.Lock()
	entry, ok := summaryCache.entries[key]
	summaryCache.Unlock()
	fresh := ok && entry.mod.Equal(info.ModTime()) && entry.size == info.Size()
	if fresh && (entry.titled || !withTitle) {
		return entry.sum, nil
	}
	f, err := os.Open(path)
	if err != nil {
		return Summary{}, err
	}
	defer f.Close()
	if !fresh {
		scan, err := scanPrefix(f, path, cwd, info)
		if err != nil {
			return Summary{}, err
		}
		entry = summaryCacheEntry{mod: info.ModTime(), size: info.Size(), scan: scan, sum: scan.sum}
	}
	if withTitle || entry.scan.tailFrom < 0 {
		sum, err := entry.scan.titled(f)
		if err != nil {
			return Summary{}, err
		}
		entry.sum, entry.titled = sum, true
	}
	summaryCache.Lock()
	if len(summaryCache.entries) >= summaryCacheLimit {
		clear(summaryCache.entries)
	}
	summaryCache.entries[key] = entry
	summaryCache.Unlock()
	return entry.sum, nil
}

// SearchHit is one session whose active branch contains the query.
type SearchHit struct {
	Summary
	Snippet string `json:"snippet"`
	Role    string `json:"role,omitempty"`
}

// Search scans recent sessions in cwd for a case-insensitive query. Bodies
// come from the active branch. A session larger than the search budget is
// matched by title only: its last entry within the budget may sit on an
// abandoned fork, so the prefix cannot stand in for the active branch.
func Search(cwd, query string, limit int) ([]SearchHit, error) {
	q := strings.TrimSpace(query)
	if len([]rune(q)) < 2 {
		return []SearchHit{}, nil
	}
	if limit <= 0 || limit > 50 {
		limit = 12
	}
	summaries, err := List(cwd, 150)
	if err != nil {
		return nil, err
	}
	hits := make([]SearchHit, 0, limit)
	for _, sum := range summaries {
		if snippet, ok := searchText(sum.Title, q); ok {
			hits = append(hits, SearchHit{Summary: sum, Snippet: snippet})
			if len(hits) >= limit {
				break
			}
			continue
		}
		tr, err := readAt(sum.Path, "", maxSearchBytes)
		if err != nil || tr.Truncated {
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
	return hits, nil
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

// Read returns the active branch for display.
func Read(path string) (Transcript, error) {
	return ReadAt(path, "")
}

// ErrLeafNotLoaded means the requested leaf is not among the entries read,
// usually because it lies past the read limit. The frontend matches this
// message, so keep it stable.
var ErrLeafNotLoaded = errors.New("session leaf is not in the history read")

// ReadAt returns the active branch ending at leafID, or the file's last entry
// when leafID is empty. It is used after tree navigation, which changes the
// leaf without appending an entry. A leafID that was not read returns
// ErrLeafNotLoaded.
func ReadAt(path, leafID string) (Transcript, error) {
	return readAt(path, leafID, maxTranscriptBytes)
}

func readAt(path, leafID string, maxBytes int64) (Transcript, error) {
	abs, err := filepath.Abs(path)
	if err != nil {
		return Transcript{}, err
	}
	f, err := os.Open(abs)
	if err != nil {
		return Transcript{}, err
	}
	defer f.Close()
	out, err := readFrom(f, leafID, maxBytes)
	out.Path = abs
	return out, err
}

// readFrom reads at most maxBytes+1 bytes from r. The extra byte tells a file
// of exactly maxBytes from a longer one. When the limit is reached, the line
// that crosses it is discarded and the active branch ends at the last entry
// read, which may not be the file's leaf.
func readFrom(r io.Reader, leafID string, maxBytes int64) (Transcript, error) {
	out := Transcript{Entries: []Entry{}}
	limited := io.LimitedReader{R: r, N: maxBytes + 1}
	reader := bufio.NewReaderSize(&limited, 64*1024)
	var total int64
	byID := map[string]rawEntry{}
	var leaf string
	var name string
	var firstUser string
	for {
		line, err := reader.ReadBytes('\n')
		total += int64(len(line))
		if total > maxBytes {
			out.Truncated = true
			break
		}
		trimmed := bytes.TrimSpace(line)
		if len(trimmed) > 0 {
			if out.ID == "" {
				var header sessionHeader
				if json.Unmarshal(trimmed, &header) == nil && header.Type == "session" {
					out.ID = header.ID
					out.Cwd = header.Cwd
					goto next
				}
			}
			var re rawEntry
			if json.Unmarshal(trimmed, &re) == nil && re.ID != "" {
				re.Raw = append(json.RawMessage(nil), trimmed...)
				byID[re.ID] = re
				leaf = re.ID
				if re.Type == "session_info" {
					var info struct {
						Name string `json:"name"`
					}
					if json.Unmarshal(trimmed, &info) == nil {
						name = info.Name
					}
				}
				// The list looks only in the index prefix; so does this.
				if firstUser == "" && total <= maxIndexBytes && bytes.Contains(trimmed, []byte(`"role":"user"`)) {
					firstUser = firstUserText(trimmed)
				}
			}
		}
	next:
		if err != nil {
			break
		}
	}
	out.Name = strings.TrimSpace(name)
	out.FirstMessage = oneLine(firstUser, titleRunes)
	if leafID != "" {
		if _, ok := byID[leafID]; !ok {
			return Transcript{}, ErrLeafNotLoaded
		}
		leaf = leafID
	}
	out.LeafID = leaf
	if leaf == "" {
		return out, nil
	}
	var chain []rawEntry
	seen := map[string]bool{}
	for id := leaf; id != "" && !seen[id]; {
		re, ok := byID[id]
		if !ok {
			break
		}
		seen[id] = true
		chain = append(chain, re)
		id = re.ParentID
	}
	for i := len(chain) - 1; i >= 0; i-- {
		entry, ok := displayEntry(chain[i])
		if ok {
			out.Entries = append(out.Entries, entry)
		}
	}
	out.Context = contextBreakdown(chain)
	return out, nil
}

func displayEntry(re rawEntry) (Entry, bool) {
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
		var msg struct {
			Role string `json:"role"`
		}
		if json.Unmarshal(wrapper.Message, &msg) == nil {
			e.Role = msg.Role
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
	for name, text := range state.sections {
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
	estimate := func(chars int) int { return (chars + 3) / 4 }
	return &ContextBreakdown{
		System:  estimate(promptChars),
		Tools:   estimate(toolsChars),
		Skills:  estimate(skillsChars),
		Project: estimate(projectChars),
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
