package piconf

import (
	"bytes"
	"context"
	"encoding/json"
	"encoding/pem"
	"errors"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"
)

// setupList prepares an agent directory and an environment without proxy
// variables, so nothing leaves the machine.
func setupList(t *testing.T) string {
	t.Helper()
	agent := setupAgent(t)
	for _, name := range []string{
		"http_proxy", "HTTP_PROXY", "https_proxy", "HTTPS_PROXY", "no_proxy", "NO_PROXY", "NODE_EXTRA_CA_CERTS",
	} {
		t.Setenv(name, "")
		os.Unsetenv(name)
	}
	return agent
}

// recorder is a test server that records the requests it gets.
type recorder struct {
	*httptest.Server
	mu       sync.Mutex
	requests []*http.Request
}

func newRecorder(t *testing.T, handler func(w http.ResponseWriter, r *http.Request)) *recorder {
	t.Helper()
	rec := &recorder{}
	rec.Server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		rec.mu.Lock()
		rec.requests = append(rec.requests, r.Clone(context.Background()))
		rec.mu.Unlock()
		handler(w, r)
	}))
	t.Cleanup(rec.Close)
	return rec
}

func (r *recorder) got() []*http.Request {
	r.mu.Lock()
	defer r.mu.Unlock()
	return append([]*http.Request(nil), r.requests...)
}

func jsonReply(w http.ResponseWriter, status int, body string) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	io.WriteString(w, body)
}

func failIfHit(t *testing.T) *recorder {
	return newRecorder(t, func(w http.ResponseWriter, r *http.Request) {
		t.Errorf("unexpected request %s", r.URL.Path)
	})
}

func listNow(t *testing.T, req ListModelsRequest) ListModelsResult {
	t.Helper()
	got, err := New(nil, nil).ListModels(context.Background(), req)
	if err != nil {
		t.Fatalf("ListModels: %v", err)
	}
	return got
}

func ids(models []ListedModel) string {
	out := make([]string, len(models))
	for i, m := range models {
		out[i] = m.ID
		if m.Name != "" {
			out[i] += "=" + m.Name
		}
	}
	return strings.Join(out, ",")
}

func storeProvider(t *testing.T, agent, id string, entry map[string]any) {
	t.Helper()
	data, err := json.Marshal(map[string]any{"providers": map[string]any{id: entry}})
	if err != nil {
		t.Fatal(err)
	}
	writeFile(t, filepath.Join(agent, "models.json"), string(data))
}

func TestListModelsOpenAIShape(t *testing.T) {
	setupList(t)
	long := strings.Repeat("x", 201)
	srv := newRecorder(t, func(w http.ResponseWriter, r *http.Request) {
		jsonReply(w, 200, `{"object":"list","data":[
			{"id":"gpt-b"},{"id":" gpt-a "},{"id":"gpt-b"},{"id":""},{"id":42},"text",
			{"id":"bad\u0007id"},{"id":"`+long+`"},{"name":"no id"}]}`)
	})
	got := listNow(t, ListModelsRequest{Create: true, API: "openai-completions", BaseURL: srv.URL + "/v1/", APIKey: " sk-typed "})
	if got.Problem != "" || ids(got.Models) != "gpt-a,gpt-b" || got.Truncated {
		t.Fatalf("result = %+v", got)
	}
	reqs := srv.got()
	if len(reqs) != 1 || reqs[0].URL.Path != "/v1/models" || reqs[0].Method != http.MethodGet {
		t.Fatalf("requests = %v", reqs)
	}
	if auth := reqs[0].Header.Get("Authorization"); auth != "Bearer sk-typed" {
		t.Fatalf("Authorization = %q", auth)
	}
	if reqs[0].Header.Get("x-api-key") != "" || reqs[0].Header.Get("User-Agent") != "brandy-agent" {
		t.Fatalf("headers = %v", reqs[0].Header)
	}
}

func TestListModelsAcceptsTopLevelArray(t *testing.T) {
	setupList(t)
	srv := newRecorder(t, func(w http.ResponseWriter, r *http.Request) {
		jsonReply(w, 200, `[{"id":"meta/llama","object":"model"},{"id":"qwen/qwen3"}]`)
	})
	got := listNow(t, ListModelsRequest{Create: true, API: "openai-responses", BaseURL: srv.URL + "/v1"})
	if got.Problem != "" || ids(got.Models) != "meta/llama,qwen/qwen3" {
		t.Fatalf("result = %+v", got)
	}
	if auth := srv.got()[0].Header.Get("Authorization"); auth != "" {
		t.Fatalf("a request without a key sent Authorization %q", auth)
	}
}

func anthropicPage(ids []string, more bool, last string) string {
	items := make([]string, len(ids))
	for i, id := range ids {
		items[i] = fmt.Sprintf(`{"type":"model","id":%q,"display_name":%q}`, id, strings.ToUpper(id))
	}
	return fmt.Sprintf(`{"data":[%s],"has_more":%v,"first_id":"x","last_id":%q}`, strings.Join(items, ","), more, last)
}

