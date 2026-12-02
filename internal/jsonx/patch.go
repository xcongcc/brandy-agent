package jsonx

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"sort"
	"strconv"
	"strings"

	"github.com/tailscale/hujson"
)

// Op is one JSON Patch (RFC 6902) operation. Ops apply in order; array
// indices in Path and From refer to the array after the previous ops.
type Op struct {
	Op    string
	Path  string
	From  string
	Value any
}

// Patch returns the operations that turn old into new. Both are decoded JSON
// (map[string]any, []any, string, bool, nil, json.Number). A new object key is
// added after the existing ones. Arrays whose elements are all objects with
// a unique string id are matched by id, so a kept element keeps its position
// in the file and an order change becomes a move. Equal values yield no ops.
func Patch(old, new any) []Op {
	var ops []Op
	diff("", old, new, &ops)
	return ops
}

func diff(path string, a, b any, ops *[]Op) {
	switch av := a.(type) {
	case map[string]any:
		bv, ok := b.(map[string]any)
		if !ok {
			*ops = append(*ops, Op{Op: "replace", Path: path, Value: b})
			return
		}
		for _, k := range sortedKeys(av) {
			if _, keep := bv[k]; !keep {
				*ops = append(*ops, Op{Op: "remove", Path: path + "/" + escapePointer(k)})
			}
		}
		for _, k := range sortedKeys(av) {
			if next, keep := bv[k]; keep {
				diff(path+"/"+escapePointer(k), av[k], next, ops)
			}
		}
		for _, k := range sortedKeys(bv) {
			if _, had := av[k]; !had {
				*ops = append(*ops, Op{Op: "add", Path: path + "/" + escapePointer(k), Value: bv[k]})
			}
		}
	case []any:
		bv, ok := b.([]any)
		if !ok {
			*ops = append(*ops, Op{Op: "replace", Path: path, Value: b})
			return
		}
		oldIDs, oldKeyed := elementIDs(av)
		newIDs, newKeyed := elementIDs(bv)
		if oldKeyed && newKeyed {
			diffByID(path, av, bv, oldIDs, newIDs, ops)
			return
		}
		common := min(len(av), len(bv))
		for i := range common {
			diff(path+"/"+strconv.Itoa(i), av[i], bv[i], ops)
		}
		for i := len(av) - 1; i >= common; i-- {
			*ops = append(*ops, Op{Op: "remove", Path: path + "/" + strconv.Itoa(i)})
		}
		for i := common; i < len(bv); i++ {
			*ops = append(*ops, Op{Op: "add", Path: path + "/" + strconv.Itoa(i), Value: bv[i]})
		}
	default:
		if !scalarEqual(a, b) {
			*ops = append(*ops, Op{Op: "replace", Path: path, Value: b})
		}
	}
}

// diffByID matches elements by id: removed ids go first (highest index
// first), then each target position is filled by a move or an add.
func diffByID(path string, a, b []any, oldIDs, newIDs []string, ops *[]Op) {
	wanted := make(map[string]int, len(newIDs))
	for i, id := range newIDs {
		wanted[id] = i
	}
	byID := make(map[string]any, len(oldIDs))
	cur := make([]string, 0, len(oldIDs))
	for i, id := range oldIDs {
		byID[id] = a[i]
		cur = append(cur, id)
	}
	for i := len(cur) - 1; i >= 0; i-- {
		if _, keep := wanted[cur[i]]; !keep {
			*ops = append(*ops, Op{Op: "remove", Path: path + "/" + strconv.Itoa(i)})
			cur = append(cur[:i], cur[i+1:]...)
		}
	}
	for i, id := range newIDs {
		at := path + "/" + strconv.Itoa(i)
		old, had := byID[id]
		if !had {
			*ops = append(*ops, Op{Op: "add", Path: at, Value: b[i]})
			cur = append(cur[:i], append([]string{id}, cur[i:]...)...)
			continue
		}
		if j := indexOf(cur, id); j != i {
			*ops = append(*ops, Op{Op: "move", From: path + "/" + strconv.Itoa(j), Path: at})
			cur = append(cur[:j], cur[j+1:]...)
			cur = append(cur[:i], append([]string{id}, cur[i:]...)...)
		}
		diff(at, old, b[i], ops)
	}
}

