package piconf

import (
	"encoding/json"
	"errors"
	"math/big"
	"slices"
	"strconv"
	"strings"
)

// maxDeclaredTokens is the largest context window or output limit taken from
// a model list. Real models declare at most a few million tokens; a larger
// number is a gateway error or a placeholder, so it is flagged, not used.
const maxDeclaredTokens = 100_000_000

// maxIssueValue bounds ParamIssue.Value, the JSON number text of a value. A
// longer text is dropped, not cut: a cut copy of an echoed key would no longer
// contain the whole key, so addModel's secret check would miss it.
const maxIssueValue = 32

// Codes of ParamIssue. The page maps each to a message.
const (
	IssueNotNumber      = "not_number"
	IssueNotPositive    = "not_positive"
	IssueNotInteger     = "not_integer"
	IssueTooLarge       = "too_large"
	IssueNotBoolean     = "not_boolean"
	IssueBadShape       = "bad_shape"
	IssueExceedsContext = "exceeds_context"
)

// Fields of ParamIssue.
const (
	FieldContextWindow = "contextWindow"
	FieldMaxTokens     = "maxTokens"
	FieldReasoning     = "reasoning"
)

// ParamIssue says why a declared parameter was not used. Source is a key path
// from the fixed tables in this file, never a key the provider chose; Value is the
// JSON number text of a numeric value and empty otherwise, so no provider text
// reaches the page through it.
type ParamIssue struct {
	Field  string `json:"field"`
	Source string `json:"source"`
	Code   string `json:"code"`
	Value  string `json:"value,omitempty"`
}

// Key paths of the declared parameters, in precedence order: the first path
// that is present and not null is the declaration, valid or not. A later path
// never replaces an invalid earlier one.
var (
	contextPaths = [][]string{
		{"context_length"},
		{"context_window"},
		{"max_context_length"},
		{"max_model_len"},
		{"max_input_tokens"},
		{"top_provider", "context_length"},
	}
	outputPaths = [][]string{
		{"max_output_tokens"},
		{"max_completion_tokens"},
		{"top_provider", "max_completion_tokens"},
		{"max_tokens"},
	}
	// supported_parameters entries that declare reasoning (OpenRouter).
	reasoningParameters = []string{"reasoning", "reasoning_effort", "include_reasoning"}
	// Entries of a capabilities list that declare reasoning (Ollama-style).
	reasoningCapabilities = []string{"reasoning", "thinking"}
)

// declaredParams reads the context window, output limit, and reasoning flag a
// model-list item declares. An undeclared parameter is zero or false with no
// issue; an invalid one is zero or false with an issue. It never fails: a
// value of any shape gives at most an issue.
func declaredParams(item map[string]any) (contextWindow, maxTokens int, reasoning bool, issues []ParamIssue) {
	contextWindow, issue := declaredTokens(item, FieldContextWindow, contextPaths)
	if issue != nil {
		issues = append(issues, *issue)
	}
	maxTokens, issue = declaredTokens(item, FieldMaxTokens, outputPaths)
	if issue != nil {
		issues = append(issues, *issue)
	}
	if contextWindow > 0 && maxTokens > contextWindow {
		issues = append(issues, ParamIssue{
			Field: FieldMaxTokens, Source: issueSource(item, outputPaths),
			Code: IssueExceedsContext, Value: strconv.Itoa(maxTokens),
		})
		maxTokens = 0
	}
	reasoning, issue = declaredReasoning(item)
	if issue != nil {
		issues = append(issues, *issue)
	}
	return contextWindow, maxTokens, reasoning, issues
}

// modalityPaths are the declared input modalities of a model-list item, in
// precedence order. The first path that holds a list of names wins.
var modalityPaths = [][]string{
	{"modalities", "input"},
	{"architecture", "input_modalities"},
}

// declaredInput reads the input modalities a model-list item declares, keeping
// only the values pi accepts. A list that declares neither "text" nor "image"
// is still a declaration, so the next source is not consulted; a value of
// another shape is ignored, and supports_vision is the fallback.
func declaredInput(item map[string]any) []string {
	for _, path := range modalityPaths {
		value, found, _ := lookup(item, path)
		if !found {
			continue
		}
		if list, ok := knownInputs(value); ok {
			return list
		}
	}
	if supported, ok := item["supports_vision"].(bool); ok && supported {
		return []string{"text", "image"}
	}
	return nil
}

// knownInputs keeps the values pi accepts from a declared input list. ok is
// false when the value is not a list, so the caller can try the next source.
func knownInputs(value any) ([]string, bool) {
	list, ok := value.([]any)
	if !ok {
		return nil, false
	}
	var out []string
	for _, entry := range list {
		name, ok := entry.(string)
		if !ok || (name != "text" && name != "image") || slices.Contains(out, name) {
			continue
		}
		out = append(out, name)
	}
	return out, true
}

