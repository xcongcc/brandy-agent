package companions

import (
	"bytes"
	"errors"
	"flag"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

var update = flag.Bool("update", false, "rewrite the edit golden files")

// The split corpus is shared with the bridge test (bridge.test.ts): X.md
// splits to the prompt in X.body, or gives no prompt when X.none exists.
func TestSplitCorpusMatchesTheBridge(t *testing.T) {
	files, err := filepath.Glob(filepath.Join("testdata", "split", "*.md"))
	if err != nil || len(files) == 0 {
		t.Fatalf("no corpus: %v", err)
	}
	for _, path := range files {
		name := strings.TrimSuffix(filepath.Base(path), ".md")
		t.Run(name, func(t *testing.T) {
			data, err := os.ReadFile(path)
			if err != nil {
				t.Fatal(err)
			}
			got, ok := splitPrompt(data)
			want, err := os.ReadFile(strings.TrimSuffix(path, ".md") + ".body")
			if errors.Is(err, os.ErrNotExist) {
				if _, err := os.Stat(strings.TrimSuffix(path, ".md") + ".none"); err != nil {
					t.Fatalf("missing .body or .none: %v", err)
				}
				if ok {
					t.Fatalf("expected no prompt, got %q", got)
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			if !ok || got != string(want) {
				t.Fatalf("prompt = %q (%v), want %q", got, ok, want)
			}
		})
	}
}

// splitPrompt is what the bridge injects: the split body when the file has
// frontmatter and a body within the limits.
func splitPrompt(data []byte) (string, bool) {
	_, body, ok := Split(data)
	if !ok || body == "" || len([]rune(body)) > MaxPrompt {
		return "", false
	}
	return body, true
}

func TestPromptLimitCountsCodePoints(t *testing.T) {
	// U+1F600 is one code point, two UTF-16 units, and four bytes.
	at := Create("a", "", strings.Repeat("\U0001F600", MaxPrompt))
	if def, err := Parse(at); err != nil || len([]rune(def.Prompt)) != MaxPrompt {
		t.Fatalf("a prompt of %d astral characters must be valid: %v", MaxPrompt, err)
	}
	over := Create("a", "", strings.Repeat("\U0001F600", MaxPrompt+1))
	if _, err := Parse(over); code(err) != CodePromptTooLong {
		t.Fatalf("one more must be too long, got %v", err)
	}
}

func code(err error) string {
	var p *Problem
	if errors.As(err, &p) {
		return p.Code
	}
	return ""
}

func TestParseValidatesTheFrontmatter(t *testing.T) {
	for _, tc := range []struct {
		name, src, code string
	}{
		{"valid", "---\nname: a\ndescription: d\nmodel: m\ntools: [read]\n---\nbody", ""},
		{"no description", "---\nname: a\n---\nbody", ""},
		{"quoted yes", "---\nname: \"yes\"\n---\nbody", ""},
		{"plain yes is a string in YAML 1.2", "---\nname: yes\n---\nbody", ""},
		{"plain date reads as a string in pi", "---\nname: 2001-12-14\n---\nbody", ""},
		{"folded name", "---\nname: >-\n  long\n  name\n---\nbody", ""},
		{"flow mapping", "---\n{name: a, description: d}\n---\nbody", ""},
		{"int name", "---\nname: 12\n---\nbody", CodeNameNotString},
		{"bool name", "---\nname: true\n---\nbody", CodeNameNotString},
		{"list name", "---\nname: [a]\n---\nbody", CodeNameNotString},
		{"null name", "---\nname:\n---\nbody", CodeNameMissing},
		{"blank name", "---\nname: '  '\n---\nbody", CodeNameMissing},
		{"no name", "---\ndescription: d\n---\nbody", CodeNameMissing},
		{"empty frontmatter", "---\n---\nbody", CodeNameMissing},
		{"comment-only frontmatter", "---\n# x\n---\nbody", CodeNameMissing},
		{"long name", "---\nname: " + strings.Repeat("n", MaxName+1) + "\n---\nbody", CodeNameTooLong},
		{"null description", "---\nname: a\ndescription:\n---\nbody", CodeDescriptionNotString},
		{"int description", "---\nname: a\ndescription: 3\n---\nbody", CodeDescriptionNotString},
		{"long description", "---\nname: a\ndescription: " + strings.Repeat("d", MaxDescription+1) + "\n---\nbody", CodeDescriptionTooLong},
		{"list", "---\n- a\n---\nbody", CodeNotMapping},
		{"scalar", "---\nhello\n---\nbody", CodeNotMapping},
		{"bad yaml", "---\nname: [a\n---\nbody", CodeYAML},
		{"repeated key", "---\nname: a\nname: b\n---\nbody", CodeYAML},
		{"no frontmatter", "body", CodeMissingFrontmatter},
		{"empty body", "---\nname: a\n---\n \n", CodePromptEmpty},
		{"invalid UTF-8", "---\nname: a\n---\n\xff", CodeInvalidUTF8},
		{"too large", "---\nname: a\n---\n" + strings.Repeat("x", MaxFileBytes), CodeTooLarge},
	} {
		t.Run(tc.name, func(t *testing.T) {
			_, err := Parse([]byte(tc.src))
			if code(err) != tc.code || (tc.code == "" && err != nil) {
				t.Fatalf("Parse = %v, want code %q", err, tc.code)
			}
		})
	}
	def, err := Parse([]byte("---\nname: a\nmodel: m\ntools: read, grep\n---\nbody"))
	if err != nil || !def.HasModel || !def.HasTools {
		t.Fatalf("model and tools must be reported: %+v %v", def, err)
	}
}

func TestCreateReadsBack(t *testing.T) {
	for _, tc := range []struct{ name, description, prompt string }{
		{"Reviewer", "", "Review."},
		{"yes", "no", "Multi\nline\n\nprompt"},
		{"代码审查", "审查: 代码 # 不是注释", "你是审查者。"},
		{"  spaced", "a\nb", "x"},
		{"--- dashes", "---", "---\nnot a closer"},
	} {
		data := Create(tc.name, tc.description, tc.prompt)
		def, err := Parse(data)
		if err != nil || def.Name != tc.name || def.Description != tc.description || def.Prompt != tc.prompt {
			t.Fatalf("Create(%q) = %q reads back %+v, %v", tc.name, data, def, err)
		}
		if !bytes.Contains(data, []byte("\ndescription:")) {
			t.Fatalf("description must always be written: %q", data)
		}
	}
}

type editCase struct{ name, description, prompt string }

var editCases = map[string]editCase{
	"all-fields":           {"Code reviewer", "Reviews diffs, then tests.", "You review code.\nPoint out regressions and missing tests."},
	"crlf":                 {"Code reviewer", "Reviews diffs, then tests.", "You review code.\nPoint out regressions and missing tests."},
	"bom":                  {"Code reviewer", "Reviews diffs, then tests.", "You review code.\nPoint out regressions and missing tests."},
	"insert-description":   {"lint", "", "Lint it."},
	"indented-comment":     {"Helper", "new: value", "Help more."},
	"block-scalar-comment": {"Single", "d", "Body"},
	"quoted-name":          {"it's", "changed", "Body"},
}

// The golden files show exactly which bytes an edit changes. Run the test
// with -update to rewrite them after a deliberate change, then review the
// diff.
func TestEditGoldenFiles(t *testing.T) {
	for name, tc := range editCases {
		t.Run(name, func(t *testing.T) {
			in := filepath.Join("testdata", "edit", name+".in.md")
			orig, err := os.ReadFile(in)
			if err != nil {
				t.Fatal(err)
			}
			got, err := Edit(orig, tc.name, tc.description, tc.prompt)
			if err != nil {
				t.Fatal(err)
			}
			golden := filepath.Join("testdata", "edit", name+".out.md")
			if *update {
				if err := os.WriteFile(golden, got, 0o644); err != nil {
					t.Fatal(err)
				}
			}
			want, err := os.ReadFile(golden)
			if err != nil {
				t.Fatal(err)
			}
			if !bytes.Equal(got, want) {
				t.Fatalf("edit of %s:\n%s\nwant:\n%s", name, got, want)
			}
			// Editing to the same values again changes nothing.
			again, err := Edit(got, tc.name, tc.description, tc.prompt)
			if err != nil || !bytes.Equal(again, got) {
				t.Fatalf("a second edit changed the file: %v\n%s", err, again)
			}
		})
	}
}

func TestEditKeepsLineEndingsAndBOM(t *testing.T) {
	orig, err := os.ReadFile(filepath.Join("testdata", "edit", "crlf.in.md"))
	if err != nil {
		t.Fatal(err)
	}
	got, err := Edit(orig, "x", "y", "z\nw")
	if err != nil {
		t.Fatal(err)
	}
	if bytes.Count(got, []byte("\n")) != bytes.Count(got, []byte("\r\n")) {
		t.Fatalf("CRLF file got LF lines: %q", got)
	}
	bom, err := os.ReadFile(filepath.Join("testdata", "edit", "bom.in.md"))
	if err != nil {
		t.Fatal(err)
	}
	got, err = Edit(bom, "x", "y", "z")
	if err != nil || !bytes.HasPrefix(got, []byte("\xEF\xBB\xBF---\n")) {
		t.Fatalf("the byte order mark must stay: %q %v", got, err)
	}
}

func TestEditUnchangedValuesKeepEveryByte(t *testing.T) {
	orig, err := os.ReadFile(filepath.Join("testdata", "edit", "all-fields.in.md"))
	if err != nil {
		t.Fatal(err)
	}
	def, err := Parse(orig)
	if err != nil {
		t.Fatal(err)
	}
	got, err := Edit(orig, def.Name, def.Description, def.Prompt)
	if err != nil || !bytes.Equal(got, orig) {
		t.Fatalf("an edit without changes rewrote the file: %v\n%s", err, got)
	}
}

func TestEditRefusesLayoutsItCannotKeep(t *testing.T) {
	for _, tc := range []struct{ name, src string }{
		{"flow mapping", "---\n{name: a, description: d}\n---\nbody\n"},
		{"indented mapping", "---\n  name: a\n  description: d\n---\nbody\n"},
		{"mixed line endings", "---\r\nname: a\n---\r\nbody\r\n"},
		{"closer with text", "---\nname: a\n--- x\nbody\n"},
		{"opening with text", "--- x\nname: a\n---\nbody\n"},
		{"no closer", "---\nname: a\nbody\n"},
		{"no name", "---\ndescription: d\n---\nbody\n"},
		{"anchored name used elsewhere", "---\nname: &n a\nalias: *n\n---\nbody\n"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			orig := []byte(tc.src)
			before := bytes.Clone(orig)
			_, err := Edit(orig, "b", "e", "new body")
			var ee *EditError
			if !errors.As(err, &ee) || !strings.Contains(err.Error(), "edit it by hand") {
				t.Fatalf("Edit = %v, want a refusal", err)
			}
			if !bytes.Equal(orig, before) {
				t.Fatal("a refused edit changed its input")
			}
		})
	}
}

func TestEditRefusesToDropAComment(t *testing.T) {
	// A plain scalar continued on the next line, then a comment that the
	// line editor could only keep by guessing: refused, never dropped.
	src := []byte("---\nname: first\n  second\n  # note\ndescription: d\n---\nbody\n")
	if _, err := Parse(src); err != nil {
		t.Fatal(err)
	}
	got, err := Edit(src, "other", "d", "body")
	if err != nil {
		var ee *EditError
		if !errors.As(err, &ee) {
			t.Fatalf("unexpected error %v", err)
		}
		return
	}
	if !bytes.Contains(got, []byte("  # note\n")) {
		t.Fatalf("the comment was dropped:\n%s", got)
	}
}