// elementIDs returns the ids when every element is an object with a unique,
// non-empty string id.
func elementIDs(list []any) ([]string, bool) {
	ids := make([]string, 0, len(list))
	seen := make(map[string]bool, len(list))
	for _, item := range list {
		obj, ok := item.(map[string]any)
		if !ok {
			return nil, false
		}
		id, ok := obj["id"].(string)
		if !ok || id == "" || seen[id] {
			return nil, false
		}
		seen[id] = true
		ids = append(ids, id)
	}
	return ids, true
}

func scalarEqual(a, b any) bool {
	switch av := a.(type) {
	case json.Number:
		bv, ok := b.(json.Number)
		return ok && av == bv
	case string:
		bv, ok := b.(string)
		return ok && av == bv
	case bool:
		bv, ok := b.(bool)
		return ok && av == bv
	case nil:
		return b == nil
	}
	return false
}

func sortedKeys(m map[string]any) []string {
	keys := make([]string, 0, len(m))
	for k := range m {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	return keys
}

func indexOf(list []string, s string) int {
	for i, v := range list {
		if v == s {
			return i
		}
	}
	return -1
}

// escapePointer escapes one JSON Pointer segment (RFC 6901).
func escapePointer(s string) string {
	return strings.ReplaceAll(strings.ReplaceAll(s, "~", "~0"), "/", "~1")
}

// ApplyPatch applies ops to a JSONC document and returns the new bytes. Only
// the edited values and the whitespace around them change; every comment
// that is not inside or attached to a removed or replaced value stays as
// written, and so do trailing commas. hujson decides which comments belong
// to a value: the block directly above it (no blank line in between) and a
// comment on the same line after it. An inserted value is laid out like its
// siblings. Empty or whitespace-only data starts from "{}\n".
func ApplyPatch(data []byte, ops []Op) ([]byte, error) {
	if len(bytes.TrimSpace(data)) == 0 {
		data = []byte("{}\n")
	}
	tree, err := hujson.Parse(bytes.Clone(data))
	if err != nil {
		return nil, err
	}
	f := format{unit: indentUnit(tree), nl: "\n"}
	if bytes.Contains(data, []byte("\r\n")) {
		f.nl = "\r\n"
	}
	for _, op := range ops {
		if err := applyOp(&tree, op, f); err != nil {
			return nil, err
		}
	}
	out := tree.Pack()
	if f.nl == "\r\n" && !hasBareLF(data) {
		// hujson splits "\r\n" when it moves a comment and keeps only the
		// "\n" in place. In a file that uses CRLF throughout, every bare "\n"
		// is such a line break: strings cannot hold raw newlines.
		out = crlf(out)
	}
	return out, nil
}

func hasBareLF(b []byte) bool {
	for i, c := range b {
		if c == '\n' && (i == 0 || b[i-1] != '\r') {
			return true
		}
	}
	return false
}

func crlf(b []byte) []byte {
	out := make([]byte, 0, len(b)+16)
	for i, c := range b {
		if c == '\n' && (i == 0 || b[i-1] != '\r') {
			out = append(out, '\r')
		}
		out = append(out, c)
	}
	return out
}

// container is the parent of the value an op changes.
type container struct {
	obj   *hujson.Object
	arr   *hujson.Array
	depth int
}

func (c container) len() int {
	if c.obj != nil {
		return len(c.obj.Members)
	}
	return len(c.arr.Elements)
}

// before is the extra after the opening brace or the preceding comma.
func (c container) before(i int) *hujson.Extra {
	if c.obj != nil {
		return &c.obj.Members[i].Name.BeforeExtra
	}
	return &c.arr.Elements[i].BeforeExtra
}

func (c container) value(i int) *hujson.Value {
	if c.obj != nil {
		return &c.obj.Members[i].Value
	}
	return &c.arr.Elements[i]
}

// closing is the extra before the closing brace or bracket.
func (c container) closing() *hujson.Extra {
	if c.obj != nil {
		return &c.obj.AfterExtra
	}
	return &c.arr.AfterExtra
}

// trailingComma follows hujson: the last value has a non-nil AfterExtra.
func (c container) trailingComma() bool {
	n := c.len()
	return n > 0 && c.value(n-1).AfterExtra != nil
}

func (c container) setTrailingComma(on bool) {
	n := c.len()
	if n == 0 {
		return
	}
	last := c.value(n - 1)
	switch {
	case on && last.AfterExtra == nil:
		last.AfterExtra = hujson.Extra{}
	case !on && last.AfterExtra != nil:
		*c.closing() = append(bytes.Clone(last.AfterExtra), *c.closing()...)
		last.AfterExtra = nil
	}
}

func findContainer(tree *hujson.Value, pointer string) (container, error) {
	v := tree.Find(pointer)
	if v == nil {
		return container{}, fmt.Errorf("%s not found", pointer)
	}
	depth := strings.Count(pointer, "/")
	switch c := v.Value.(type) {
	case *hujson.Object:
		return container{obj: c, depth: depth}, nil
	case *hujson.Array:
		return container{arr: c, depth: depth}, nil
	}
	return container{}, fmt.Errorf("%s is not an object or array", pointer)
}

// format is the file's indentation unit and line break.
type format struct {
	unit string
	nl   string // "\r\n" when the file uses it, else "\n"
}

// layout is how a container places its children.
type layout struct {
	nl        string
	multiline bool
	indent    string // children's indentation when multiline
	close     string // closing line's indentation when multiline
	colon     string // whitespace after a member name's colon
}

// childLayout copies the layout of a sibling of position i: the child before
// it, else the child at or after it, never skip. A container with no other
// children gets the default layout.
func childLayout(c container, i, skip int, f format) layout {
	l := layout{
		nl:        f.nl,
		multiline: true,
		indent:    strings.Repeat(f.unit, c.depth+1),
		close:     strings.Repeat(f.unit, c.depth),
		colon:     " ",
	}
	for _, k := range []int{i - 1, i, i + 1} {
		if k < 0 || k >= c.len() || k == skip {
			continue
		}
		extra := *c.before(k)
		if nl := bytes.LastIndexByte(extra, '\n'); nl >= 0 {
			l.indent = string(extra[nl+1:])
		} else {
			l.multiline = false
		}
		if c.obj != nil && !hasComment(c.obj.Members[k].Value.BeforeExtra) {
			l.colon = string(c.obj.Members[k].Value.BeforeExtra)
		}
		break
	}
	return l
}

func applyOp(tree *hujson.Value, op Op, f format) error {
	parentPtr, _ := splitPointer(op.Path)
	c, err := findContainer(tree, parentPtr)
	if err != nil {
		return err
	}
	hadComma := c.trailingComma()
	wasEmpty := c.len() == 0
	closeExtra := *c.closing()
	closeLine, closeMultiline := lastLine(closeExtra)

	idx, err := targetIndex(c, op)
	if err != nil {
		return err
	}
	skip, from := -1, -1
	switch op.Op {
	case "remove":
		skip = idx
	case "move":
		if from, err = strconv.Atoi(op.From[strings.LastIndexByte(op.From, '/')+1:]); err != nil {
			return fmt.Errorf("invalid array index in %s", op.From)
		}
		skip = from
	}
	l := childLayout(c, idx, skip, f)
	// hujson joins a leaving child's leftover comments to the text after it
	// and drops that text's leading blank lines; keep a copy to restore them.
	// skip is the child that leaves its place (removed or moved).
	var after []byte
	if skip >= 0 {
		after = bytes.Clone(*c.closing())
		if skip+1 < c.len() {
			after = bytes.Clone(*c.before(skip + 1))
		}
	}
	// A move puts the moved child's same-line comment in front of the text
	// that was at its new place; keep that text to undo a doubled line break.
	var site []byte
	if op.Op == "move" && from > idx {
		site = bytes.Clone(*c.before(idx))
	}

	patch := map[string]any{"op": op.Op, "path": op.Path}
	if op.From != "" {
		patch["from"] = op.From
	}
	var valueText []byte
	if op.Op == "add" || op.Op == "replace" {
		prefix := l.indent
		if op.Op == "replace" {
			prefix = lineIndent(c, idx, l)
		}
		if valueText, err = marshalValue(op.Value, prefix, f, l.multiline); err != nil {
			return err
		}
	}
	raw, err := marshalPatch(patch, valueText)
	if err != nil {
		return err
	}
	if err := tree.Patch(raw); err != nil {
		return err
	}

	if c, err = findContainer(tree, parentPtr); err != nil {
		return err
	}
	if site != nil {
		undoDoubledCRLF(c.before(idx+1), site)
	}
	switch op.Op {
	case "add", "move":
		if l.multiline {
			indentComments(c.before(idx), l.indent)
		}
		fixBefore(c.before(idx), l, idx == 0)
		if idx+1 < c.len() {
			fixBefore(c.before(idx+1), l, false)
		}
		if from > idx && from+1 < c.len() {
			// The child that followed the moved one at its old place.
			restoreGap(c.before(from+1), after)
			fixBefore(c.before(from+1), l, false)
		} else if from > idx {
			restoreGap(c.closing(), after)
		}
		if c.obj != nil && op.Op == "add" {
			c.obj.Members[idx].Value.BeforeExtra = hujson.Extra(l.colon)
		}
	case "remove":
		if idx < c.len() {
			restoreGap(c.before(idx), after)
			fixBefore(c.before(idx), l, idx == 0)
		} else {
			restoreGap(c.closing(), after)
		}
	}
	c.setTrailingComma(hadComma)
	switch {
	case c.len() == 0 && !hasComment(*c.closing()):
		*c.closing() = hujson.Extra{}
	case wasEmpty:
		setTail(c.closing(), true, l.close, "", l.nl)
	case closeMultiline:
		setTail(c.closing(), true, closeLine, "", l.nl)
	default:
		setTail(c.closing(), false, "", string(closeExtra[commentEnd(closeExtra):]), l.nl)
	}
	return nil
}

// targetIndex is the index the op changes in its parent container.
func targetIndex(c container, op Op) (int, error) {
	_, last := splitPointer(op.Path)
	if c.arr != nil {
		if last == "-" {
			return c.len(), nil
		}
		i, err := strconv.Atoi(last)
		if err != nil || i < 0 || i > c.len() {
			return 0, fmt.Errorf("invalid array index in %s", op.Path)
		}
		return i, nil
	}
	name := strings.ReplaceAll(strings.ReplaceAll(last, "~1", "/"), "~0", "~")
	for i, m := range c.obj.Members {
		if lit, ok := m.Name.Value.(hujson.Literal); ok && lit.String() == name {
			return i, nil
		}
	}
	if op.Op == "add" {
		return c.len(), nil
	}
	return 0, fmt.Errorf("%s not found", op.Path)
}

// lineIndent is the indentation of the line that holds child i.
func lineIndent(c container, i int, l layout) string {
	extra := *c.before(i)
	if nl := bytes.LastIndexByte(extra, '\n'); nl >= 0 {
		return string(extra[nl+1:])
	}
	return l.indent
}

// fixBefore rewrites the whitespace after the last comment in front of a
// child so the child starts where its siblings do. Comments are not touched.
// A blank line already there is kept.
func fixBefore(extra *hujson.Extra, l layout, first bool) {
	inline := " "
	if first {
		inline = ""
	}
	setTail(extra, l.multiline, l.indent, inline, l.nl)
}

// setTail replaces the whitespace after the last comment in extra. Multiline,
// the result ends with a newline and then indent; an existing tail that
// already does so is left alone, so blank lines survive. Otherwise the tail
// becomes inline.
func setTail(extra *hujson.Extra, multiline bool, indent, inline, nl string) {
	end := commentEnd(*extra)
	head, tail := (*extra)[:end], (*extra)[end:]
	var next []byte
	if multiline {
		if line, ok := lastLine(*extra); ok && line == indent && endsWithBreak((*extra)[:len(*extra)-len(line)], nl) {
			return
		}
		next = append(bytes.Clone(head), lineBreak(head, tail, nl)...)
		next = append(next, indent...)
	} else {
		if string(tail) == inline {
			return
		}
		next = append(bytes.Clone(head), inline...)
	}
	*extra = next
}

// lineBreak keeps the newline that a line comment already ends with, or the
// newlines of the old tail (so a blank line stays), or adds one.
func lineBreak(head, tail []byte, nl string) []byte {
	if n := bytes.Count(tail, []byte("\n")); n > 0 {
		return bytes.Repeat([]byte(nl), n)
	}
	if bytes.HasSuffix(head, []byte("\n")) {
		return nil
	}
	return []byte(nl)
}

// endsWithBreak reports whether b ends with nl. hujson can leave a bare
// "\n" where a CRLF file had "\r\n".
func endsWithBreak(b []byte, nl string) bool {
	return bytes.HasSuffix(b, []byte(nl))
}

// lastLine returns the text after the last newline in extra. Because a line
// comment ends with its newline, that text is whitespace.
func lastLine(extra []byte) (string, bool) {
	nl := bytes.LastIndexByte(extra, '\n')
	if nl < 0 {
		return "", false
	}
	return string(extra[nl+1:]), true
}

// commentEnd is the offset just past the last comment in extra (0 if none).
func commentEnd(extra []byte) int {
	end := 0
	for n := 0; n < len(extra); {
		if isSpace(extra[n]) {
			n++
			continue
		}
		size := commentLen(extra[n:])
		if size == 0 {
			return len(extra)
		}
		n += size
		end = n
	}
	return end
}

// indentComments indents comment lines that start at column 0. hujson
// writes a moved value's leading comments right after a line break, without
// the indentation they had.
func indentComments(extra *hujson.Extra, indent string) {
	b := []byte(*extra)
	var out []byte
	last := 0
	for _, start := range commentStarts(b) {
		if start > 0 && b[start-1] == '\n' {
			out = append(out, b[last:start]...)
			out = append(out, indent...)
			last = start
		}
	}
	if out != nil {
		*extra = append(out, b[last:]...)
	}
}

// undoDoubledCRLF removes the line break that hujson doubles when it puts a
// moved child's same-line comment in front of site, the text that was at
// the child's new place. hujson drops the comment's "\n" when site starts
// with "\n", but not when site starts with "\r\n". This mirrors that case:
// the comment's line break goes and site's own line break stays.
func undoDoubledCRLF(extra *hujson.Extra, site []byte) {
	cur := []byte(*extra)
	if len(cur) <= len(site) || !bytes.HasSuffix(cur, site) || !bytes.HasPrefix(site, []byte("\r\n")) {
		return
	}
	moved := cur[:len(cur)-len(site)]
	if !bytes.HasSuffix(moved, []byte("\n")) || !hasComment(moved) {
		return
	}
	moved = bytes.TrimSuffix(moved[:len(moved)-1], []byte("\r"))
	*extra = append(bytes.Clone(moved), site...)
}

// restoreGap puts back the blank lines that hujson drops when it removes a
// child. The removed child's leftover comments (a comment on the previous
// child's line) are joined to the text that followed the child, and that
// text loses its leading whitespace. before is that text as it was before
// the remove. When the joined text ends with a comment block of before and
// has fewer line breaks in front of that block than before had, the old
// whitespace is restored. Only whitespace changes.
func restoreGap(extra *hujson.Extra, before []byte) {
	cur := []byte(*extra)
	for _, start := range commentStarts(before) {
		rest := before[start:]
		if !bytes.HasSuffix(cur, rest) {
			continue
		}
		at := len(cur) - len(rest)
		curWS := cur[wsRunStart(cur, at):at]
		oldWS := before[wsRunStart(before, start):start]
		if bytes.Count(oldWS, []byte("\n")) > bytes.Count(curWS, []byte("\n")) {
			next := append(bytes.Clone(cur[:at-len(curWS)]), oldWS...)
			*extra = append(next, rest...)
		}
		return
	}
}

// wsRunStart is the start of the whitespace run that ends at end.
func wsRunStart(b []byte, end int) int {
	for end > 0 && isSpace(b[end-1]) {
		end--
	}
	return end
}

func isSpace(c byte) bool {
	return c == ' ' || c == '\t' || c == '\r' || c == '\n'
}

// commentStarts lists the offsets where comments start in extra.
func commentStarts(extra []byte) []int {
	var starts []int
	for n := 0; n < len(extra); {
		if isSpace(extra[n]) {
			n++
			continue
		}
		size := commentLen(extra[n:])
		if size == 0 {
			return starts
		}
		starts = append(starts, n)
		n += size
	}
	return starts
}

// commentLen is the length of the comment at the start of b, including a
// line comment's newline, or 0 when b does not start with a comment. An
// unterminated comment runs to the end.
func commentLen(b []byte) int {
	switch {
	case bytes.HasPrefix(b, []byte("//")):
		if i := bytes.IndexByte(b, '\n'); i >= 0 {
			return i + 1
		}
		return len(b)
	case bytes.HasPrefix(b, []byte("/*")):
		if i := bytes.Index(b[2:], []byte("*/")); i >= 0 {
			return i + 4
		}
		return len(b)
	}
	return 0
}

func hasComment(extra []byte) bool {
	return commentEnd(extra) > 0
}

// indentUnit is the indentation of the root object's first member on its
// own line, or two spaces.
func indentUnit(tree hujson.Value) string {
	if obj, ok := tree.Value.(*hujson.Object); ok {
		for _, m := range obj.Members {
			if line, ok := lastLine(m.Name.BeforeExtra); ok && line != "" {
				return line
			}
		}
	}
	return "  "
}

func splitPointer(p string) (parent, last string) {
	i := strings.LastIndexByte(p, '/')
	if i < 0 {
		return "", p
	}
	return p[:i], p[i+1:]
}

// marshalValue encodes an inserted value: indented below prefix when its
// parent is multiline, compact otherwise. HTML characters are not escaped.
func marshalValue(v any, prefix string, f format, multiline bool) ([]byte, error) {
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	if multiline {
		enc.SetIndent(prefix, f.unit)
	}
	if err := enc.Encode(v); err != nil {
		return nil, err
	}
	out := bytes.TrimSuffix(buf.Bytes(), []byte("\n"))
	// Encoded strings escape their newlines, so every newline is layout.
	return bytes.ReplaceAll(out, []byte("\n"), []byte(f.nl)), nil
}

// marshalPatch builds a one-op patch. The value is spliced in as text so its
// whitespace reaches the document; hujson keeps whitespace inside a value.
func marshalPatch(op map[string]any, value []byte) ([]byte, error) {
	head, err := json.Marshal(op)
	if err != nil {
		return nil, err
	}
	if value == nil {
		return append(append([]byte("["), head...), ']'), nil
	}
	if len(head) < 2 || head[len(head)-1] != '}' {
		return nil, errors.New("unexpected patch encoding")
	}
	out := append([]byte("["), head[:len(head)-1]...)
	out = append(out, `,"value":`...)
	out = append(out, value...)
	return append(out, "}]"...), nil
}
