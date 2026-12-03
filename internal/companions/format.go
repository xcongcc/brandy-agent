// Package companions stores brandy companions as Markdown agent files in the
// format pi's agent extensions read: YAML frontmatter with name, description,
// model, and tools, and the role prompt as the body. brandy keeps its own
// data (the stable UUID and the avatar) in an index next to the files.
package companions

import (
	"bytes"
	"fmt"
	"reflect"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"

	yaml "go.yaml.in/yaml/v3"
)

// Limits shared with the bridge (internal/bridge/bridge.ts).
const (
	MaxName        = 80
	MaxDescription = 1000
	MaxPrompt      = 16000
	MaxFileBytes   = 256 << 10
)

// Reason codes for a companion file that cannot be used. The page maps them
// to messages and shows an unknown code as is.
const (
	CodeUnreadable           = "unreadable"
	CodeTooLarge             = "too-large"
	CodeInvalidUTF8          = "invalid-utf8"
	CodeMissingFrontmatter   = "missing-frontmatter"
	CodeYAML                 = "yaml"
	CodeNotMapping           = "not-mapping"
	CodeNameMissing          = "name-missing"
	CodeNameNotString        = "name-not-string"
	CodeNameTooLong          = "name-too-long"
	CodeDescriptionNotString = "description-not-string"
	CodeDescriptionTooLong   = "description-too-long"
	CodePromptEmpty          = "prompt-empty"
	CodePromptTooLong        = "prompt-too-long"
	CodeDuplicateName        = "duplicate-name"
)

// Problem is why a companion file cannot be used.
type Problem struct {
	Code   string
	Detail string
}

func (p *Problem) Error() string {
	if p.Detail == "" {
		return p.Code
	}
	return p.Code + ": " + p.Detail
}

func problem(code, detail string) error { return &Problem{Code: code, Detail: detail} }

// Def is what brandy reads from a companion file.
type Def struct {
	Name        string
	Description string
	Prompt      string
	// HasModel and HasTools report keys that brandy keeps but does not apply.
	HasModel bool
	HasTools bool
}

// Split applies pi's frontmatter rule (extractFrontmatter in
// pi-coding-agent's utils/frontmatter.js): drop a leading byte order mark,
// turn CRLF and CR into LF, require the text to start with "---", and end the
// YAML at the first "\n---" after offset 3. The body is the rest after those
// four characters, trimmed as JavaScript's String.prototype.trim does. ok is
// false when the text has no frontmatter.
func Split(data []byte) (frontmatter, body string, ok bool) {
	s := strings.TrimPrefix(string(data), "\uFEFF")
	s = strings.ReplaceAll(s, "\r\n", "\n")
	s = strings.ReplaceAll(s, "\r", "\n")
	if !strings.HasPrefix(s, "---") {
		return "", "", false
	}
	end := strings.Index(s[3:], "\n---")
	if end < 0 {
		return "", "", false
	}
	end += 3
	if end > 4 {
		frontmatter = s[4:end]
	}
	return frontmatter, jsTrim(s[end+4:]), true
}

// jsTrim trims what JavaScript's trim removes: WhiteSpace (tab, vertical
// tab, form feed, U+FEFF, and space separators) and LineTerminator (LF, CR,
// U+2028, U+2029). Unlike strings.TrimSpace it removes U+FEFF and keeps
// U+0085.
func jsTrim(s string) string {
	return strings.TrimFunc(s, func(r rune) bool {
		switch r {
		case '\t', '\n', '\v', '\f', '\r', '\uFEFF', '\u2028', '\u2029':
			return true
		}
		return unicode.Is(unicode.Zs, r)
	})
}

