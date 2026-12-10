package piconf

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
)

// endpoint simulates a chat completions server. thinks decides from the
// request body whether the reply starts with thinking; reject refuses a body
// with 400.
type endpoint struct {
	thinks func(body map[string]any) bool
	reject func(body map[string]any) bool
	plain  bool // reply with one JSON completion instead of a stream
	tag    bool // send thinking as <think> text, as without a reasoning parser
}

func (e endpoint) serve(t *testing.T) *recorder {
	return newRecorder(t, func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost || r.URL.Path != "/v1/chat/completions" {
			t.Errorf("unexpected request %s %s", r.Method, r.URL.Path)
			w.WriteHeader(http.StatusNotFound)
			return
		}
		var body map[string]any
		data, _ := io.ReadAll(r.Body)
		if err := json.Unmarshal(data, &body); err != nil {
			t.Errorf("body is not JSON: %v", err)
		}
		if body["stream"] != true || body["model"] != "m1" {
			t.Errorf("unexpected body %s", data)
		}
		if e.reject != nil && e.reject(body) {
			jsonReply(w, http.StatusBadRequest, `{"error":{"message":"unknown parameter"}}`)
			return
		}
		thinking := e.thinks(body)
		if e.plain {
			message := `{"role":"assistant","content":"yes"}`
			if thinking {
				message = `{"role":"assistant","reasoning_content":"1009 is not divisible by...","content":"yes"}`
			}
			jsonReply(w, http.StatusOK, `{"choices":[{"message":`+message+`}]}`)
			return
		}
		w.Header().Set("Content-Type", "text/event-stream")
		chunk := func(delta string) { fmt.Fprintf(w, "data: {\"choices\":[{\"delta\":%s}]}\n\n", delta) }
		chunk(`{"role":"assistant","content":""}`)
		if thinking && e.tag {
			chunk(`{"content":"<thi"}`)
			chunk(`{"content":"nk>1009 is"}`)
		} else if thinking {
			chunk(`{"reasoning_content":"1009 is not divisible by..."}`)
		}
		chunk(`{"content":"yes"}`)
		io.WriteString(w, "data: [DONE]\n\n")
	})
}

func field(body map[string]any, path ...string) any {
	var cur any = body
	for _, key := range path {
		m, _ := cur.(map[string]any)
		cur = m[key]
	}
	return cur
}

func storeReasoningModel(t *testing.T, agent, baseURL string, model map[string]any) {
	t.Helper()
	m := map[string]any{"id": "m1", "reasoning": true, "contextWindow": 128000}
	for k, v := range model {
		m[k] = v
	}
	storeProvider(t, agent, "custom", map[string]any{
		"api":     "openai-completions",
		"baseUrl": baseURL + "/v1",
		"apiKey":  "sk-stored-key-0123456789",
		"models":  []any{m},
	})
}

func storedModel(t *testing.T, agent string) map[string]any {
	t.Helper()
	root, _, err := readModels(filepath.Join(agent, "models.json"))
	if err != nil {
		t.Fatal(err)
	}
	_, model := findModel(root, "custom", "m1")
	return model
}

func prepareOff(t *testing.T) ThinkingOffResult {
	t.Helper()
	got, err := New(nil, nil).PrepareThinkingOff(context.Background(), "custom", "m1")
	if err != nil {
		t.Fatalf("PrepareThinkingOff: %v", err)
	}
	return got
}

