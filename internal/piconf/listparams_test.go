package piconf

import (
	"bytes"
	"encoding/json"
	"net/http"
	"reflect"
	"strings"
	"testing"
)

func decodeItem(t *testing.T, text string) map[string]any {
	t.Helper()
	var item map[string]any
	decoder := json.NewDecoder(strings.NewReader(text))
	decoder.UseNumber()
	if err := decoder.Decode(&item); err != nil {
		t.Fatalf("decode %s: %v", text, err)
	}
	return item
}

func TestDeclaredParams(t *testing.T) {
	issue := func(field, source, code, value string) ParamIssue {
		return ParamIssue{Field: field, Source: source, Code: code, Value: value}
	}
	cases := []struct {
		name      string
		item      string
		cw, mt    int
		reasoning bool
		issues    []ParamIssue
	}{
		{"OpenAI declares nothing", `{"id":"gpt-4o","object":"model","created":1715367049,"owned_by":"system"}`, 0, 0, false, nil},
		{
			"OpenRouter with a null max_completion_tokens",
			`{"id":"anthropic/claude-sonnet-4.5","context_length":1000000,
			  "top_provider":{"context_length":1000000,"max_completion_tokens":null,"is_moderated":false},
			  "supported_parameters":["max_tokens","reasoning","include_reasoning","tools"]}`,
			1000000, 0, true, nil,
		},
		{
			"OpenRouter with a declared output",
			`{"id":"openai/gpt-5","context_length":400000,"top_provider":{"context_length":400000,"max_completion_tokens":128000},
			  "supported_parameters":["max_tokens","tools"]}`,
			400000, 128000, false, nil,
		},
		{"OpenRouter context only from top_provider", `{"id":"x","top_provider":{"context_length":32768}}`, 32768, 0, false, nil},
		{"Groq", `{"id":"llama-3.3-70b-versatile","context_window":131072,"max_completion_tokens":32768,"active":true}`, 131072, 32768, false, nil},
		{"vLLM", `{"id":"Qwen/Qwen3-8B","object":"model","max_model_len":32768}`, 32768, 0, false, nil},
		{"max_context_length and max_output_tokens", `{"id":"m","max_context_length":65536,"max_output_tokens":8192}`, 65536, 8192, false, nil},
		{
			"Anthropic with capabilities",
			`{"type":"model","id":"claude-opus-4-1","display_name":"Claude Opus 4.1","max_input_tokens":200000,"max_tokens":32000,
			  "capabilities":{"batch":{"supported":true},"thinking":{"supported":true,"types":{"enabled":{"supported":true}}}}}`,
			200000, 32000, true, nil,
		},
		{
			"Anthropic thinking not supported",
			`{"id":"claude-3-haiku","max_input_tokens":200000,"max_tokens":4096,"capabilities":{"thinking":{"supported":false}}}`,
			200000, 4096, false, nil,
		},
		{"capabilities.reasoning true", `{"id":"m","capabilities":{"reasoning":true}}`, 0, 0, true, nil},
		{"capabilities list", `{"id":"m","capabilities":["completion","tools","thinking"]}`, 0, 0, true, nil},
		{"capabilities list without reasoning", `{"id":"m","capabilities":["completion"]}`, 0, 0, false, nil},
		{"reasoning true", `{"id":"m","reasoning":true}`, 0, 0, true, nil},
		{"reasoning false wins over supported_parameters", `{"id":"m","reasoning":false,"supported_parameters":["reasoning"]}`, 0, 0, false, nil},
		{"null means not declared", `{"id":"m","context_length":null,"max_tokens":null,"reasoning":null,"capabilities":null}`, 0, 0, false, nil},
		{"null falls through to the next name", `{"id":"m","context_length":null,"context_window":8192}`, 8192, 0, false, nil},
		{"whole-number float and exponent", `{"id":"m","context_length":128000.0,"max_tokens":1.6e4}`, 128000, 16000, false, nil},
		{"equal limits are accepted", `{"id":"m","context_length":8192,"max_tokens":8192}`, 8192, 8192, false, nil},
		{
			"a string is not a number",
			`{"id":"m","context_length":"128000","max_tokens":"sk-should-not-leak"}`, 0, 0, false,
			[]ParamIssue{issue(FieldContextWindow, "context_length", IssueNotNumber, ""), issue(FieldMaxTokens, "max_tokens", IssueNotNumber, "")},
		},
		{
			"booleans and objects are not numbers",
			`{"id":"m","context_length":true,"max_tokens":{"value":1}}`, 0, 0, false,
			[]ParamIssue{issue(FieldContextWindow, "context_length", IssueNotNumber, ""), issue(FieldMaxTokens, "max_tokens", IssueNotNumber, "")},
		},
		{
			"zero and negative",
			`{"id":"m","context_length":0,"max_tokens":-1}`, 0, 0, false,
			[]ParamIssue{issue(FieldContextWindow, "context_length", IssueNotPositive, "0"), issue(FieldMaxTokens, "max_tokens", IssueNotPositive, "-1")},
		},
		{
			"fraction",
			`{"id":"m","context_length":128000.5}`, 0, 0, false,
			[]ParamIssue{issue(FieldContextWindow, "context_length", IssueNotInteger, "128000.5")},
		},
		{
			"huge values",
			`{"id":"m","context_length":1e400,"max_tokens":100000001}`, 0, 0, false,
			[]ParamIssue{issue(FieldContextWindow, "context_length", IssueTooLarge, "1e400"), issue(FieldMaxTokens, "max_tokens", IssueTooLarge, "100000001")},
		},
		{
			"long number text is dropped",
			`{"id":"m","context_length":` + strings.Repeat("9", 60) + `}`, 0, 0, false,
			[]ParamIssue{issue(FieldContextWindow, "context_length", IssueTooLarge, "")},
		},
		{
			"an invalid first name is not replaced by a later one",
			`{"id":"m","context_length":-5,"top_provider":{"context_length":4096}}`, 0, 0, false,
			[]ParamIssue{issue(FieldContextWindow, "context_length", IssueNotPositive, "-5")},
		},
		{
			"output above the context is not prefilled",
			`{"id":"m","context_length":8192,"top_provider":{"max_completion_tokens":16384}}`, 8192, 0, false,
			[]ParamIssue{issue(FieldMaxTokens, "top_provider.max_completion_tokens", IssueExceedsContext, "16384")},
		},
		{
			"top_provider that is not an object",
			`{"id":"m","top_provider":"openai"}`, 0, 0, false,
			[]ParamIssue{issue(FieldContextWindow, "top_provider", IssueBadShape, ""), issue(FieldMaxTokens, "top_provider", IssueBadShape, "")},
		},
		{
			"reasoning of the wrong type",
			`{"id":"m","reasoning":"yes"}`, 0, 0, false,
			[]ParamIssue{issue(FieldReasoning, "reasoning", IssueNotBoolean, "")},
		},
		{
			"capabilities.thinking of the wrong type",
			`{"id":"m","capabilities":{"thinking":{"supported":"yes"}}}`, 0, 0, false,
			[]ParamIssue{issue(FieldReasoning, "capabilities.thinking", IssueNotBoolean, "")},
		},
		{
			"capabilities of the wrong type",
			`{"id":"m","context_length":4096,"capabilities":42}`, 4096, 0, false,
			[]ParamIssue{issue(FieldReasoning, "capabilities", IssueBadShape, "")},
		},
		{
			"supported_parameters of the wrong type",
			`{"id":"m","supported_parameters":"reasoning"}`, 0, 0, false,
			[]ParamIssue{issue(FieldReasoning, "supported_parameters", IssueBadShape, "")},
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			cw, mt, reasoning, issues := declaredParams(decodeItem(t, tc.item))
			if cw != tc.cw || mt != tc.mt || reasoning != tc.reasoning || !reflect.DeepEqual(issues, tc.issues) {
				t.Fatalf("got cw=%d mt=%d reasoning=%v issues=%+v\nwant cw=%d mt=%d reasoning=%v issues=%+v",
					cw, mt, reasoning, issues, tc.cw, tc.mt, tc.reasoning, tc.issues)
			}
		})
	}
}

