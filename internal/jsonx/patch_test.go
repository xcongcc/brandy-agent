package jsonx

import (
	"bytes"
	"encoding/json"
	"reflect"
	"testing"
)

func decode(t *testing.T, text string) any {
	t.Helper()
	clean, _ := StripJSONC([]byte(text))
	dec := json.NewDecoder(bytes.NewReader(clean))
	dec.UseNumber()
	var v any
	if err := dec.Decode(&v); err != nil {
		t.Fatal(err)
	}
	return v
}

func TestPatchOps(t *testing.T) {
	cases := []struct {
		name     string
		old, new string
		want     []Op
	}{
		{"no-op", `{"a": 1e3, "b": [1, 2], "c": {"d": null}}`, `{"a": 1e3, "b": [1, 2], "c": {"d": null}}`, nil},
		{"object add and remove", `{"a": 1, "b": 2}`, `{"b": 2, "c": {"x": true}}`, []Op{
			{Op: "remove", Path: "/a"},
			{Op: "add", Path: "/c", Value: map[string]any{"x": true}},
		}},
		{"recurse and replace", `{"o": {"s": "x", "n": 1}}`, `{"o": {"s": "y", "n": 1}}`, []Op{
			{Op: "replace", Path: "/o/s", Value: "y"},
		}},
		{"number text", `{"n": 1e3}`, `{"n": 1000}`, []Op{{Op: "replace", Path: "/n", Value: json.Number("1000")}}},
		{"pointer escaping", `{"a/b": {"c~d": 1}}`, `{"a/b": {"c~d": 2}}`, []Op{
			{Op: "replace", Path: "/a~1b/c~0d", Value: json.Number("2")},
		}},
		{"id remove", `[{"id": "a"}, {"id": "b"}, {"id": "c"}]`, `[{"id": "b"}]`, []Op{
			{Op: "remove", Path: "/2"},
			{Op: "remove", Path: "/0"},
		}},
		{"id insert", `[{"id": "a"}]`, `[{"id": "z"}, {"id": "a"}]`, []Op{
			{Op: "add", Path: "/0", Value: map[string]any{"id": "z"}},
		}},
		{"id move", `[{"id": "a"}, {"id": "b"}, {"id": "c", "v": 1}]`, `[{"id": "c", "v": 2}, {"id": "a"}, {"id": "b"}]`, []Op{
			{Op: "move", From: "/2", Path: "/0"},
			{Op: "replace", Path: "/0/v", Value: json.Number("2")},
		}},
		{"plain array", `[1, 2, 3]`, `[1, 5]`, []Op{
			{Op: "replace", Path: "/1", Value: json.Number("5")},
			{Op: "remove", Path: "/2"},
		}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got := Patch(decode(t, tc.old), decode(t, tc.new))
			if !reflect.DeepEqual(got, tc.want) {
				t.Fatalf("ops = %#v, want %#v", got, tc.want)
			}
		})
	}
}

// edit applies the ops that turn before's value into after's value to before
// and checks the exact result.
func edit(t *testing.T, before, after, want string) {
	t.Helper()
	ops := Patch(decode(t, before), decode(t, after))
	got, err := ApplyPatch([]byte(before), ops)
	if err != nil {
		t.Fatal(err)
	}
	if string(got) != want {
		t.Fatalf("got:\n%s\nwant:\n%s\n(%q)", got, want, got)
	}
	if !reflect.DeepEqual(decode(t, string(got)), decode(t, after)) {
		t.Fatalf("result does not decode to the target: %s", got)
	}
}

func TestModelsInsertAtIndexZero(t *testing.T) {
	before := `{
  "models": [
    // first
    {"id": "a"},
    {"id": "b"}
  ]
}
`
	edit(t, before, `{"models": [{"id": "z"}, {"id": "a"}, {"id": "b"}]}`, `{
  "models": [
    {
      "id": "z"
    },
    // first
    {"id": "a"},
    {"id": "b"}
  ]
}
`)
}