func TestListModelsAnthropicPages(t *testing.T) {
	setupList(t)
	srv := newRecorder(t, func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Query().Get("after_id") {
		case "":
			jsonReply(w, 200, anthropicPage([]string{"c1", "c2"}, true, "c2"))
		case "c2":
			jsonReply(w, 200, anthropicPage([]string{"c3"}, true, "c3"))
		case "c3":
			jsonReply(w, 200, anthropicPage([]string{"c0"}, false, "c0"))
		default:
			t.Errorf("unexpected page %s", r.URL.RawQuery)
		}
	})
	got := listNow(t, ListModelsRequest{Create: true, API: "anthropic-messages", BaseURL: srv.URL + "/proxy?tenant=a b", APIKey: "ak"})
	if got.Problem != "" || ids(got.Models) != "c0=C0,c1=C1,c2=C2,c3=C3" || got.Truncated {
		t.Fatalf("result = %+v", got)
	}
	reqs := srv.got()
	if len(reqs) != 3 {
		t.Fatalf("pages = %d", len(reqs))
	}
	for i, r := range reqs {
		q := r.URL.Query()
		if r.URL.Path != "/proxy/v1/models" || q.Get("limit") != "1000" || q.Get("tenant") != "a b" {
			t.Fatalf("page %d = %s", i, r.URL)
		}
		if r.Header.Get("x-api-key") != "ak" || r.Header.Get("anthropic-version") != "2023-06-01" || r.Header.Get("Authorization") != "" {
			t.Fatalf("page %d headers = %v", i, r.Header)
		}
	}
	if reqs[1].URL.Query().Get("after_id") != "c2" || reqs[2].URL.Query().Get("after_id") != "c3" {
		t.Fatalf("after_id sequence wrong")
	}
}

func TestListModelsAnthropicStopsAtRepeatedCursorAndPageBound(t *testing.T) {
	setupList(t)
	repeat := newRecorder(t, func(w http.ResponseWriter, r *http.Request) {
		jsonReply(w, 200, anthropicPage([]string{"same"}, true, "same"))
	})
	got := listNow(t, ListModelsRequest{Create: true, API: "anthropic-messages", BaseURL: repeat.URL})
	if got.Problem != "" || ids(got.Models) != "same=SAME" || got.Truncated || len(repeat.got()) != 2 {
		t.Fatalf("repeated cursor: %+v after %d pages", got, len(repeat.got()))
	}

	var n int
	var mu sync.Mutex
	endless := newRecorder(t, func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		n++
		id := "m" + strconv.Itoa(n)
		mu.Unlock()
		jsonReply(w, 200, anthropicPage([]string{id}, true, id))
	})
	got = listNow(t, ListModelsRequest{Create: true, API: "anthropic-messages", BaseURL: endless.URL})
	if len(endless.got()) != maxListPages || len(got.Models) != maxListPages || !got.Truncated {
		t.Fatalf("page bound: %d pages, %+v", len(endless.got()), got)
	}
}

func TestListModelsCapsModelCount(t *testing.T) {
	setupList(t)
	var body strings.Builder
	body.WriteString(`{"data":[`)
	for i := range maxListedModels + 5 {
		if i > 0 {
			body.WriteString(",")
		}
		fmt.Fprintf(&body, `{"id":"m%05d"}`, i)
	}
	body.WriteString(`]}`)
	srv := newRecorder(t, func(w http.ResponseWriter, r *http.Request) { jsonReply(w, 200, body.String()) })
	got := listNow(t, ListModelsRequest{Create: true, API: "openai-completions", BaseURL: srv.URL})
	if got.Problem != "" || len(got.Models) != maxListedModels || !got.Truncated || got.Models[0].ID != "m00000" {
		t.Fatalf("got %d models, truncated %v, problem %q", len(got.Models), got.Truncated, got.Problem)
	}
}

func TestListModelsBodyLimitIsTotalAcrossPages(t *testing.T) {
	setupList(t)
	pad := strings.Repeat(" ", 6<<20)
	srv := newRecorder(t, func(w http.ResponseWriter, r *http.Request) {
		after := r.URL.Query().Get("after_id")
		next := after + "x"
		jsonReply(w, 200, anthropicPage([]string{"m" + next}, true, next)+pad)
	})
	got := listNow(t, ListModelsRequest{Create: true, API: "anthropic-messages", BaseURL: srv.URL})
	if got.Problem != ProblemTooLarge || len(srv.got()) != 3 || len(got.Models) != 0 {
		t.Fatalf("result = %+v after %d pages", got, len(srv.got()))
	}

	var written int64
	var mu sync.Mutex
	big := newRecorder(t, func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(200)
		chunk := bytes.Repeat([]byte(" "), 1<<20)
		for range 32 {
			n, err := w.Write(chunk)
			mu.Lock()
			written += int64(n)
			mu.Unlock()
			if err != nil {
				return
			}
		}
	})
	got = listNow(t, ListModelsRequest{Create: true, API: "openai-completions", BaseURL: big.URL})
	if got.Problem != ProblemTooLarge {
		t.Fatalf("result = %+v", got)
	}
}

func TestListModelsUnsupportedAPIMakesNoRequest(t *testing.T) {
	setupList(t)
	srv := failIfHit(t)
	for _, api := range []string{"google-generative-ai", "azure-openai-responses", "openai-codex-responses", "bedrock-converse-stream", "my-gateway", ""} {
		got := listNow(t, ListModelsRequest{Create: true, API: api, BaseURL: srv.URL, APIKey: "k"})
		if got.Problem != ProblemUnsupportedAPI || got.Models == nil {
			t.Fatalf("%q: %+v", api, got)
		}
	}
}

