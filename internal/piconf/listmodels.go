package piconf

import (
	"bytes"
	"context"
	"crypto/tls"
	"crypto/x509"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"golang.org/x/net/http/httpguts"
)

// Limits of one ListModels call (ADR-028).
const (
	maxListBody       = 16 << 20 // total bytes read, across all pages
	maxListPages      = 10       // Anthropic pages
	maxListedModels   = 5000
	maxListedIDLen    = 200
	maxListDetail     = 300 // runes
	anthropicPageSize = "1000"
	anthropicVersion  = "2023-06-01"
	// minIDSecretLen is the shortest resolved key or header value that drops a
	// listed ID containing it. Gateway headers carry provider names
	// ("anthropic"), not secrets; real keys and tokens are longer.
	minIDSecretLen = 16
)

// listTimeout bounds a whole ListModels call. Tests shorten it.
var listTimeout = 20 * time.Second

// Problem codes of ListModelsResult. The page maps each to a message.
const (
	ProblemUnsupportedAPI = "unsupported_api"
	ProblemInvalidURL     = "invalid_url"
	ProblemMissingEnv     = "missing_env"
	ProblemCommandValue   = "command_value"
	ProblemKeyHostChanged = "key_host_changed"
	ProblemInvalidKey     = "invalid_key"
	ProblemBadConfig      = "bad_config"
	ProblemTimeout        = "timeout"
	ProblemNetwork        = "network"
	ProblemTLS            = "tls"
	ProblemRedirect       = "redirect"
	ProblemUnauthorized   = "unauthorized"
	ProblemNotFound       = "not_found"
	ProblemHTTPError      = "http_error"
	ProblemBadResponse    = "bad_response"
	ProblemTooLarge       = "too_large"
	ProblemEmpty          = "empty"
)

// HintAnthropicV1 marks a not_found answer for an Anthropic base URL that
// ends in /v1: the Anthropic SDK adds /v1 itself.
const HintAnthropicV1 = "anthropic_v1"

// ListModelsRequest is the draft of the provider form. An empty APIKey on an
// existing provider uses the stored key, but only for the stored base URL's origin.
type ListModelsRequest struct {
	ProviderID string `json:"providerId"`
	Create     bool   `json:"create"`
	API        string `json:"api"`
	BaseURL    string `json:"baseUrl"`
	APIKey     string `json:"apiKey"`
	ClearKey   bool   `json:"clearKey"`
}

// ListedModel is one model the endpoint reported. Name is set when the
// endpoint gives one (Anthropic display_name). ContextWindow, MaxTokens, and
// Reasoning are the parameters the endpoint declares (listparams.go); zero or
// false means not declared or invalid, and Issues says which were invalid.
// Input is the declared input modalities, empty when the endpoint declares
// none.
type ListedModel struct {
	ID            string       `json:"id"`
	Name          string       `json:"name,omitempty"`
	ContextWindow int          `json:"contextWindow,omitempty"`
	MaxTokens     int          `json:"maxTokens,omitempty"`
	Reasoning     bool         `json:"reasoning,omitempty"`
	Input         []string     `json:"input,omitempty"`
	Issues        []ParamIssue `json:"issues,omitempty"`
}

// ListModelsResult carries either models or a problem code; it never contains
// the key, header values, URL user info, or the URL's query.
type ListModelsResult struct {
	Models  []ListedModel `json:"models"`
	Problem string        `json:"problem,omitempty"`
	// Status is the HTTP status of an unauthorized, not_found, or http_error problem.
	Status int `json:"status,omitempty"`
	// Detail is the provider's own error message, redacted, or the name of a
	// missing environment variable.
	Detail string `json:"detail,omitempty"`
	// Hint is "anthropic_v1" (HintAnthropicV1) or empty.
	Hint string `json:"hint,omitempty"`
	// Truncated reports that the endpoint listed more than the models returned.
	Truncated bool `json:"truncated,omitempty"`
}