func TestDeclaredInput(t *testing.T) {
	cases := []struct {
		name string
		item string
		want []string
	}{
		{"no declaration", `{"id":"m"}`, nil},
		{"modalities input", `{"modalities":{"input":["text","image"]}}`, []string{"text", "image"}},
		{"modalities input text only", `{"modalities":{"input":["text"]}}`, []string{"text"}},
		{"unknown values are dropped", `{"modalities":{"input":["audio","image","image"]}}`, []string{"image"}},
		{"malformed modalities falls through", `{"modalities":"vision","supports_vision":true}`, []string{"text", "image"}},
		{"architecture input modalities", `{"architecture":{"input_modalities":["text","image"]}}`, []string{"text", "image"}},
		{"modalities wins over architecture", `{"modalities":{"input":["text"]},"architecture":{"input_modalities":["text","image"]}}`, []string{"text"}},
		{"a list without image is final", `{"modalities":{"input":["audio"]},"supports_vision":true}`, nil},
		{"an empty list is final", `{"modalities":{"input":[]},"supports_vision":true}`, nil},
		{"a text list is final", `{"modalities":{"input":["text"]},"supports_vision":true}`, []string{"text"}},
		{"supports vision", `{"supports_vision":true}`, []string{"text", "image"}},
		{"supports vision false", `{"supports_vision":false}`, nil},
		{"supports vision of the wrong type", `{"supports_vision":"yes"}`, nil},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := declaredInput(decodeItem(t, tc.item)); !reflect.DeepEqual(got, tc.want) {
				t.Fatalf("declaredInput = %v, want %v", got, tc.want)
			}
		})
	}
}