// Parse reads and validates a companion file.
func Parse(data []byte) (Def, error) {
	if len(data) > MaxFileBytes {
		return Def{}, problem(CodeTooLarge, "")
	}
	if !utf8.Valid(data) {
		return Def{}, problem(CodeInvalidUTF8, "")
	}
	fm, body, ok := Split(data)
	if !ok {
		return Def{}, problem(CodeMissingFrontmatter, "")
	}
	root, err := parseFrontmatter(fm)
	if err != nil {
		return Def{}, err
	}
	if root == nil {
		// pi reads empty frontmatter as {}.
		return Def{}, problem(CodeNameMissing, "")
	}
	var def Def
	name := lookup(root, "name")
	switch {
	case name == nil || name.Tag == "!!null":
		return Def{}, problem(CodeNameMissing, "")
	case !isString(name):
		return Def{}, problem(CodeNameNotString, name.Tag)
	case strings.TrimSpace(name.Value) == "":
		return Def{}, problem(CodeNameMissing, "")
	case utf8.RuneCountInString(name.Value) > MaxName:
		return Def{}, problem(CodeNameTooLong, "")
	}
	def.Name = name.Value
	if desc := lookup(root, "description"); desc != nil {
		if !isString(desc) {
			return Def{}, problem(CodeDescriptionNotString, desc.Tag)
		}
		if utf8.RuneCountInString(desc.Value) > MaxDescription {
			return Def{}, problem(CodeDescriptionTooLong, "")
		}
		def.Description = desc.Value
	}
	def.HasModel = lookup(root, "model") != nil
	def.HasTools = lookup(root, "tools") != nil
	if body == "" {
		return Def{}, problem(CodePromptEmpty, "")
	}
	if utf8.RuneCountInString(body) > MaxPrompt {
		return Def{}, problem(CodePromptTooLong, "")
	}
	def.Prompt = body
	return def, nil
}

// parseFrontmatter returns the top-level mapping, or nil for a document with
// no content. Duplicate keys are an error, as in the JavaScript yaml package.
func parseFrontmatter(fm string) (*yaml.Node, error) {
	var doc yaml.Node
	if err := yaml.Unmarshal([]byte(fm), &doc); err != nil {
		return nil, problem(CodeYAML, err.Error())
	}
	if doc.Kind == 0 || len(doc.Content) == 0 {
		return nil, nil
	}
	root := doc.Content[0]
	if root.Kind == yaml.AliasNode {
		root = root.Alias
	}
	if root.Kind == yaml.ScalarNode && root.Tag == "!!null" {
		return nil, nil
	}
	if root.Kind != yaml.MappingNode {
		return nil, problem(CodeNotMapping, "")
	}
	seen := map[string]bool{}
	for i := 0; i+1 < len(root.Content); i += 2 {
		key := root.Content[i].Value
		if seen[key] {
			return nil, problem(CodeYAML, fmt.Sprintf("key %q is repeated", key))
		}
		seen[key] = true
	}
	return root, nil
}

// lookup returns the value of a top-level key, following an alias.
func lookup(root *yaml.Node, key string) *yaml.Node {
	_, v := lookupPair(root, key)
	return v
}

func lookupPair(root *yaml.Node, key string) (k, v *yaml.Node) {
	for i := 0; i+1 < len(root.Content); i += 2 {
		k := root.Content[i]
		if k.Kind == yaml.ScalarNode && k.Value == key {
			v := root.Content[i+1]
			if v.Kind == yaml.AliasNode && v.Alias != nil {
				v = v.Alias
			}
			return k, v
		}
	}
	return nil, nil
}

// isString reports a scalar that pi's YAML parser (YAML 1.2 core schema)
// reads as a string. A plain date is a timestamp in YAML 1.1 only.
func isString(n *yaml.Node) bool {
	if n.Kind != yaml.ScalarNode {
		return false
	}
	return n.Tag == "!!str" || (n.Tag == "!!timestamp" && n.Style == 0)
}

// Create returns a new companion file. description is always written, even
// when empty, because pi's subagent extension skips files without it.
func Create(name, description, prompt string) []byte {
	var b bytes.Buffer
	b.WriteString("---\n")
	b.WriteString(encodeField("name", name))
	b.WriteString(encodeField("description", description))
	b.WriteString("---\n")
	b.WriteString(prompt)
	b.WriteString("\n")
	return b.Bytes()
}

// encodeField returns "key: value\n" in YAML, quoted or as a block scalar
// when the value needs it.
func encodeField(key, value string) string {
	var b bytes.Buffer
	enc := yaml.NewEncoder(&b)
	enc.SetIndent(2)
	// Encoding a map of strings cannot fail.
	_ = enc.Encode(map[string]string{key: value})
	_ = enc.Close()
	return b.String()
}

// EditError is a change that the line editor could not make without
// touching other parts of the file.
type EditError struct{ Reason string }