// ListModels asks the provider's model-list endpoint. ctx is canceled when the
// page aborts the call or closes; a canceled call returns ctx.Err().
func (s *Service) ListModels(ctx context.Context, req ListModelsRequest) (ListModelsResult, error) {
	dir := listAgentDir()
	plan, problem, err := planList(req, dir, os.LookupEnv)
	if err != nil || problem != nil {
		if problem != nil {
			return *problem, nil
		}
		return ListModelsResult{}, err
	}
	callCtx, cancel := context.WithTimeout(ctx, listTimeout)
	defer cancel()
	client := listClient(dir, os.LookupEnv)
	defer client.CloseIdleConnections()
	result, err := plan.run(callCtx, client)
	if ctx.Err() != nil {
		return ListModelsResult{}, ctx.Err()
	}
	if err != nil {
		result = ListModelsResult{Problem: classifyListError(err)}
	}
	if result.Models == nil {
		result.Models = []ListedModel{}
	}
	return result, nil
}

// listAgentDir is pi's agent directory or "" when it is not known; the
// list then has no stored provider and no settings proxy.
func listAgentDir() string {
	dir, err := agentDir()
	if err != nil {
		return ""
	}
	return dir
}

// listPlan is a checked request: the endpoint shape, the base URL, and the
// headers to send.
type listPlan struct {
	anthropic bool
	base      *url.URL
	header    http.Header
	// secrets are redacted from a provider's message: every key and header
	// text, raw and resolved, of at least 4 bytes, with escaped forms.
	secrets []string
	// idSecrets drop a listed ID or name: only the resolved key and resolved
	// stored header values of at least minIDSecretLen bytes, with escaped forms, so a short
	// header such as "openai" does not hide "openai/gpt-4o".
	idSecrets []string
}

func problemOf(code string) *ListModelsResult {
	return &ListModelsResult{Models: []ListedModel{}, Problem: code}
}

// planList validates the draft and resolves the key and stored headers. It
// sends nothing. lookup reads environment variables.
func planList(req ListModelsRequest, agentDir string, lookup func(string) (string, bool)) (*listPlan, *ListModelsResult, error) {
	id := strings.TrimSpace(req.ProviderID)
	api := strings.TrimSpace(req.API)
	baseURL := strings.TrimSpace(req.BaseURL)
	typedKey := strings.TrimSpace(req.APIKey)
	if (!req.Create && !validProviderID(id)) || len(id) > 80 {
		return nil, nil, errors.New("invalid provider id")
	}
	if len(api) > 80 || len(typedKey) > 8192 {
		return nil, nil, errors.New("provider field is too long")
	}
	plan := &listPlan{}
	switch api {
	case "openai-completions", "openai-responses":
	case "anthropic-messages":
		plan.anthropic = true
	default:
		return nil, problemOf(ProblemUnsupportedAPI), nil
	}
	base, ok := parseBaseURL(baseURL)
	if !ok {
		return nil, problemOf(ProblemInvalidURL), nil
	}
	plan.base = base

	// The stored entry, read only for an existing provider. Its key and
	// headers belong to its base URL's origin.
	var entry map[string]any
	sameOrigin := false
	if !req.Create && agentDir != "" {
		if root, _, err := readModels(filepath.Join(agentDir, "models.json")); err == nil {
			providers, _ := root["providers"].(map[string]any)
			entry, _ = providers[id].(map[string]any)
		}
		if entry != nil {
			if stored, ok := parseBaseURL(strings.TrimSpace(stringValue(entry["baseUrl"]))); ok {
				sameOrigin = urlOrigin(stored) == urlOrigin(base)
			}
		}
	}

	var key string
	switch {
	case typedKey != "":
		plan.secrets = append(plan.secrets, typedKey)
		value := resolveConfigValue(typedKey, lookup)
		if problem := valueProblem(value); problem != nil {
			return nil, problem, nil
		}
		key = value.Value
	case req.ClearKey || entry == nil:
	default:
		raw, _ := entry["apiKey"].(string)
		if raw == "" {
			break
		}
		if !sameOrigin {
			return nil, problemOf(ProblemKeyHostChanged), nil
		}
		plan.secrets = append(plan.secrets, raw)
		value := resolveConfigValue(raw, lookup)
		if problem := valueProblem(value); problem != nil {
			return nil, problem, nil
		}
		key = value.Value
	}
	var resolved []string
	if key != "" {
		resolved = append(resolved, key)
		plan.secrets = append(plan.secrets, key)
		if !httpguts.ValidHeaderFieldValue(key) {
			return nil, problemOf(ProblemInvalidKey), nil
		}
	}

	header := http.Header{}
	header.Set("Accept", "application/json")
	header.Set("User-Agent", "brandy-agent")
	if plan.anthropic {
		header.Set("anthropic-version", anthropicVersion)
		if key != "" {
			header.Set("x-api-key", key)
		}
	} else if key != "" {
		header.Set("Authorization", "Bearer "+key)
	}

	// Stored headers and authHeader follow the stored origin, whatever the
	// key's source; they are applied last, as pi merges them last.
	if entry != nil && sameOrigin {
		if entry["authHeader"] == true && key != "" {
			header.Set("Authorization", "Bearer "+key)
		}
		if raw, exists := entry["headers"]; exists {
			stored, ok := raw.(map[string]any)
			if !ok {
				return nil, problemOf(ProblemBadConfig), nil
			}
			names := make([]string, 0, len(stored))
			for name := range stored {
				names = append(names, name)
			}
			sort.Strings(names)
			for _, name := range names {
				text, ok := stored[name].(string)
				if !ok || !httpguts.ValidHeaderFieldName(name) {
					return nil, problemOf(ProblemBadConfig), nil
				}
				plan.secrets = append(plan.secrets, text)
				value := resolveConfigValue(text, lookup)
				if problem := valueProblem(value); problem != nil {
					return nil, problem, nil
				}
				// A value such as "Bearer <token>" also hides its parts, so a
				// provider cannot echo the bare token.
				parts := append([]string{value.Value}, strings.Fields(value.Value)...)
				plan.secrets = append(plan.secrets, parts...)
				resolved = append(resolved, parts...)
				if !httpguts.ValidHeaderFieldValue(value.Value) {
					return nil, problemOf(ProblemBadConfig), nil
				}
				header.Set(name, value.Value)
			}
		}
	}
	plan.header = header
	plan.secrets = secretForms(plan.secrets, 4)
	plan.idSecrets = secretForms(resolved, minIDSecretLen)
	return plan, nil, nil
}

