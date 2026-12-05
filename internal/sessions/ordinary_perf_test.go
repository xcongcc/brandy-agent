package sessions

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
)

func ordinaryFixture(t testing.TB, turns, scale int) string {
	t.Helper()
	path := filepath.Join(t.TempDir(), "ordinary.jsonl")
	f, err := os.Create(path)
	if err != nil {
		t.Fatal(err)
	}
	enc := json.NewEncoder(f)
	emit := func(v any) {
		if err := enc.Encode(v); err != nil {
			t.Fatal(err)
		}
	}
	emit(map[string]any{"type": "session", "version": 3, "id": "synthetic", "cwd": "/synthetic"})
	parent := ""
	seq := 0
	add := func(role string, content any, callID string) {
		seq++
		id := fmt.Sprintf("e%06d", seq)
		emit(map[string]any{"type": "message", "id": id, "parentId": parent, "message": map[string]any{"role": role, "content": content, "toolCallId": callID}})
		parent = id
	}
	text := func(s string, n int) any {
		return []any{map[string]any{"type": "text", "text": strings.Repeat(s, n*scale)}}
	}
	for i := 0; i < turns; i++ {
		call := fmt.Sprintf("call%d", i)
		add("user", text("Please summarize the sample. ", 4), "")
		add("assistant", []any{map[string]any{"type": "text", "text": "I'll inspect the sample."}, map[string]any{"type": "toolCall", "id": call, "name": "read", "arguments": map[string]string{"path": "sample.txt"}}}, "")
		add("toolResult", text("Synthetic sample row with ordinary words. ", 32), call)
		add("assistant", text("Here is the summary of the sample. ", 12), "")
	}
	if err := f.Close(); err != nil {
		t.Fatal(err)
	}
	return path
}

func TestOrdinaryPageDigest(t *testing.T) {
	for _, tc := range []struct {
		scale  int
		digest string
	}{
		{1, "81f1ec174659eb1f2f885f804f87de28433e39cfb25dd8e18738f492eaa58b82"},
		{8, "7b590c95901a1f1c6858b5818253a4e02b6dcb8197bd2562110b2a384ddfbfee"},
	} {
		t.Run(fmt.Sprintf("scale%d", tc.scale), func(t *testing.T) {
			checkOrdinaryPageDigest(t, tc.scale, tc.digest)
		})
	}
}

func checkOrdinaryPageDigest(t *testing.T, scale int, want string) {
	t.Helper()
	path := ordinaryFixture(t, 650, scale)
	tr, err := Read(context.Background(), path)
	if err != nil {
		t.Fatal(err)
	}
	tr.Path = ""
	h := sha256.New()
	enc := json.NewEncoder(h)
	if err := enc.Encode(tr); err != nil {
		t.Fatal(err)
	}
	n := len(tr.Entries)
	for c := tr.Earlier; c != nil; {
		p, err := ReadEarlier(context.Background(), path, *c)
		if err != nil {
			t.Fatal(err)
		}
		if err := enc.Encode(p); err != nil {
			t.Fatal(err)
		}
		n += len(p.Entries)
		c = p.Earlier
	}
	if n != 2600 {
		t.Fatal(n)
	}
	if got := fmt.Sprintf("%x", h.Sum(nil)); got != want {
		t.Fatalf("pages digest = %s, want %s", got, want)
	}
}

// A walk for an earlier page has no metadata to collect. Compare otherwise
// identical visits instead of imposing an allocation budget tied to Go's
// compiler or encoding/json implementation.
func TestEarlierPageSkipsTodoDecoding(t *testing.T) {
	re := rawEntry{Type: "message", ID: "e1", Raw: json.RawMessage(`{"type":"message","id":"e1","message":{"role":"user","content":"Ordinary synthetic text"}}`)}
	visit := func(extras bool) []Entry {
		w := walk{limits: pageLimits, extras: extras}
		w.visit(re, 0, int64(len(re.Raw))+1)
		return w.entries()
	}
	if !reflect.DeepEqual(visit(false), visit(true)) {
		t.Fatal("earlier-page display differs from initial-page display")
	}
	earlier := testing.AllocsPerRun(100, func() { visit(false) })
	initial := testing.AllocsPerRun(100, func() { visit(true) })
	t.Logf("allocations per visit: earlier=%g initial=%g", earlier, initial)
	if earlier >= initial {
		t.Fatalf("earlier-page visit did not skip metadata decoding: earlier=%g initial=%g", earlier, initial)
	}
}