func TestListModelsRejectsInvalidBaseURLs(t *testing.T) {
	setupList(t)
	srv := failIfHit(t)
	host := strings.TrimPrefix(srv.URL, "http://")
	for _, base := range []string{"", "ftp://" + host, "//" + host, "http://", "http://u:p@" + host, "http://u@" + host, srv.URL + "/v1#x", "mailto:x@y", strings.Repeat("h", 3000)} {
		got := listNow(t, ListModelsRequest{Create: true, API: "openai-completions", BaseURL: base})
		if got.Problem != ProblemInvalidURL {
			t.Fatalf("%q: %+v", base, got)
		}
	}
}

func TestListModelsRejectsInvalidInputs(t *testing.T) {
	setupList(t)
	for _, req := range []ListModelsRequest{
		{ProviderID: "", API: "openai-completions", BaseURL: "http://x"},
		{ProviderID: "a b", API: "openai-completions", BaseURL: "http://x"},
		{Create: true, ProviderID: strings.Repeat("p", 81), API: "openai-completions", BaseURL: "http://x"},
		{Create: true, API: "openai-completions", BaseURL: "http://x", APIKey: strings.Repeat("k", 8193)},
	} {
		if _, err := New(nil, nil).ListModels(context.Background(), req); err == nil {
			t.Fatalf("%+v: no error", req)
		}
	}
}

func TestListModelsKeySources(t *testing.T) {
	agent := setupList(t)
	var auth []string
	var mu sync.Mutex
	srv := newRecorder(t, func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		auth = append(auth, r.Header.Get("Authorization"))
		mu.Unlock()
		jsonReply(w, 200, `{"data":[{"id":"m"}]}`)
	})
	t.Setenv("BRANDY_TEST_KEY", "from-env")
	t.Setenv("BRANDY_EMPTY_KEY", "")
	for _, key := range []string{"literal", "$BRANDY_TEST_KEY", "${BRANDY_TEST_KEY}", "$$literal"} {
		if got := listNow(t, ListModelsRequest{Create: true, API: "openai-completions", BaseURL: srv.URL, APIKey: key}); got.Problem != "" {
			t.Fatalf("%q: %+v", key, got)
		}
	}
	if strings.Join(auth, "|") != "Bearer literal|Bearer from-env|Bearer from-env|Bearer $literal" {
		t.Fatalf("Authorization = %q", auth)
	}
	for key, name := range map[string]string{"$BRANDY_UNSET_KEY": "BRANDY_UNSET_KEY", "${BRANDY_EMPTY_KEY}": "BRANDY_EMPTY_KEY"} {
		got := listNow(t, ListModelsRequest{Create: true, API: "openai-completions", BaseURL: srv.URL, APIKey: key})
		if got.Problem != ProblemMissingEnv || got.Detail != name {
			t.Fatalf("%q: %+v", key, got)
		}
	}
	marker := filepath.Join(agent, "ran")
	got := listNow(t, ListModelsRequest{Create: true, API: "openai-completions", BaseURL: srv.URL, APIKey: "!touch " + marker})
	if got.Problem != ProblemCommandValue {
		t.Fatalf("command key: %+v", got)
	}
	if _, err := os.Stat(marker); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("the command ran: %v", err)
	}
	got = listNow(t, ListModelsRequest{Create: true, API: "openai-completions", BaseURL: srv.URL, APIKey: "bad\nkey"})
	if got.Problem != ProblemInvalidKey {
		t.Fatalf("invalid key: %+v", got)
	}
	if len(srv.got()) != 4 {
		t.Fatalf("requests = %d", len(srv.got()))
	}
}