func TestPrepareThinkingOffFindsTheFieldTheEndpointObeys(t *testing.T) {
	cases := []struct {
		name   string
		ep     endpoint
		format string
		want   map[string]any // compat and thinkingLevelMap written
	}{
		{
			name:   "reasoning_effort none",
			ep:     endpoint{thinks: func(b map[string]any) bool { return b["reasoning_effort"] != "none" }},
			format: "openai",
			want: map[string]any{
				"compat":           map[string]any{"thinkingFormat": "openai", "supportsReasoningEffort": true},
				"thinkingLevelMap": map[string]any{"off": "none"},
			},
		},
		{
			name:   "enable_thinking",
			ep:     endpoint{thinks: func(b map[string]any) bool { return b["enable_thinking"] != false }},
			format: "qwen",
			want:   map[string]any{"compat": map[string]any{"thinkingFormat": "qwen"}},
		},
		{
			name: "thinking type on a strict endpoint",
			ep: endpoint{
				thinks: func(b map[string]any) bool { return field(b, "thinking", "type") != "disabled" },
				reject: func(b map[string]any) bool { return b["reasoning_effort"] != nil || b["enable_thinking"] != nil },
			},
			format: "deepseek",
			want:   map[string]any{"compat": map[string]any{"thinkingFormat": "deepseek"}},
		},
		{
			name: "chat template kwargs, plain reply",
			ep: endpoint{
				plain:  true,
				thinks: func(b map[string]any) bool { return field(b, "chat_template_kwargs", "enable_thinking") != false },
			},
			format: "qwen-chat-template",
			want:   map[string]any{"compat": map[string]any{"thinkingFormat": "qwen-chat-template"}},
		},
		{
			name:   "think tag in the text",
			ep:     endpoint{tag: true, thinks: func(b map[string]any) bool { return b["enable_thinking"] != false }},
			format: "qwen",
			want:   map[string]any{"compat": map[string]any{"thinkingFormat": "qwen"}},
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			agent := setupList(t)
			srv := tc.ep.serve(t)
			storeReasoningModel(t, agent, srv.URL, map[string]any{"compat": map[string]any{"supportsStore": false}})
			got := prepareOff(t)
			if got.Status != ThinkingOffConfigured || got.Format != tc.format {
				t.Fatalf("result = %+v, want configured %s", got, tc.format)
			}
			model := storedModel(t, agent)
			wantCompat := tc.want["compat"].(map[string]any)
			wantCompat["supportsStore"] = false
			if !reflect.DeepEqual(model["compat"], wantCompat) {
				t.Errorf("compat = %v, want %v", model["compat"], wantCompat)
			}
			if !reflect.DeepEqual(model["thinkingLevelMap"], tc.want["thinkingLevelMap"]) {
				t.Errorf("thinkingLevelMap = %v, want %v", model["thinkingLevelMap"], tc.want["thinkingLevelMap"])
			}
			for _, req := range srv.got() {
				if req.Header.Get("Authorization") != "Bearer sk-stored-key-0123456789" {
					t.Errorf("Authorization = %q", req.Header.Get("Authorization"))
				}
			}
			// A configured model is not checked again.
			if again := prepareOff(t); again.Status != ThinkingOffReady {
				t.Errorf("second call = %+v, want ready", again)
			}
		})
	}
}

func TestPrepareThinkingOffHidesOffWhenTheModelAlwaysThinks(t *testing.T) {
	agent := setupList(t)
	srv := endpoint{thinks: func(map[string]any) bool { return true }}.serve(t)
	storeReasoningModel(t, agent, srv.URL, nil)
	if got := prepareOff(t); got.Status != ThinkingOffUnsupported {
		t.Fatalf("result = %+v, want unsupported", got)
	}
	levels := storedModel(t, agent)["thinkingLevelMap"].(map[string]any)
	if v, has := levels["off"]; !has || v != nil {
		t.Errorf("thinkingLevelMap = %v, want off: null", levels)
	}
	if _, has := storedModel(t, agent)["compat"]; has {
		t.Error("compat was written")
	}
	// Four off requests, none answered, so no on request was needed.
	if n := len(srv.got()); n != len(offCandidates) {
		t.Errorf("%d requests, want %d", n, len(offCandidates))
	}
}

func TestPrepareThinkingOffWritesNothingWhenItLearnsNothing(t *testing.T) {
	cases := map[string]endpoint{
		// The model never thought, so sending nothing already works.
		"never thinks": {thinks: func(map[string]any) bool { return false }},
		// Off answered, but on never thought: the field is not proven.
		"ignores every field and skipped thinking": {thinks: func(b map[string]any) bool {
			return b["reasoning_effort"] == nil && b["enable_thinking"] == nil && b["thinking"] == nil && b["chat_template_kwargs"] == nil
		}},
	}
	for name, ep := range cases {
		t.Run(name, func(t *testing.T) {
			agent := setupList(t)
			srv := ep.serve(t)
			storeReasoningModel(t, agent, srv.URL, nil)
			before, _ := os.ReadFile(filepath.Join(agent, "models.json"))
			if got := prepareOff(t); got.Status != ThinkingOffReady {
				t.Fatalf("result = %+v, want ready", got)
			}
			after, _ := os.ReadFile(filepath.Join(agent, "models.json"))
			if string(before) != string(after) {
				t.Errorf("models.json changed:\n%s", after)
			}
		})
	}
}