func TestListModelsCarriesDeclaredParams(t *testing.T) {
	setupList(t)
	srv := newRecorder(t, func(w http.ResponseWriter, r *http.Request) {
		jsonReply(w, 200, `{"data":[
			{"id":"declared","context_length":200000,"top_provider":{"max_completion_tokens":64000},"supported_parameters":["reasoning"]},
			{"id":"vision","modalities":{"input":["text","image"]},"supports_vision":true},
			{"id":"invalid","context_length":"lots","capabilities":7},
			{"id":"plain"}]}`)
	})
	got := listNow(t, ListModelsRequest{Create: true, API: "openai-completions", BaseURL: srv.URL})
	want := []ListedModel{
		{ID: "declared", ContextWindow: 200000, MaxTokens: 64000, Reasoning: true},
		{ID: "invalid", Issues: []ParamIssue{
			{Field: FieldContextWindow, Source: "context_length", Code: IssueNotNumber},
			{Field: FieldReasoning, Source: "capabilities", Code: IssueBadShape},
		}},
		{ID: "plain"},
		{ID: "vision", Input: []string{"text", "image"}},
	}
	if got.Problem != "" || !reflect.DeepEqual(got.Models, want) {
		t.Fatalf("models = %+v", got.Models)
	}
	data, _ := json.Marshal(got)
	if bytes.Contains(data, []byte("lots")) {
		t.Fatalf("provider text reached the result: %s", data)
	}
}

func TestListModelsAnthropicCarriesDeclaredParams(t *testing.T) {
	setupList(t)
	srv := newRecorder(t, func(w http.ResponseWriter, r *http.Request) {
		jsonReply(w, 200, `{"data":[{"type":"model","id":"claude-opus-4-1","display_name":"Claude Opus 4.1",
			"max_input_tokens":200000,"max_tokens":32000,"capabilities":{"thinking":{"supported":true}}}],"has_more":false}`)
	})
	got := listNow(t, ListModelsRequest{Create: true, API: "anthropic-messages", BaseURL: srv.URL, APIKey: "k"})
	want := []ListedModel{{ID: "claude-opus-4-1", Name: "Claude Opus 4.1", ContextWindow: 200000, MaxTokens: 32000, Reasoning: true}}
	if got.Problem != "" || !reflect.DeepEqual(got.Models, want) {
		t.Fatalf("models = %+v", got.Models)
	}
}

// An all-digit key echoed as a number must not reach the page as an issue
// value; the issue stays, without its value.
func TestListModelsDropsIssueValuesThatEchoSecrets(t *testing.T) {
	setupList(t)
	key := "98765432109876543210"
	srv := newRecorder(t, func(w http.ResponseWriter, r *http.Request) {
		echoed := strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer ")
		jsonReply(w, 200, `{"data":[{"id":"m","context_length":`+echoed+`,"max_tokens":-`+echoed+`}]}`)
	})
	got := listNow(t, ListModelsRequest{Create: true, API: "openai-completions", BaseURL: srv.URL, APIKey: key})
	want := []ParamIssue{
		{Field: FieldContextWindow, Source: "context_length", Code: IssueTooLarge},
		{Field: FieldMaxTokens, Source: "max_tokens", Code: IssueNotPositive},
	}
	if len(got.Models) != 1 || !reflect.DeepEqual(got.Models[0].Issues, want) {
		t.Fatalf("models = %+v", got.Models)
	}
	data, _ := json.Marshal(got)
	if bytes.Contains(data, []byte(key)) {
		t.Fatalf("key reached the result: %s", data)
	}
}

// A key longer than an issue value can hold must not reach the page cut
// short either: the value is dropped, not truncated.
func TestListModelsDropsLongIssueValuesThatEchoSecrets(t *testing.T) {
	setupList(t)
	key := "1234567890123456789012345678901234567890"
	srv := newRecorder(t, func(w http.ResponseWriter, r *http.Request) {
		echoed := strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer ")
		jsonReply(w, 200, `{"data":[{"id":"m","context_length":`+echoed+`}]}`)
	})
	got := listNow(t, ListModelsRequest{Create: true, API: "openai-completions", BaseURL: srv.URL, APIKey: key})
	want := []ParamIssue{{Field: FieldContextWindow, Source: "context_length", Code: IssueTooLarge}}
	if len(got.Models) != 1 || !reflect.DeepEqual(got.Models[0].Issues, want) {
		t.Fatalf("models = %+v", got.Models)
	}
	data, _ := json.Marshal(got)
	if bytes.Contains(data, []byte(key[:16])) {
		t.Fatalf("part of the key reached the result: %s", data)
	}
}