func TestListModelsStoredKeyFollowsStoredOrigin(t *testing.T) {
	agent := setupList(t)
	srv := newRecorder(t, func(w http.ResponseWriter, r *http.Request) {
		jsonReply(w, 200, `{"data":[{"id":"m"}]}`)
	})
	u, _ := url.Parse(srv.URL)
	t.Setenv("STORED_KEY", "stored-secret")
	storeProvider(t, agent, "gw", map[string]any{"api": "openai-completions", "baseUrl": "HTTP://127.0.0.1:" + u.Port() + "/v1", "apiKey": "$STORED_KEY"})

	// Same origin, another path and an upper-case scheme: the stored key is used.
	got := listNow(t, ListModelsRequest{ProviderID: "gw", API: "openai-completions", BaseURL: srv.URL + "/other"})
	if got.Problem != "" || srv.got()[0].Header.Get("Authorization") != "Bearer stored-secret" {
		t.Fatalf("same origin: %+v %v", got, srv.got()[0].Header)
	}
	// clearKey sends no key.
	got = listNow(t, ListModelsRequest{ProviderID: "gw", API: "openai-completions", BaseURL: srv.URL, ClearKey: true})
	if got.Problem != "" || srv.got()[1].Header.Get("Authorization") != "" {
		t.Fatalf("clearKey: %+v", got)
	}
	// A new provider with the same id never reads the stored entry.
	got = listNow(t, ListModelsRequest{ProviderID: "gw", Create: true, API: "openai-completions", BaseURL: srv.URL})
	if got.Problem != "" || srv.got()[2].Header.Get("Authorization") != "" {
		t.Fatalf("create: %+v", got)
	}

	for _, stored := range []struct{ stored, draft string }{
		{"http://127.0.0.1:" + u.Port(), "http://localhost:" + u.Port()},      // another host
		{"http://127.0.0.1:1", srv.URL},                                       // another port
		{"https://127.0.0.1:" + u.Port(), srv.URL},                            // scheme downgrade
		{"https://example.test/v1", "https://api.example.test/v1"},            // subdomain
		{"https://example.test/v1", "https://example.test./v1"},               // trailing dot
		{"https://example.test/v1", "https://example.test:8443/v1"},           // explicit other port
		{"https://bücher.test/v1", "https://xn--bcher-kva.test/v1"},           // IDN forms
		{"http://example.test", "http://example.test:443"},                    // default port of the other scheme
		{"not a url", srv.URL},                                                // unreadable stored URL
		{"http://user@127.0.0.1:" + u.Port(), "http://127.0.0.1:" + u.Port()}, // stored user info is not an origin
		{"https://example.test:443/v1", "https://EXAMPLE.test:443/v1x"},       // same origin, checked below
		{"http://example.test:80/v1", "http://example.test/v1"},               // same origin, checked below
		{"https://example.test/v1", "https://example.test:443/v1"},            // same origin, checked below
		{"https://example.test:0443/v1", "https://example.test/v1"},           // "0443" is not normalised
		{"https://[::1]/v1", "https://[0:0:0:0:0:0:0:1]/v1"},                  // IPv6 forms are not normalised
		{"https://example.test/v1", "https://example.test/v1?x=1"},            // same origin, checked below
	} {
		storeProvider(t, agent, "gw", map[string]any{"api": "openai-completions", "baseUrl": stored.stored, "apiKey": "stored-secret"})
		draft, _ := parseBaseURL(stored.draft)
		storedURL, storedOK := parseBaseURL(stored.stored)
		same := storedOK && urlOrigin(storedURL) == urlOrigin(draft)
		_, problem, err := planList(ListModelsRequest{ProviderID: "gw", API: "openai-completions", BaseURL: stored.draft}, agent, os.LookupEnv)
		if err != nil {
			t.Fatal(err)
		}
		if same != (problem == nil) || (problem != nil && problem.Problem != ProblemKeyHostChanged) {
			t.Fatalf("%s -> %s: same %v, problem %+v", stored.stored, stored.draft, same, problem)
		}
	}
	for _, pair := range [][2]string{
		{"https://example.test:443/v1", "https://EXAMPLE.test:443/v1x"},
		{"http://example.test:80/v1", "http://example.test/v1"},
		{"https://example.test/v1", "https://example.test:443/v1"},
	} {
		a, _ := parseBaseURL(pair[0])
		b, _ := parseBaseURL(pair[1])
		if urlOrigin(a) != urlOrigin(b) {
			t.Fatalf("%s and %s should be one origin", pair[0], pair[1])
		}
	}
	if len(srv.got()) != 3 {
		t.Fatalf("requests = %d", len(srv.got()))
	}
}

func TestListModelsStoredHeadersFollowStoredOrigin(t *testing.T) {
	agent := setupList(t)
	t.Setenv("GW_HEADER", "header-secret")
	srv := newRecorder(t, func(w http.ResponseWriter, r *http.Request) {
		jsonReply(w, 200, `{"data":[{"id":"m"}]}`)
	})
	other := newRecorder(t, func(w http.ResponseWriter, r *http.Request) {
		jsonReply(w, 200, `{"data":[{"id":"m"}]}`)
	})
	storeProvider(t, agent, "gw", map[string]any{
		"api": "anthropic-messages", "baseUrl": srv.URL, "apiKey": "stored-key", "authHeader": true,
		"headers": map[string]any{"X-Tenant": "$GW_HEADER", "anthropic-version": "2024-01-01"},
	})
	got := listNow(t, ListModelsRequest{ProviderID: "gw", API: "anthropic-messages", BaseURL: srv.URL})
	h := srv.got()[0].Header
	if got.Problem != "" || h.Get("x-api-key") != "stored-key" || h.Get("Authorization") != "Bearer stored-key" ||
		h.Get("X-Tenant") != "header-secret" || h.Get("anthropic-version") != "2024-01-01" {
		t.Fatalf("same origin: %+v %v", got, h)
	}
	// A typed key keeps the stored headers on the stored origin.
	listNow(t, ListModelsRequest{ProviderID: "gw", API: "anthropic-messages", BaseURL: srv.URL, APIKey: "typed"})
	h = srv.got()[1].Header
	if h.Get("x-api-key") != "typed" || h.Get("Authorization") != "Bearer typed" || h.Get("X-Tenant") != "header-secret" {
		t.Fatalf("typed key, same origin: %v", h)
	}
	// A typed key aimed at another origin carries neither the headers nor authHeader.
	got = listNow(t, ListModelsRequest{ProviderID: "gw", API: "anthropic-messages", BaseURL: other.URL, APIKey: "typed"})
	h = other.got()[0].Header
	if got.Problem != "" || h.Get("X-Tenant") != "" || h.Get("Authorization") != "" || h.Get("anthropic-version") != anthropicVersion {
		t.Fatalf("typed key, other origin: %+v %v", got, h)
	}

	marker := filepath.Join(agent, "ran")
	for _, tc := range []struct {
		headers any
		want    string
	}{
		{map[string]any{"X-Cmd": "!touch " + marker}, ProblemCommandValue},
		{map[string]any{"X-Env": "$GW_UNSET"}, ProblemMissingEnv},
		{map[string]any{"bad header": "v"}, ProblemBadConfig},
		{map[string]any{"X-Num": 1}, ProblemBadConfig},
		{map[string]any{"X-Line": "a\nb"}, ProblemBadConfig},
		{[]any{"x"}, ProblemBadConfig},
	} {
		storeProvider(t, agent, "gw", map[string]any{"api": "anthropic-messages", "baseUrl": srv.URL, "headers": tc.headers})
		got := listNow(t, ListModelsRequest{ProviderID: "gw", API: "anthropic-messages", BaseURL: srv.URL})
		if got.Problem != tc.want {
			t.Fatalf("%v: %+v", tc.headers, got)
		}
	}
	if _, err := os.Stat(marker); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("the header command ran: %v", err)
	}
	if len(srv.got()) != 2 {
		t.Fatalf("requests = %d", len(srv.got()))
	}
}