func TestPrepareThinkingOffProblems(t *testing.T) {
	cases := map[string]struct {
		handler func(w http.ResponseWriter, r *http.Request)
		problem string
		status  int
		calls   int
	}{
		"unauthorized stops at once": {
			handler: func(w http.ResponseWriter, r *http.Request) {
				jsonReply(w, http.StatusUnauthorized, `{"error":{"message":"bad key sk-stored-key-0123456789"}}`)
			},
			problem: ProblemUnauthorized, status: 401, calls: 1,
		},
		"every body refused": {
			handler: func(w http.ResponseWriter, r *http.Request) {
				jsonReply(w, http.StatusBadRequest, `{"error":{"message":"nope"}}`)
			},
			problem: ProblemHTTPError, status: 400, calls: len(offCandidates),
		},
	}
	for name, tc := range cases {
		t.Run(name, func(t *testing.T) {
			agent := setupList(t)
			srv := newRecorder(t, tc.handler)
			storeReasoningModel(t, agent, srv.URL, nil)
			before, _ := os.ReadFile(filepath.Join(agent, "models.json"))
			got := prepareOff(t)
			if got.Status != ThinkingOffProblem || got.Problem != tc.problem || got.HTTPStatus != tc.status {
				t.Fatalf("result = %+v", got)
			}
			if strings.Contains(got.Detail, "sk-stored-key") {
				t.Errorf("detail leaks the key: %q", got.Detail)
			}
			if n := len(srv.got()); n != tc.calls {
				t.Errorf("%d requests, want %d", n, tc.calls)
			}
			after, _ := os.ReadFile(filepath.Join(agent, "models.json"))
			if string(before) != string(after) {
				t.Error("models.json changed")
			}
		})
	}
}

func TestPrepareThinkingOffSkipsModelsItShouldNotCheck(t *testing.T) {
	cases := map[string]func(agent, url string){
		"off already set": func(agent, url string) {
			storeReasoningModel(t, agent, url, map[string]any{"thinkingLevelMap": map[string]any{"off": nil}})
		},
		"model format set": func(agent, url string) {
			storeReasoningModel(t, agent, url, map[string]any{"compat": map[string]any{"thinkingFormat": "qwen"}})
		},
		"provider format set": func(agent, url string) {
			storeProvider(t, agent, "custom", map[string]any{
				"api": "openai-completions", "baseUrl": url, "compat": map[string]any{"thinkingFormat": "openai"},
				"models": []any{map[string]any{"id": "m1", "reasoning": true}},
			})
		},
		"no reasoning": func(agent, url string) {
			storeReasoningModel(t, agent, url, map[string]any{"reasoning": false})
		},
		"other api": func(agent, url string) {
			storeReasoningModel(t, agent, url, map[string]any{"api": "openai-responses"})
		},
		"pi knows the host": func(agent, url string) {
			storeReasoningModel(t, agent, url, map[string]any{"baseUrl": "https://api.deepseek.com/v1"})
		},
		"unknown model": func(agent, url string) {
			storeProvider(t, agent, "custom", map[string]any{"api": "openai-completions", "baseUrl": url, "models": []any{}})
		},
	}
	for name, store := range cases {
		t.Run(name, func(t *testing.T) {
			agent := setupList(t)
			srv := failIfHit(t)
			store(agent, srv.URL)
			if got := prepareOff(t); got.Status != ThinkingOffReady {
				t.Fatalf("result = %+v, want ready", got)
			}
		})
	}
}

func TestPiDetectsThinkingFormat(t *testing.T) {
	for _, tc := range []struct {
		provider, base string
		want           bool
	}{
		{"custom", "https://api.DeepSeek.com/v1", true},
		{"custom", "https://open.bigmodel.cn/api/paas/v4", true},
		{"custom", "https://openrouter.ai/api/v1", true},
		{"zai", "https://example.com", true},
		{"custom", "https://dashscope.aliyuncs.com/compatible-mode/v1", false},
		{"custom", "https://ark.cn-beijing.volces.com/api/v3", false},
	} {
		if got := piDetectsThinkingFormat(tc.provider, tc.base); got != tc.want {
			t.Errorf("piDetectsThinkingFormat(%q, %q) = %v", tc.provider, tc.base, got)
		}
	}
}

func TestPrepareThinkingOffRejectsBadInput(t *testing.T) {
	setupList(t)
	for _, tc := range [][2]string{{"", "m1"}, {"bad id!", "m1"}, {"custom", " "}} {
		if _, err := New(nil, nil).PrepareThinkingOff(context.Background(), tc[0], tc[1]); err == nil {
			t.Errorf("PrepareThinkingOff(%q, %q) accepted", tc[0], tc[1])
		}
	}
}