// Compare the production visit with separate display and tracking decodes of
// the same ordinary user message. No dependency is open in either walk.
func TestEarlierPageReusesMessageDecode(t *testing.T) {
	re := rawEntry{Type: "message", ID: "e1", Raw: json.RawMessage(`{"type":"message","id":"e1","message":{"role":"user","content":"Ordinary synthetic text","toolCallId":""}}`)}
	visit := func() []Entry {
		w := walk{limits: pageLimits}
		w.visit(re, 0, int64(len(re.Raw))+1)
		return w.entries()
	}
	separate := func() []Entry {
		w := walk{limits: pageLimits}
		entry, ok := displayEntry(re)
		if !ok {
			return nil
		}
		var msg struct {
			Role       string          `json:"role"`
			ToolCallID string          `json:"toolCallId"`
			Content    json.RawMessage `json:"content"`
		}
		if json.Unmarshal(entry.Message, &msg) != nil || msg.Role != "user" {
			return nil
		}
		w.page = append(w.page, entry)
		return w.entries()
	}
	if !reflect.DeepEqual(visit(), separate()) {
		t.Fatal("shared decode changed the displayed message")
	}
	shared := testing.AllocsPerRun(100, func() { visit() })
	independent := testing.AllocsPerRun(100, func() { separate() })
	t.Logf("allocations per visit: shared=%g separate=%g", shared, independent)
	if shared >= independent {
		t.Fatalf("shared message decoding did not reduce allocations: shared=%g separate=%g", shared, independent)
	}
}

func TestEarlierPageLegacyMessageDisplay(t *testing.T) {
	// Older records may retain a numeric call ID on a user message. The
	// message is displayed normally, but cannot settle an open dependency.
	result := rawEntry{Type: "message", ID: "e2", Raw: json.RawMessage(`{"type":"message","id":"e2","message":{"role":"toolResult","toolCallId":"call1","content":"Sample result"}}`)}
	legacy := rawEntry{Type: "message", ID: "e1", Raw: json.RawMessage(`{"type":"message","id":"e1","message":{"role":"user","toolCallId":1,"content":"Sample request"}}`)}
	w := walk{limits: limits{entries: 1, bytes: 4096}}
	w.visit(result, 100, int64(len(result.Raw))+1)
	w.visit(legacy, 0, int64(len(legacy.Raw))+1)
	entries := w.entries()
	if len(entries) != 2 || entries[0].ID != legacy.ID || entries[0].Role != "user" || string(entries[0].Message) != `{"role":"user","toolCallId":1,"content":"Sample request"}` {
		t.Fatalf("legacy message display changed: %+v", entries)
	}
	if !reflect.DeepEqual(w.needed, map[string]bool{"call1": true}) {
		t.Fatalf("legacy message changed open dependencies: %v", w.needed)
	}
}

var ordinaryPageSink Page

func BenchmarkOrdinaryEarlier(b *testing.B) {
	for _, scale := range []int{1, 8} {
		b.Run(fmt.Sprintf("scale%d", scale), func(b *testing.B) {
			path := ordinaryFixture(b, 650, scale)
			tr, err := Read(b.Context(), path)
			if err != nil || tr.Earlier == nil {
				b.Fatalf("initial page: %v", err)
			}
			c := *tr.Earlier
			b.ReportAllocs()
			b.ResetTimer()
			for i := 0; i < b.N; i++ {
				p, err := ReadEarlier(b.Context(), path, c)
				if err != nil || len(p.Entries) == 0 {
					b.Fatalf("earlier page: %v", err)
				}
				ordinaryPageSink = p
			}
		})
	}
}