func TestApplyPatchLayout(t *testing.T) {
	t.Run("append without trailing comma", func(t *testing.T) {
		edit(t, "{\n  \"list\": [\n    1,\n    2\n  ]\n}\n", `{"list": [1, 2, 3]}`,
			"{\n  \"list\": [\n    1,\n    2,\n    3\n  ]\n}\n")
	})
	t.Run("inline parent", func(t *testing.T) {
		edit(t, `{"a": {"x": 1}}`, `{"a": {"x": 1, "y": {"k": "v"}}}`, `{"a": {"x": 1, "y": {"k":"v"}}}`)
	})
	t.Run("tab indentation", func(t *testing.T) {
		edit(t, "{\n\t\"a\": 1\n}\n", `{"a": 1, "b": [true]}`, "{\n\t\"a\": 1,\n\t\"b\": [\n\t\ttrue\n\t]\n}\n")
	})
	t.Run("remove last after a trailing comment", func(t *testing.T) {
		// The previous element's comment stays on its line; the closing
		// bracket keeps its indentation.
		edit(t, "{\n  \"list\": [\n    1, // one\n    2\n  ]\n}\n", `{"list": [1]}`,
			"{\n  \"list\": [\n    1 // one\n  ]\n}\n")
	})
	t.Run("remove the only member", func(t *testing.T) {
		edit(t, "{\n  \"o\": {\n    \"a\": 1\n  }\n}\n", `{"o": {}}`, "{\n  \"o\": {}\n}\n")
	})
	t.Run("special characters", func(t *testing.T) {
		edit(t, "{}\n", `{"a/b~": "<&>"}`, "{\n  \"a/b~\": \"<&>\"\n}\n")
	})
}

func TestApplyPatchStartsEmptyInputFromObject(t *testing.T) {
	for _, data := range []string{"", " \n"} {
		got, err := ApplyPatch([]byte(data), []Op{{Op: "add", Path: "/a", Value: json.Number("1")}})
		if err != nil {
			t.Fatal(err)
		}
		if string(got) != "{\n  \"a\": 1\n}\n" {
			t.Fatalf("%q: got %q", data, got)
		}
	}
}

func TestApplyPatchKeepsSectionCommentWhenNeighboursGo(t *testing.T) {
	t.Run("array", func(t *testing.T) {
		before := "{\n  \"models\": [\n    {\"id\": \"a\"}, // note a\n    {\"id\": \"b\"}, // note b\n\n    // section: slow models\n\n    {\"id\": \"c\"}\n  ]\n}\n"
		edit(t, before, `{"models": [{"id": "c"}]}`,
			"{\n  \"models\": [\n\n    // section: slow models\n\n    {\"id\": \"c\"}\n  ]\n}\n")
	})
	t.Run("object members, removed first to last", func(t *testing.T) {
		before := "{\n  \"api\": \"x\", // note api\n  \"name\": \"Lab\", // note name\n\n  // section\n\n  \"url\": \"u\"\n}\n"
		edit(t, before, `{"url": "u"}`, "{\n\n  // section\n\n  \"url\": \"u\"\n}\n")
	})
	t.Run("object members, removed last to first", func(t *testing.T) {
		before := "{\n  \"name\": \"Lab\", // note name\n  \"headers\": {}, // note headers\n\n  // section\n\n  \"url\": \"u\"\n}\n"
		edit(t, before, `{"url": "u"}`, "{\n\n  // section\n\n  \"url\": \"u\"\n}\n")
	})
	t.Run("before the closing bracket", func(t *testing.T) {
		before := "[\n  1, // one\n  2, // two\n  3 // three\n\n  // end\n]\n"
		edit(t, before, `[1]`, "[\n  1 // one\n\n  // end\n]\n")
	})
}

func TestApplyPatchKeepsCRLF(t *testing.T) {
	before := "{\r\n  // note\r\n  \"models\": [\r\n    {\"id\": \"a\"}\r\n  ]\r\n}\r\n"
	edit(t, before, `{"models": [{"id": "a"}, {"id": "b", "n": 1}], "x": {}}`,
		"{\r\n  // note\r\n  \"models\": [\r\n    {\"id\": \"a\"},\r\n    {\r\n      \"id\": \"b\",\r\n      \"n\": 1\r\n    }\r\n  ],\r\n  \"x\": {}\r\n}\r\n")
}

func TestApplyPatchMoveInCRLFAddsNoBlankLine(t *testing.T) {
	before := "{\r\n  \"m\": [\r\n    {\"id\": \"a\"},\r\n    // b note\r\n    {\"id\": \"b\"},\r\n    {\"id\": \"c\"} // c note\r\n  ]\r\n}\r\n"
	edit(t, before, `{"m": [{"id": "a"}, {"id": "c"}, {"id": "b"}]}`,
		"{\r\n  \"m\": [\r\n    {\"id\": \"a\"},\r\n    {\"id\": \"c\"}, // c note\r\n    // b note\r\n    {\"id\": \"b\"}\r\n  ]\r\n}\r\n")
}