func valueProblem(value configValue) *ListModelsResult {
	switch {
	case value.Command:
		return problemOf(ProblemCommandValue)
	case value.MissingEnv != "":
		problem := problemOf(ProblemMissingEnv)
		problem.Detail = value.MissingEnv
		return problem
	}
	return nil
}

// parseBaseURL accepts an absolute http or https URL with a host, no user
// info, and no fragment. Go would send user info as Basic auth.
func parseBaseURL(raw string) (*url.URL, bool) {
	if raw == "" || len(raw) > 2048 {
		return nil, false
	}
	u, err := url.Parse(raw)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Opaque != "" ||
		u.Hostname() == "" || u.User != nil || u.Fragment != "" || strings.Contains(raw, "#") {
		return nil, false
	}
	return u, true
}

// secretForms returns each value of at least minLen bytes with its URL-escaped
// forms, longest first, so redaction replaces a whole secret before a part.
func secretForms(values []string, minLen int) []string {
	seen := map[string]bool{}
	var out []string
	for _, value := range values {
		for _, form := range []string{value, url.QueryEscape(value), url.PathEscape(value)} {
			if len(value) >= minLen && len(form) >= minLen && !seen[form] {
				seen[form] = true
				out = append(out, form)
			}
		}
	}
	sort.Slice(out, func(i, j int) bool { return len(out[i]) > len(out[j]) })
	return out
}