// lookup follows path through nested objects. found is false when a key is
// absent or null. A present intermediate value that is not an object stops
// the walk with a bad_shape source.
func lookup(item map[string]any, path []string) (value any, found bool, badShape string) {
	var current any = item
	for i, key := range path {
		object, ok := current.(map[string]any)
		if !ok {
			return nil, false, strings.Join(path[:i], ".")
		}
		current, ok = object[key]
		if !ok || current == nil {
			return nil, false, ""
		}
	}
	return current, true, ""
}

func declaredTokens(item map[string]any, field string, paths [][]string) (int, *ParamIssue) {
	for _, path := range paths {
		value, found, bad := lookup(item, path)
		if bad != "" {
			return 0, &ParamIssue{Field: field, Source: bad, Code: IssueBadShape}
		}
		if !found {
			continue
		}
		n, code, text := tokenCount(value)
		if code != "" {
			return 0, &ParamIssue{Field: field, Source: strings.Join(path, "."), Code: code, Value: text}
		}
		return n, nil
	}
	return 0, nil
}

// issueSource is the path that declared a parameter, for exceeds_context.
func issueSource(item map[string]any, paths [][]string) string {
	for _, path := range paths {
		if _, found, _ := lookup(item, path); found {
			return strings.Join(path, ".")
		}
	}
	return ""
}

// tokenCount accepts a positive integer up to maxDeclaredTokens. A number
// written with a fraction or exponent counts when its value is a whole number
// (128000.0, 1.28e5). text is the number's JSON text, capped, for issues.
func tokenCount(value any) (n int, code, text string) {
	number, ok := value.(json.Number)
	if !ok {
		return 0, IssueNotNumber, ""
	}
	text = string(number)
	if len(text) > maxIssueValue {
		text = ""
	}
	parsed, _, err := big.ParseFloat(string(number), 10, 128, big.ToNearestEven)
	if err != nil {
		return 0, IssueNotNumber, text
	}
	if parsed.Sign() <= 0 {
		return 0, IssueNotPositive, text
	}
	if !parsed.IsInt() {
		return 0, IssueNotInteger, text
	}
	if parsed.Cmp(big.NewFloat(maxDeclaredTokens)) > 0 {
		return 0, IssueTooLarge, text
	}
	whole, _ := parsed.Int64()
	return int(whole), "", ""
}

var errNotBoolean = errors.New("not a boolean")

// supportFlag reads true, false, or {"supported": bool} (Anthropic capabilities).
func supportFlag(value any) (bool, error) {
	switch v := value.(type) {
	case bool:
		return v, nil
	case map[string]any:
		if supported, ok := v["supported"].(bool); ok {
			return supported, nil
		}
	}
	return false, errNotBoolean
}

// declaredReasoning is true only on an explicit declaration. Sources, first
// present wins: "reasoning", "capabilities" (an object with "reasoning" or
// "thinking", or a list of names), then "supported_parameters".
func declaredReasoning(item map[string]any) (bool, *ParamIssue) {
	notBoolean := func(source string) (bool, *ParamIssue) {
		return false, &ParamIssue{Field: FieldReasoning, Source: source, Code: IssueNotBoolean}
	}
	badShape := func(source string) (bool, *ParamIssue) {
		return false, &ParamIssue{Field: FieldReasoning, Source: source, Code: IssueBadShape}
	}
	if value, ok := item["reasoning"]; ok && value != nil {
		declared, err := supportFlag(value)
		if err != nil {
			return notBoolean("reasoning")
		}
		return declared, nil
	}
	switch caps := item["capabilities"].(type) {
	case nil:
	case map[string]any:
		for _, key := range []string{"reasoning", "thinking"} {
			if value, ok := caps[key]; ok && value != nil {
				declared, err := supportFlag(value)
				if err != nil {
					return notBoolean("capabilities." + key)
				}
				return declared, nil
			}
		}
	case []any:
		return listHasAny(caps, reasoningCapabilities), nil
	default:
		return badShape("capabilities")
	}
	switch params := item["supported_parameters"].(type) {
	case nil:
	case []any:
		return listHasAny(params, reasoningParameters), nil
	default:
		return badShape("supported_parameters")
	}
	return false, nil
}

func listHasAny(list []any, names []string) bool {
	for _, entry := range list {
		name, _ := entry.(string)
		for _, want := range names {
			if name == want {
				return true
			}
		}
	}
	return false
}