func TestListModelsHTTPProblems(t *testing.T) {
	setupList(t)
	for _, tc := range []struct {
		api, path, body string
		status          int
		want, detail    string
		hint            string
	}{
		{api: "openai-completions", status: 401, body: `{"error":{"message":"Invalid key","type":"auth"}}`, want: ProblemUnauthorized, detail: "Invalid key"},
		{api: "openai-completions", status: 403, body: `{"error":"forbidden"}`, want: ProblemUnauthorized, detail: "forbidden"},
		{api: "openai-completions", status: 404, body: `not json`, want: ProblemNotFound},
		{api: "anthropic-messages", path: "/v1", status: 404, body: `{"type":"error","error":{"type":"not_found_error","message":""}}`, want: ProblemNotFound, detail: "not_found_error", hint: HintAnthropicV1},
		{api: "anthropic-messages", path: "/api", status: 405, want: ProblemNotFound},
		{api: "openai-completions", status: 500, body: `{"message":"upstream\tdown\u0000"}`, want: ProblemHTTPError, detail: "upstream down"},
		{api: "openai-completions", status: 200, body: `<html>`, want: ProblemBadResponse},
		{api: "openai-completions", status: 200, body: `{"models":[]}`, want: ProblemBadResponse},
		{api: "openai-completions", status: 200, body: `{"data":{"id":"x"}}`, want: ProblemBadResponse},
		{api: "anthropic-messages", status: 200, body: `[{"id":"x"}]`, want: ProblemBadResponse},
		{api: "openai-completions", status: 200, body: `{"data":[]}`, want: ProblemEmpty},
		{api: "openai-completions", status: 200, body: `{"data":[{"id":"  "}]}`, want: ProblemEmpty},
	} {
		srv := newRecorder(t, func(w http.ResponseWriter, r *http.Request) { jsonReply(w, tc.status, tc.body) })
		got := listNow(t, ListModelsRequest{Create: true, API: tc.api, BaseURL: srv.URL + tc.path})
		wantStatus := 0
		if tc.status != 200 {
			wantStatus = tc.status
		}
		if got.Problem != tc.want || got.Status != wantStatus || got.Detail != tc.detail || got.Hint != tc.hint || got.Models == nil || len(got.Models) != 0 {
			t.Errorf("%d %s: %+v", tc.status, tc.body, got)
		}
	}
	long := strings.Repeat("é", 400)
	srv := newRecorder(t, func(w http.ResponseWriter, r *http.Request) {
		jsonReply(w, 500, `{"error":{"message":"`+long+`"}}`)
	})
	got := listNow(t, ListModelsRequest{Create: true, API: "openai-completions", BaseURL: srv.URL})
	if n := len([]rune(got.Detail)); n != maxListDetail {
		t.Fatalf("detail has %d runes", n)
	}
}

func TestListModelsTimeoutAndCancel(t *testing.T) {
	setupList(t)
	seen := make(chan struct{}, 1)
	ended := make(chan struct{}, 1)
	srv := newRecorder(t, func(w http.ResponseWriter, r *http.Request) {
		seen <- struct{}{}
		<-r.Context().Done()
		ended <- struct{}{}
	})
	old := listTimeout
	listTimeout = 100 * time.Millisecond
	got := listNow(t, ListModelsRequest{Create: true, API: "openai-completions", BaseURL: srv.URL})
	listTimeout = old
	if got.Problem != ProblemTimeout {
		t.Fatalf("timeout: %+v", got)
	}
	<-seen
	<-ended

	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() {
		_, err := New(nil, nil).ListModels(ctx, ListModelsRequest{Create: true, API: "openai-completions", BaseURL: srv.URL})
		done <- err
	}()
	<-seen
	cancel()
	if err := <-done; !errors.Is(err, context.Canceled) {
		t.Fatalf("cancel: %v", err)
	}
	<-ended
}