func (p *listPlan) run(ctx context.Context, client *http.Client) (ListModelsResult, error) {
	budget := int64(maxListBody)
	collected := map[string]ListedModel{}
	truncated := false
	after := ""
	pages := 1
	if p.anthropic {
		pages = maxListPages
	}
	for page := 0; page < pages; page++ {
		target := p.base.JoinPath("models")
		if p.anthropic {
			target = p.base.JoinPath("v1", "models")
			query := target.Query()
			query.Set("limit", anthropicPageSize)
			if after != "" {
				query.Set("after_id", after)
			}
			target.RawQuery = query.Encode()
		}
		body, problem, err := p.fetch(ctx, client, target, &budget)
		if err != nil {
			return ListModelsResult{}, err
		}
		if problem != nil {
			return *problem, nil
		}
		listed, next, more, ok := parseModelList(body, p.anthropic)
		if !ok {
			return *problemOf(ProblemBadResponse), nil
		}
		for _, model := range listed {
			if !p.addModel(collected, model) {
				continue
			}
			if len(collected) > maxListedModels {
				truncated = true
				break
			}
		}
		if truncated || !p.anthropic || !more {
			break
		}
		if next == "" || next == after {
			break
		}
		if page == pages-1 {
			truncated = true
			break
		}
		after = next
	}
	if len(collected) == 0 {
		return *problemOf(ProblemEmpty), nil
	}
	models := make([]ListedModel, 0, len(collected))
	for _, model := range collected {
		models = append(models, model)
	}
	sort.Slice(models, func(i, j int) bool { return models[i].ID < models[j].ID })
	if len(models) > maxListedModels {
		models = models[:maxListedModels]
	}
	return ListModelsResult{Models: models, Truncated: truncated}, nil
}

// addModel cleans one listed model and adds it unless its ID is invalid,
// already listed, or contains the resolved key or a resolved header value of
// at least minIDSecretLen bytes, so an echoing provider cannot hand the stored key to the
// page. A name with such a value or a control character is dropped. The
// declared parameters are numbers and a flag; an issue's number text is
// dropped if it contains such a value.
func (p *listPlan) addModel(collected map[string]ListedModel, model ListedModel) bool {
	id := strings.TrimSpace(model.ID)
	if id == "" || len(id) > maxListedIDLen || hasControl(id) || p.hasSecret(id) {
		return false
	}
	if _, exists := collected[id]; exists {
		return false
	}
	name := strings.TrimSpace(model.Name)
	if len(name) > maxListedIDLen || hasControl(name) || p.hasSecret(name) {
		name = ""
	}
	model.ID, model.Name = id, name
	for i := range model.Issues {
		if p.hasSecret(model.Issues[i].Value) {
			model.Issues[i].Value = ""
		}
	}
	collected[id] = model
	return true
}

func (p *listPlan) hasSecret(text string) bool {
	for _, secret := range p.idSecrets {
		if strings.Contains(text, secret) {
			return true
		}
	}
	return false
}

func hasControl(text string) bool {
	return strings.IndexFunc(text, unicode.IsControl) >= 0 || !utf8.ValidString(text)
}

// fetch sends one GET and reads at most budget bytes of a 2xx body. A non-2xx
// answer becomes a problem with a redacted detail.
func (p *listPlan) fetch(ctx context.Context, client *http.Client, target *url.URL, budget *int64) ([]byte, *ListModelsResult, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, target.String(), nil)
	if err != nil {
		return nil, problemOf(ProblemInvalidURL), nil
	}
	req.Header = p.header.Clone()
	resp, err := client.Do(req)
	if err != nil {
		return nil, nil, err
	}
	defer resp.Body.Close()
	data, err := io.ReadAll(io.LimitReader(resp.Body, *budget+1))
	if err != nil {
		return nil, nil, err
	}
	if int64(len(data)) > *budget {
		return nil, problemOf(ProblemTooLarge), nil
	}
	*budget -= int64(len(data))
	if resp.StatusCode >= 200 && resp.StatusCode < 300 {
		return data, nil, nil
	}
	var problem *ListModelsResult
	switch resp.StatusCode {
	case http.StatusUnauthorized, http.StatusForbidden:
		problem = problemOf(ProblemUnauthorized)
	case http.StatusNotFound, http.StatusMethodNotAllowed:
		problem = problemOf(ProblemNotFound)
		if p.anthropic && strings.HasSuffix(strings.TrimRight(p.base.Path, "/"), "/v1") {
			problem.Hint = HintAnthropicV1
		}
	default:
		problem = problemOf(ProblemHTTPError)
	}
	problem.Status = resp.StatusCode
	problem.Detail = redact(errorMessage(data), p.secrets)
	return nil, problem, nil
}