func (e *EditError) Error() string {
	return "edit companion file: " + e.Reason + "; edit it by hand"
}

func refuse(reason string) error { return &EditError{Reason: reason} }

// Edit changes the name, description, and prompt of a companion file and
// keeps every other byte: unknown keys, comments, blank lines, model, tools,
// a byte order mark, and CRLF line endings. Only the lines of the name and
// description values and the body change. When description has no key, it
// is inserted after name. The result must read back with the new values and
// every other key unchanged, and the frontmatter's comment lines must be the
// same; otherwise Edit returns an EditError and the caller writes nothing.
func Edit(orig []byte, name, description, prompt string) ([]byte, error) {
	text := string(orig)
	bom := strings.HasPrefix(text, "\uFEFF")
	text = strings.TrimPrefix(text, "\uFEFF")
	crlf := strings.Contains(text, "\r\n")
	if crlf {
		n := strings.Count(text, "\r\n")
		if strings.Count(text, "\n") != n || strings.Count(text, "\r") != n {
			return nil, refuse("the file mixes line endings")
		}
		text = strings.ReplaceAll(text, "\r\n", "\n")
	} else if strings.Contains(text, "\r") {
		return nil, refuse("the file uses CR line endings")
	}
	if !strings.HasPrefix(text, "---\n") {
		return nil, refuse("the first line is not ---")
	}
	end := strings.Index(text[3:], "\n---")
	if end < 0 {
		return nil, refuse("the frontmatter has no closing ---")
	}
	end += 3
	rest := text[end+4:]
	if rest != "" && !strings.HasPrefix(rest, "\n") {
		return nil, refuse("the closing line is not ---")
	}
	fm := text[4 : end+1]
	newFM, err := editFrontmatter(fm, name, description)
	if err != nil {
		return nil, err
	}
	body := rest
	if jsTrim(rest) != prompt {
		body = "\n" + prompt + "\n"
	}
	out := "---\n" + newFM + "---" + body
	if crlf {
		out = strings.ReplaceAll(out, "\n", "\r\n")
	}
	if bom {
		out = "\uFEFF" + out
	}
	result := []byte(out)
	if err := verifyEdit(fm, newFM, result, name, description, prompt); err != nil {
		return nil, err
	}
	return result, nil
}

// span is a half-open range of frontmatter lines holding one key and value.
type span struct {
	start, end int
	block      bool
}

func editFrontmatter(fm, name, description string) (string, error) {
	lines := splitLines(fm)
	var doc yaml.Node
	if err := yaml.Unmarshal([]byte(fm), &doc); err != nil {
		return "", refuse("the frontmatter is not valid YAML")
	}
	if len(doc.Content) == 0 || doc.Content[0].Kind != yaml.MappingNode {
		return "", refuse("the frontmatter is not a mapping")
	}
	root := doc.Content[0]
	if root.Style&yaml.FlowStyle != 0 {
		return "", refuse("the frontmatter is a flow mapping")
	}
	for i := 0; i+1 < len(root.Content); i += 2 {
		if root.Content[i].Column != 1 {
			return "", refuse("a top-level key is indented")
		}
	}
	nameKey, nameVal := lookupPair(root, "name")
	if nameKey == nil {
		return "", refuse("the file has no name")
	}
	nameSpan := valueSpan(lines, root, nameKey, nameVal)
	type change struct {
		at   span
		text string
	}
	var changes []change
	if !isString(nameVal) || nameVal.Value != name {
		changes = append(changes, change{nameSpan, withComment(encodeField("name", name), comment(nameKey, nameVal))})
	}
	descKey, descVal := lookupPair(root, "description")
	if descKey == nil {
		changes = append(changes, change{span{start: nameSpan.end, end: nameSpan.end}, encodeField("description", description)})
	} else if !isString(descVal) || descVal.Value != description {
		changes = append(changes, change{valueSpan(lines, root, descKey, descVal), withComment(encodeField("description", description), comment(descKey, descVal))})
	}
	// Apply from the bottom so earlier line numbers stay valid.
	if len(changes) == 2 && changes[0].at.start < changes[1].at.start {
		changes[0], changes[1] = changes[1], changes[0]
	}
	for _, c := range changes {
		repl := splitLines(c.text)
		next := append([]string{}, lines[:c.at.start]...)
		next = append(next, repl...)
		lines = append(next, lines[c.at.end:]...)
	}
	return strings.Join(lines, ""), nil
}