func TestListModelsTLS(t *testing.T) {
	agent := setupList(t)
	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		jsonReply(w, 200, `{"data":[{"id":"m"}]}`)
	}))
	t.Cleanup(srv.Close)
	got := listNow(t, ListModelsRequest{Create: true, API: "openai-completions", BaseURL: srv.URL})
	if got.Problem != ProblemTLS {
		t.Fatalf("untrusted: %+v", got)
	}
	ca := filepath.Join(agent, "ca.pem")
	writeFile(t, ca, string(pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: srv.Certificate().Raw})))
	t.Setenv("NODE_EXTRA_CA_CERTS", ca)
	got = listNow(t, ListModelsRequest{Create: true, API: "openai-completions", BaseURL: srv.URL})
	if got.Problem != "" || ids(got.Models) != "m" {
		t.Fatalf("trusted through NODE_EXTRA_CA_CERTS: %+v", got)
	}
}

func TestListModelsConnectionRefused(t *testing.T) {
	setupList(t)
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	addr := l.Addr().String()
	l.Close()
	got := listNow(t, ListModelsRequest{Create: true, API: "openai-completions", BaseURL: "http://" + addr})
	if got.Problem != ProblemNetwork {
		t.Fatalf("result = %+v", got)
	}
}

func TestListModelsRedirects(t *testing.T) {
	setupList(t)
	target := failIfHit(t)
	var self *recorder
	self = newRecorder(t, func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/old/models":
			http.Redirect(w, r, "/new/models", http.StatusFound)
		case "/new/models":
			jsonReply(w, 200, `{"data":[{"id":"moved"}]}`)
		case "/cross/models":
			http.Redirect(w, r, target.URL+"/v1/models", http.StatusTemporaryRedirect)
		case "/port/models":
			u, _ := url.Parse(target.URL)
			http.Redirect(w, r, "http://127.0.0.1:"+u.Port()+"/v1/models", http.StatusFound)
		case "/userinfo/models":
			http.Redirect(w, r, "http://u:p@"+strings.TrimPrefix(self.URL, "http://")+"/new/models", http.StatusFound)
		case "/loop/models":
			http.Redirect(w, r, "/loop/models", http.StatusFound)
		}
	})
	got := listNow(t, ListModelsRequest{Create: true, API: "openai-completions", BaseURL: self.URL + "/old", APIKey: "k"})
	if got.Problem != "" || ids(got.Models) != "moved" {
		t.Fatalf("same origin: %+v", got)
	}
	for _, path := range []string{"/cross", "/port", "/userinfo", "/loop"} {
		got := listNow(t, ListModelsRequest{Create: true, API: "openai-completions", BaseURL: self.URL + path, APIKey: "k"})
		if got.Problem != ProblemRedirect {
			t.Fatalf("%s: %+v", path, got)
		}
	}

	// https to http on the same host is another origin.
	plain := failIfHit(t)
	secure := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, plain.URL+"/models", http.StatusFound)
	}))
	t.Cleanup(secure.Close)
	client := newListClient("", os.LookupEnv)
	client.Transport.(*http.Transport).TLSClientConfig.RootCAs = secure.Client().Transport.(*http.Transport).TLSClientConfig.RootCAs
	old := listClient
	listClient = func(string, func(string) (string, bool)) *http.Client { return client }
	t.Cleanup(func() { listClient = old })
	got = listNow(t, ListModelsRequest{Create: true, API: "openai-completions", BaseURL: secure.URL, APIKey: "k"})
	if got.Problem != ProblemRedirect {
		t.Fatalf("downgrade: %+v", got)
	}
}

func TestListProxyFollowsPi(t *testing.T) {
	agent := t.TempDir()
	writeFile(t, filepath.Join(agent, "settings.json"), `{"httpProxy": " http://settings:1 "}`)
	proxyFor := func(dir string, env map[string]string, target string) string {
		lookup := func(name string) (string, bool) {
			value, ok := env[name]
			return value, ok
		}
		req, _ := http.NewRequest(http.MethodGet, target, nil)
		u, err := listProxy(dir, lookup)(req)
		if err != nil {
			t.Fatal(err)
		}
		if u == nil {
			return "direct"
		}
		return u.Host
	}
	for _, tc := range []struct {
		name string
		dir  string
		env  map[string]string
		http string
		tls  string
	}{
		{"nothing", "", nil, "direct", "direct"},
		{"settings only", agent, nil, "settings:1", "settings:1"},
		{"upper env beats settings for its scheme", agent, map[string]string{"HTTP_PROXY": "http://upper:2"}, "upper:2", "settings:1"},
		{"lower beats upper", "", map[string]string{"http_proxy": "http://lower:3", "HTTP_PROXY": "http://upper:2"}, "lower:3", "lower:3"},
		{"empty lower means direct", agent, map[string]string{"http_proxy": "", "HTTP_PROXY": "http://upper:2"}, "direct", "settings:1"},
		{"https falls back to the http proxy", "", map[string]string{"HTTP_PROXY": "http://upper:2"}, "upper:2", "upper:2"},
		{"empty upper keeps settings out", agent, map[string]string{"HTTP_PROXY": "", "HTTPS_PROXY": ""}, "direct", "direct"},
		{"https proxy", "", map[string]string{"https_proxy": "http://s:4", "HTTPS_PROXY": "http://S:5"}, "direct", "s:4"},
		{"no_proxy", agent, map[string]string{"NO_PROXY": "models.test"}, "direct", "direct"},
		{"lower no_proxy wins even empty", agent, map[string]string{"no_proxy": "", "NO_PROXY": "models.test"}, "settings:1", "settings:1"},
	} {
		if got := proxyFor(tc.dir, tc.env, "http://models.test/v1/models"); got != tc.http {
			t.Errorf("%s: http -> %s, want %s", tc.name, got, tc.http)
		}
		if got := proxyFor(tc.dir, tc.env, "https://api.models.test/v1/models"); got != tc.tls {
			t.Errorf("%s: https -> %s, want %s", tc.name, got, tc.tls)
		}
	}
}