// parseModelList reads an OpenAI list ({"data":[{"id"}]} or a top-level
// array of {"id"}) or an Anthropic page ({"data":[{"id","display_name"}],
// "has_more","last_id"}). Items without a string id are skipped. Numbers are
// read as json.Number so declaredParams sees their exact text.
func parseModelList(body []byte, anthropic bool) (models []ListedModel, next string, more bool, ok bool) {
	var items []json.RawMessage
	trimmed := bytes.TrimSpace(body)
	if !anthropic && len(trimmed) > 0 && trimmed[0] == '[' {
		if json.Unmarshal(trimmed, &items) != nil {
			return nil, "", false, false
		}
	} else {
		var page struct {
			Data    *[]json.RawMessage `json:"data"`
			HasMore bool               `json:"has_more"`
			LastID  string             `json:"last_id"`
		}
		if json.Unmarshal(trimmed, &page) != nil || page.Data == nil {
			return nil, "", false, false
		}
		items, next, more = *page.Data, page.LastID, page.HasMore
	}
	for _, raw := range items {
		var item map[string]any
		decoder := json.NewDecoder(bytes.NewReader(raw))
		decoder.UseNumber()
		if decoder.Decode(&item) != nil {
			continue
		}
		id, _ := item["id"].(string)
		if id == "" {
			continue
		}
		model := ListedModel{ID: id}
		model.ContextWindow, model.MaxTokens, model.Reasoning, model.Issues = declaredParams(item)
		model.Input = declaredInput(item)
		if anthropic {
			model.Name, _ = item["display_name"].(string)
		}
		models = append(models, model)
	}
	return models, next, more, true
}

// errorMessage takes the provider's own message from a JSON error body:
// error.message, a string error, a top-level message, or error.type.
func errorMessage(body []byte) string {
	var root map[string]any
	if json.Unmarshal(bytes.TrimSpace(body), &root) != nil {
		return ""
	}
	switch value := root["error"].(type) {
	case string:
		return value
	case map[string]any:
		if text, ok := value["message"].(string); ok && text != "" {
			return text
		}
		if text, ok := root["message"].(string); ok && text != "" {
			return text
		}
		text, _ := value["type"].(string)
		return text
	}
	text, _ := root["message"].(string)
	return text
}

var (
	bearerPattern = regexp.MustCompile(`(?i)\bbearer\s+[A-Za-z0-9._~+/=-]+`)
	skKeyPattern  = regexp.MustCompile(`\bsk-[A-Za-z0-9_-]{17,}`)
)

// redact removes every secret and its URL-escaped forms, Bearer tokens, and
// sk- style keys from a provider's message, replaces control characters with
// spaces, and keeps at most maxListDetail runes.
func redact(text string, secrets []string) string {
	for _, secret := range secrets {
		text = strings.ReplaceAll(text, secret, "•••")
	}
	text = bearerPattern.ReplaceAllString(text, "Bearer •••")
	text = skKeyPattern.ReplaceAllString(text, "•••")
	text = strings.Map(func(r rune) rune {
		if unicode.IsControl(r) || r == utf8.RuneError {
			return ' '
		}
		return r
	}, text)
	text = strings.Join(strings.Fields(text), " ")
	if utf8.RuneCountInString(text) > maxListDetail {
		text = string([]rune(text)[:maxListDetail-1]) + "…"
	}
	return text
}

// classifyListError maps a request error to a problem code. The error text,
// which names the URL, is never returned.
func classifyListError(err error) string {
	var (
		unknownAuthority x509.UnknownAuthorityError
		invalidCert      x509.CertificateInvalidError
		hostname         x509.HostnameError
		verify           *tls.CertificateVerificationError
		record           tls.RecordHeaderError
		alert            tls.AlertError
		netErr           net.Error
	)
	switch {
	case errors.Is(err, errRedirect):
		return ProblemRedirect
	case errors.Is(err, context.DeadlineExceeded):
		return ProblemTimeout
	case errors.As(err, &unknownAuthority), errors.As(err, &invalidCert), errors.As(err, &hostname),
		errors.As(err, &verify), errors.As(err, &record), errors.As(err, &alert):
		return ProblemTLS
	case errors.As(err, &netErr) && netErr.Timeout():
		return ProblemTimeout
	}
	return ProblemNetwork
}
