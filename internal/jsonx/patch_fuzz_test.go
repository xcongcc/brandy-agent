package jsonx

import (
	"fmt"
	"math/rand"
	"os"
	"strconv"
	"strings"
	"testing"
)

// randomDoc writes a JSONC document whose "list" array (or "obj" object)
// holds the given ids. Each entry may have a comment directly above it
// (// l<id>) and one on its line (// t<id>); section comments (// s<n>) are
// separated by blank lines. Line breaks are LF, CRLF, or a random mix. It
// returns the text and every comment it wrote.
func randomDoc(r *rand.Rand, ids []int, object bool, breaks lineBreaks) (string, []string) {
	var b strings.Builder
	var comments []string
	open, close := "[", "]"
	if object {
		open, close = "{", "}"
	}
	b.WriteString("{\n  // head\n  \"x\": " + open + "\n")
	comments = append(comments, "// head")
	section := 0
	for i, id := range ids {
		if r.Intn(4) == 0 {
			section++
			c := "// s" + strconv.Itoa(section)
			comments = append(comments, c)
			b.WriteString("\n    " + c + "\n\n")
		}
		if r.Intn(3) == 0 {
			c := "// l" + strconv.Itoa(id)
			comments = append(comments, c)
			b.WriteString("    " + c + "\n")
		}
		if object {
			fmt.Fprintf(&b, "    \"k%d\": %d", id, id)
		} else {
			fmt.Fprintf(&b, "    {\"id\": \"%d\"}", id)
		}
		if i < len(ids)-1 || r.Intn(2) == 0 {
			b.WriteString(",")
		}
		if r.Intn(3) == 0 {
			c := "// t" + strconv.Itoa(id)
			comments = append(comments, c)
			b.WriteString(" " + c)
		}
		b.WriteString("\n")
	}
	if r.Intn(3) == 0 {
		comments = append(comments, "// end")
		b.WriteString("\n    // end\n")
	}
	b.WriteString("  " + close + "\n}\n")
	text := b.String()
	switch breaks {
	case crlfBreaks:
		text = strings.ReplaceAll(text, "\n", "\r\n")
	case mixedBreaks:
		var b strings.Builder
		for _, c := range text {
			if c == '\n' && r.Intn(2) == 0 {
				b.WriteByte('\r')
			}
			b.WriteRune(c)
		}
		text = b.String()
	}
	return text, comments
}

func TestApplyPatchKeepsOtherComments(t *testing.T) {
	cases := 2000
	if n, err := strconv.Atoi(os.Getenv("JSONX_FUZZ_CASES")); err == nil {
		cases = n
	}
	seed := int64(40)
	if n, err := strconv.ParseInt(os.Getenv("JSONX_FUZZ_SEED"), 10, 64); err == nil {
		seed = n
	}
	r := rand.New(rand.NewSource(seed))
	for n := range cases {
		object, breaks := r.Intn(2) == 0, lineBreaks(r.Intn(3))
		count := 1 + r.Intn(6)
		ids := make([]int, count)
		for i := range ids {
			ids[i] = i + 1
		}
		before, comments := randomDoc(r, ids, object, breaks)
		var kept []int
		for _, id := range ids {
			if r.Intn(2) == 0 {
				kept = append(kept, id)
			}
		}
		if !object && r.Intn(3) == 0 {
			r.Shuffle(len(kept), func(i, j int) { kept[i], kept[j] = kept[j], kept[i] })
		}
		if r.Intn(3) == 0 {
			at := r.Intn(len(kept) + 1)
			if object {
				at = len(kept)
			}
			kept = append(kept[:at], append([]int{100}, kept[at:]...)...)
		}
		var target string
		if object {
			parts := make([]string, len(kept))
			for i, id := range kept {
				parts[i] = fmt.Sprintf(`"k%d": %d`, id, id)
			}
			target = `{"x": {` + strings.Join(parts, ", ") + `}}`
		} else {
			parts := make([]string, len(kept))
			for i, id := range kept {
				parts[i] = fmt.Sprintf(`{"id": "%d"}`, id)
			}
			target = `{"x": [` + strings.Join(parts, ", ") + `]}`
		}
		out, err := ApplyPatch([]byte(before), Patch(decode(t, before), decode(t, target)))
		if err != nil {
			t.Fatalf("case %d: %v\n%s", n, err, before)
		}
		got := string(out)
		if !equalJSON(t, got, target) {
			t.Fatalf("case %d: result does not decode to the target\n%s\n->\n%s", n, before, got)
		}
		keep := map[string]bool{}
		for _, id := range kept {
			keep[strconv.Itoa(id)] = true
		}
		for _, c := range comments {
			owner := strings.TrimLeft(c[3:], "lt")
			removable := (c[3] == 'l' || c[3] == 't') && !keep[owner]
			if !removable && !strings.Contains(got, c+"\n") && !strings.Contains(got, c+"\r\n") {
				t.Fatalf("case %d: %q lost\n%s\n->\n%s", n, c, before, got)
			}
		}
		for _, line := range strings.Split(got, "\n") {
			if strings.HasPrefix(line, "//") {
				t.Fatalf("case %d: comment lost its indentation\n%s\n->\n%s", n, before, got)
			}
		}
		if blankLines(got) > blankLines(before) {
			t.Fatalf("case %d: new blank line\n%q\n->\n%q", n, before, got)
		}
		if breaks == crlfBreaks && strings.Contains(strings.ReplaceAll(got, "\r\n", ""), "\n") {
			t.Fatalf("case %d: bare LF in a CRLF file\n%q", n, got)
		}
	}
}

type lineBreaks int

const (
	lfBreaks lineBreaks = iota
	crlfBreaks
	mixedBreaks
)

func equalJSON(t *testing.T, a, b string) bool {
	t.Helper()
	return fmt.Sprint(decode(t, a)) == fmt.Sprint(decode(t, b))
}

// blankLines counts lines that hold only whitespace.
func blankLines(text string) int {
	n := 0
	for _, line := range strings.Split(strings.ReplaceAll(text, "\r\n", "\n"), "\n") {
		if strings.TrimSpace(line) == "" {
			n++
		}
	}
	return n
}