func TestListModelsGoesThroughThePiProxy(t *testing.T) {
	agent := setupList(t)
	proxy := newRecorder(t, func(w http.ResponseWriter, r *http.Request) {
		jsonReply(w, 200, `{"data":[{"id":"via-proxy"}]}`)
	})
	writeFile(t, filepath.Join(agent, "settings.json"), `{"httpProxy": "`+proxy.URL+`"}`)
	got := listNow(t, ListModelsRequest{Create: true, API: "openai-completions", BaseURL: "http://models.test/v1", APIKey: "k"})
	if got.Problem != "" || ids(got.Models) != "via-proxy" {
		t.Fatalf("result = %+v", got)
	}
	r := proxy.got()[0]
	if r.URL.String() != "http://models.test/v1/models" || r.Header.Get("Authorization") != "Bearer k" {
		t.Fatalf("proxied request = %s %v", r.URL, r.Header)
	}
}

func TestListModelsDropsModelsThatEchoSecrets(t *testing.T) {
	agent := setupList(t)
	srv := newRecorder(t, func(w http.ResponseWriter, r *http.Request) {
		key := r.Header.Get("x-api-key")
		jsonReply(w, 200, fmt.Sprintf(`{"data":[{"id":"ok","display_name":"name %s"},{"id":"id-%s"},{"id":"%s"},{"id":"fine","display_name":"Fine"}],"has_more":false}`,
			key, key, r.Header.Get("X-Secret")))
	})
	storeProvider(t, agent, "gw", map[string]any{
		"api": "anthropic-messages", "baseUrl": srv.URL, "apiKey": "stored-key-value", "headers": map[string]any{"X-Secret": "header-value-long-enough"},
	})
	got := listNow(t, ListModelsRequest{ProviderID: "gw", API: "anthropic-messages", BaseURL: srv.URL})
	if got.Problem != "" || ids(got.Models) != "fine=Fine,ok" {
		t.Fatalf("result = %+v", got)
	}
}

