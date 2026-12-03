package sessions

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestListCompanionMarkerDecodeBudget(t *testing.T) {
	dir, cwd := companionMarkerFixture(t)
	const companion = "176bf29c-1ddf-4ed2-afc9-2ff46b2d6535"
	const ordinary = `{"type":"message","message":{"role":"toolResult","content":"\u001b[32m\u4fee\u590d\ud83d\ude80"}}` + "\n"
	const literal = `{"type":"message","message":{"role":"toolResult","content":"\\u0061 in source"}}` + "\n"
	writeMarkerFixture(t, dir, cwd, "ordinary", strings.Repeat(ordinary+literal, 150))
	writeMarkerFixture(t, dir, cwd, "companion", fmt.Sprintf(`{"type":"custom","customType":"brandy-\u0061gent:companion","data":{"id":%q}}`, companion)+"\n")

	decode := decodeCompanionMarker
	t.Cleanup(func() { decodeCompanionMarker = decode })
	var calls int
	decodeCompanionMarker = func(line []byte) (string, bool) {
		calls++
		return decode(line)
	}
	rows, err := List(cwd, 150)
	if err != nil || len(rows) != 2 {
		t.Fatalf("List returned %d rows, error: %v", len(rows), err)
	}
	if calls != 1 {
		t.Fatalf("full marker decodes = %d, want 1", calls)
	}
	for _, row := range rows {
		want := ""
		if row.ID == "companion" {
			want = companion
		}
		if row.CompanionID != want {
			t.Errorf("row %q companion = %q, want %q", row.ID, row.CompanionID, want)
		}
	}
}

func TestListEscapedCompanionMarkerPreservesJSONSemantics(t *testing.T) {
	dir, cwd := companionMarkerFixture(t)
	const id = "176bf29c-1ddf-4ed2-afc9-2ff46b2d6535"
	const first = `{"type":"custom","customType":"brandy-agent:companion","data":{"id":"` + id + `"}}` + "\n"
	const escapedType = `"br\u0061ndy\u002dagent\u003Acompanion"`
	const validData = `"data":{"\u0069d":"` + id + `"}`
	cases := []struct{ row, log, want string }{
		{"escaped", `{"\u0074ype":"custo\u006d","custom\u0054ype":` + escapedType + `,` + validData + `}`, id},
		{"duplicate-last-matches", first + `{"type":"message","\u0074ype":"custom","customType":` + escapedType + `,"data":null}`, ""},
		{"duplicate-last-does-not-match", first + `{"\u0074ype":"custom","type":"message","customType":` + escapedType + `,"data":null}`, id},
		{"duplicate-custom-type-last-matches", first + `{"type":"custom","customType":"other","custom\u0054ype":` + escapedType + `,"data":{"id":0}}`, ""},
		{"wrong-case", first + `{"Type":"custom","customType":` + escapedType + `,"data":null}`, id},
		{"malformed", first + `{"type":"custom","customType":` + escapedType + `,"data":null`, id},
		{"quoted-in-message", first + `{"type":"message","message":{"content":"{\"customType\":\"br\u0061ndy-agent:companion\"}"}}`, id},
	}
	want := make(map[string]string, len(cases))
	for _, tc := range cases {
		writeMarkerFixture(t, dir, cwd, tc.row, tc.log+"\n")
		want[tc.row] = tc.want
	}
	rows, err := List(cwd, 150)
	if err != nil || len(rows) != len(cases) {
		t.Fatalf("List returned %d rows, error: %v", len(rows), err)
	}
	for _, row := range rows {
		if id, ok := want[row.ID]; !ok || row.CompanionID != id {
			t.Errorf("row %q companion = %q, want %q (row known: %t)", row.ID, row.CompanionID, id, ok)
		}
	}
}

func companionMarkerFixture(t *testing.T) (dir, cwd string) {
	t.Helper()
	base, cwd := t.TempDir(), t.TempDir()
	t.Setenv("PI_CODING_AGENT_SESSION_DIR", base)
	dir = filepath.Join(base, EncodeWorkspace(cwd))
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	return dir, cwd
}

func writeMarkerFixture(t *testing.T, dir, cwd, row, log string) {
	t.Helper()
	header, err := json.Marshal(map[string]any{"type": "session", "version": 3, "id": row, "timestamp": "2026-01-01T00:00:00Z", "cwd": cwd})
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, row+".jsonl"), []byte(string(header)+"\n"+log), 0o600); err != nil {
		t.Fatal(err)
	}
}