// splitLines splits s into lines that keep their "\n".
func splitLines(s string) []string {
	lines := strings.SplitAfter(s, "\n")
	if len(lines) > 0 && lines[len(lines)-1] == "" {
		lines = lines[:len(lines)-1]
	}
	return lines
}

// valueSpan finds the lines of a top-level key and its value: the key line,
// then the lines the value continues on. A block scalar takes the following
// blank lines and lines indented at least as far as its first content line;
// any other value takes the following indented lines that are not comments.
// Trailing blank lines stay outside the span.
func valueSpan(lines []string, root *yaml.Node, key, val *yaml.Node) span {
	start := key.Line - 1
	limit := len(lines)
	for i := 0; i+1 < len(root.Content); i += 2 {
		if l := root.Content[i].Line - 1; l > start && l < limit {
			limit = l
		}
	}
	block := val != nil && val.Kind == yaml.ScalarNode && val.Style&(yaml.LiteralStyle|yaml.FoldedStyle) != 0
	end := start + 1
	contentIndent := -1
	for end < limit {
		line := strings.TrimRight(lines[end], "\n")
		trimmed := strings.TrimLeft(line, " \t")
		indent := len(line) - len(trimmed)
		if block {
			if trimmed == "" {
				end++
				continue
			}
			if contentIndent < 0 {
				contentIndent = indent
			}
			if indent == 0 || indent < contentIndent {
				break
			}
			end++
			continue
		}
		if indent == 0 || trimmed == "" || strings.HasPrefix(trimmed, "#") {
			break
		}
		end++
	}
	for end > start+1 && strings.TrimSpace(lines[end-1]) == "" {
		end--
	}
	return span{start: start, end: end, block: block}
}

// comment returns the same-line comment of a key or its value.
func comment(key, val *yaml.Node) string {
	if val != nil && val.LineComment != "" {
		return val.LineComment
	}
	return key.LineComment
}

// withComment appends a same-line comment to the first line of an encoded
// field.
func withComment(field, comment string) string {
	if comment == "" {
		return field
	}
	first, rest, _ := strings.Cut(field, "\n")
	return first + " " + comment + "\n" + rest
}

// verifyEdit reads the edited file back. The new values must come back, the
// other keys must decode to the same values, and the comment lines outside
// block scalar values must be the same.
func verifyEdit(oldFM, newFM string, result []byte, name, description, prompt string) error {
	def, err := Parse(result)
	if err != nil {
		return refuse("the result does not read back (" + err.Error() + ")")
	}
	if def.Name != name || def.Description != description || def.Prompt != prompt {
		return refuse("the result reads back with other values")
	}
	var before, after map[string]any
	if yaml.Unmarshal([]byte(oldFM), &before) != nil || yaml.Unmarshal([]byte(newFM), &after) != nil {
		return refuse("the frontmatter does not decode")
	}
	for _, m := range []map[string]any{before, after} {
		delete(m, "name")
		delete(m, "description")
	}
	if !reflect.DeepEqual(before, after) {
		return refuse("other keys would change")
	}
	if !slices.Equal(commentLines(oldFM), commentLines(newFM)) {
		return refuse("comments would change")
	}
	return nil
}

// commentLines returns the frontmatter's full-line comments, leaving out the
// content of the name and description block scalars.
func commentLines(fm string) []string {
	lines := splitLines(fm)
	skip := map[int]bool{}
	var doc yaml.Node
	if yaml.Unmarshal([]byte(fm), &doc) == nil && len(doc.Content) > 0 && doc.Content[0].Kind == yaml.MappingNode {
		root := doc.Content[0]
		for _, key := range []string{"name", "description"} {
			if k, v := lookupPair(root, key); k != nil {
				if s := valueSpan(lines, root, k, v); s.block {
					for i := s.start + 1; i < s.end; i++ {
						skip[i] = true
					}
				}
			}
		}
	}
	var out []string
	for i, line := range lines {
		if !skip[i] && strings.HasPrefix(strings.TrimLeft(line, " \t"), "#") {
			out = append(out, line)
		}
	}
	return out
}