func TestListModelsKeepsIDsWithShortHeaderValues(t *testing.T) {
	agent := setupList(t)
	t.Setenv("GPT", "gpt-env-key-long-enough")
	srv := newRecorder(t, func(w http.ResponseWriter, r *http.Request) {
		jsonReply(w, 200, `{"data":[{"id":"openai/gpt-4o"},{"id":"anthropic/claude-sonnet"},{"id":"$GPT-model"},
			{"id":"echo-`+strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer ")+`"}]}`)
	})
	storeProvider(t, agent, "gw", map[string]any{
		"api": "openai-completions", "baseUrl": srv.URL,
		"headers": map[string]any{"x-portkey-provider": "openai", "x-title": "anthropic"},
	})
	// Header values shorter than minIDSecretLen and the raw "$GPT" text do not
	// hide IDs; the resolved key, 16 bytes or more, still does.
	got := listNow(t, ListModelsRequest{ProviderID: "gw", API: "openai-completions", BaseURL: srv.URL, APIKey: "$GPT"})
	if got.Problem != "" || ids(got.Models) != "$GPT-model,anthropic/claude-sonnet,openai/gpt-4o" {
		t.Fatalf("result = %+v", got)
	}
	if h := srv.got()[0].Header; h.Get("X-Portkey-Provider") != "openai" || h.Get("Authorization") != "Bearer gpt-env-key-long-enough" {
		t.Fatalf("headers = %v", h)
	}
}

func TestListModelsHidesTheTokenOfAStoredAuthorizationHeader(t *testing.T) {
	agent := setupList(t)
	token := "atk-" + strconv.FormatInt(time.Now().UnixNano(), 36) + "-token"
	t.Setenv("ATK_TOK", token)
	srv := newRecorder(t, func(w http.ResponseWriter, r *http.Request) {
		bare := strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer ")
		if strings.HasPrefix(r.URL.Path, "/fail") {
			jsonReply(w, 401, `{"error":{"message":"token `+bare+` rejected"}}`)
			return
		}
		jsonReply(w, 200, `{"data":[{"id":"`+bare+`"},{"id":"m-`+bare+`"},{"id":"ok"}]}`)
	})
	storeProvider(t, agent, "gw", map[string]any{
		"api": "openai-completions", "baseUrl": srv.URL,
		"headers": map[string]any{"Authorization": "Bearer $ATK_TOK"},
	})
	got := listNow(t, ListModelsRequest{ProviderID: "gw", API: "openai-completions", BaseURL: srv.URL})
	if srv.got()[0].Header.Get("Authorization") != "Bearer "+token {
		t.Fatalf("Authorization = %q", srv.got()[0].Header.Get("Authorization"))
	}
	if got.Problem != "" || ids(got.Models) != "ok" {
		t.Fatalf("result = %+v", got)
	}
	got = listNow(t, ListModelsRequest{ProviderID: "gw", API: "openai-completions", BaseURL: srv.URL + "/fail"})
	data, _ := json.Marshal(got)
	if got.Problem != ProblemUnauthorized || strings.Contains(string(data), token) || got.Detail != "token ••• rejected" {
		t.Fatalf("error result = %s", data)
	}
}

// TestListModelsNeverRevealsSecrets runs every outcome against a provider that
// echoes the key and headers in its body, WWW-Authenticate, and a redirect
// Location, and checks that no secret reaches the result, the error, or the log.
func TestListModelsNeverRevealsSecrets(t *testing.T) {
	agent := setupList(t)
	var logs bytes.Buffer
	log.SetOutput(&logs)
	t.Cleanup(func() { log.SetOutput(os.Stderr) })

	key := "sk-brandy-SECRET-" + strconv.FormatInt(time.Now().UnixNano(), 36)
	header := "hv-" + strconv.FormatInt(time.Now().UnixNano()+7, 36)
	t.Setenv("BRANDY_SECRET_KEY", key)
	other := failIfHit(t)
	echo := func(r *http.Request) string {
		return fmt.Sprintf("key=%s bearer=%s x=%s q=%s", r.Header.Get("x-api-key"), r.Header.Get("Authorization"),
			r.Header.Get("X-Secret"), url.QueryEscape(r.Header.Get("x-api-key")))
	}
	srv := newRecorder(t, func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("WWW-Authenticate", `Bearer error="`+echo(r)+`"`)
		mode := strings.Split(strings.Trim(r.URL.Path, "/"), "/")[0]
		switch mode {
		case "e401", "e403", "e404", "e500":
			status, _ := strconv.Atoi(mode[1:])
			body, _ := json.Marshal(map[string]any{"error": map[string]any{"message": echo(r), "type": echo(r)}})
			jsonReply(w, status, string(body))
		case "plain":
			w.WriteHeader(500)
			io.WriteString(w, echo(r))
		case "redirect":
			w.Header().Set("Location", other.URL+"/?"+echo(r))
			w.WriteHeader(http.StatusFound)
		case "bad":
			jsonReply(w, 200, `{"oops":"`+echo(r)+`"}`)
		case "ok":
			body, _ := json.Marshal(map[string]any{"data": []any{
				map[string]any{"id": "m1", "display_name": echo(r)}, map[string]any{"id": echo(r)},
				map[string]any{"id": r.Header.Get("x-api-key")}, map[string]any{"id": "m2"},
			}})
			jsonReply(w, 200, string(body))
		case "message":
			jsonReply(w, 502, `{"message":"Authorization: Bearer `+r.Header.Get("x-api-key")+` rejected"}`)
		}
	})
	storeProvider(t, agent, "gw", map[string]any{
		"api": "anthropic-messages", "baseUrl": srv.URL, "apiKey": "$BRANDY_SECRET_KEY",
		"headers": map[string]any{"X-Secret": header},
	})
	secrets := []string{key, header, url.QueryEscape(key), url.PathEscape(key), url.QueryEscape(header), "u:pw", "q=hidden"}
	modes := []string{"e401", "e403", "e404", "e500", "plain", "redirect", "bad", "ok", "message"}
	for _, typed := range []bool{false, true} {
		for _, mode := range modes {
			req := ListModelsRequest{ProviderID: "gw", API: "anthropic-messages", BaseURL: srv.URL + "/" + mode}
			if typed {
				req.APIKey = key
			}
			got, err := New(nil, nil).ListModels(context.Background(), req)
			data, _ := json.Marshal(got)
			text := string(data)
			if err != nil {
				text += err.Error()
			}
			for _, secret := range secrets {
				if strings.Contains(text, secret) {
					t.Fatalf("%s (typed %v) revealed %q: %s", mode, typed, secret, text)
				}
			}
			if mode == "ok" && ids(got.Models) != "m1,m2" {
				t.Fatalf("ok: %s", text)
			}
		}
	}
	for _, base := range []string{"http://u:pw@" + strings.TrimPrefix(srv.URL, "http://") + "/ok", srv.URL + "/ok?q=hidden#x"} {
		got, err := New(nil, nil).ListModels(context.Background(), ListModelsRequest{Create: true, API: "openai-completions", BaseURL: base, APIKey: key})
		data, _ := json.Marshal(got)
		if err != nil || got.Problem != ProblemInvalidURL {
			t.Fatalf("%s: %s %v", base, data, err)
		}
		for _, secret := range secrets {
			if strings.Contains(string(data), secret) {
				t.Fatalf("revealed %q: %s", secret, data)
			}
		}
	}
	if logs.Len() != 0 {
		t.Fatalf("the list path logged: %q", logs.String())
	}
}
