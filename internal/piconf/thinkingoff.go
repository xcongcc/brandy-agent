package piconf

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"
)

// On the OpenAI Chat Completions API there is no common way to turn thinking
// off. pi sends one of several request fields, chosen by the model's
// compat.thinkingFormat, and with the default "openai" format it sends
// nothing for "off" unless thinkingLevelMap.off names a reasoning_effort
// value. A model that thinks by default then keeps thinking although the
// picker offers "off" (issue #284). PrepareThinkingOff finds the field the
// endpoint obeys and writes it to models.json (ADR-032).

// Statuses of ThinkingOffResult.
const (
	// ThinkingOffReady: models.json needs no change; set "off" as usual.
	ThinkingOffReady = "ready"
	// ThinkingOffConfigured: models.json now tells pi how to turn thinking
	// off. Reload the models, then set "off".
	ThinkingOffConfigured = "configured"
	// ThinkingOffUnsupported: the model kept thinking whatever was sent, so
	// models.json now hides "off" (thinkingLevelMap.off = null). Reload the
	// models and do not set "off".
	ThinkingOffUnsupported = "unsupported"
	// ThinkingOffProblem: the check could not finish. Nothing was written.
	ThinkingOffProblem = "problem"
)

// ThinkingOffResult is the outcome of PrepareThinkingOff. A problem carries a
// ListModelsResult problem code, and for an HTTP answer its status and the
// provider's redacted message. It never contains the key or header values.
type ThinkingOffResult struct {
	Status     string `json:"status"`
	Format     string `json:"format,omitempty"`
	Problem    string `json:"problem,omitempty"`
	HTTPStatus int    `json:"httpStatus,omitempty"`
	Detail     string `json:"detail,omitempty"`
}

// thinkingOffTimeout bounds a whole check; probeTimeout bounds one request.
// Tests shorten them.
var (
	thinkingOffTimeout = 90 * time.Second
	probeTimeout       = 25 * time.Second
)

// probePrompt invites a thinking model to think before it answers.
const probePrompt = "Is 1009 a prime number? Answer yes or no."

// offCandidate is one request field pi can send to turn thinking off, with
// the same field turning it on. A candidate counts only when the endpoint
// thinks with on and answers without thinking with off, so a field the
// endpoint ignores cannot pass because the model skipped thinking once.
type offCandidate struct {
	format  string
	on, off map[string]any
}

// offCandidates are tried in order. "openai" comes first because it keeps
// pi's reasoning_effort values for the other levels.
var offCandidates = []offCandidate{
	{"openai", map[string]any{"reasoning_effort": "high"}, map[string]any{"reasoning_effort": "none"}},
	{"qwen", map[string]any{"enable_thinking": true}, map[string]any{"enable_thinking": false}},
	{"deepseek", map[string]any{"thinking": map[string]any{"type": "enabled"}}, map[string]any{"thinking": map[string]any{"type": "disabled"}}},
	{"qwen-chat-template",
		map[string]any{"chat_template_kwargs": map[string]any{"enable_thinking": true}},
		map[string]any{"chat_template_kwargs": map[string]any{"enable_thinking": false}}},
}

// PrepareThinkingOff makes "off" turn thinking off for a models.json model
// before the session switches to it. It checks only an openai-completions
// reasoning model whose way to turn thinking off is not configured yet and
// whose endpoint pi does not recognise; anything else is ready unchanged.
// The check sends a few short streamed requests and stops reading each at
// the first answer or thinking text. ctx is canceled when the page aborts.
func (s *Service) PrepareThinkingOff(ctx context.Context, provider, model string) (ThinkingOffResult, error) {
	if !validProviderID(provider) || strings.TrimSpace(model) == "" || len(model) > 200 {
		return ThinkingOffResult{}, errors.New("invalid provider or model")
	}
	dir, err := agentDir()
	if err != nil {
		return ThinkingOffResult{}, err
	}
	path := filepath.Join(dir, "models.json")
	root, _, err := readModels(path)
	if err != nil {
		return ThinkingOffResult{}, err
	}
	target, ok := offTarget(root, provider, model)
	if !ok {
		return ThinkingOffResult{Status: ThinkingOffReady}, nil
	}
	plan, problem, err := planList(ListModelsRequest{ProviderID: provider, API: "openai-completions", BaseURL: target.baseURL}, dir, os.LookupEnv)
	if err != nil {
		return ThinkingOffResult{}, err
	}
	if problem != nil {
		return problemResult(*problem), nil
	}
	callCtx, cancel := context.WithTimeout(ctx, thinkingOffTimeout)
	defer cancel()
	client := listClient(dir, os.LookupEnv)
	defer client.CloseIdleConnections()
	result := detectThinkingOff(callCtx, client, plan, model)
	if ctx.Err() != nil {
		return ThinkingOffResult{}, ctx.Err()
	}
	if result.Status != ThinkingOffConfigured && result.Status != ThinkingOffUnsupported {
		return result, nil
	}
	err = withModelsLock(dir, func(path string) error {
		return writeThinkingOff(path, provider, model, target.baseURL, result.Format)
	})
	if errors.Is(err, errOffTargetChanged) {
		// models.json changed during the check; what it says now wins.
		return ThinkingOffResult{Status: ThinkingOffReady}, nil
	}
	if err != nil {
		return ThinkingOffResult{}, err
	}
	return result, nil
}

func problemResult(p ListModelsResult) ThinkingOffResult {
	return ThinkingOffResult{Status: ThinkingOffProblem, Problem: p.Problem, HTTPStatus: p.Status, Detail: p.Detail}
}

type offTargetInfo struct {
	baseURL string
}

// offTarget finds the model in root and reports whether it needs a check:
// an openai-completions model with reasoning, no thinkingLevelMap.off, no
// model or provider compat.thinkingFormat, and an endpoint pi does not give
// its own format. The model's api and baseUrl override the provider's, as
// in pi.
func offTarget(root map[string]any, providerID, modelID string) (offTargetInfo, bool) {
	provider, model := findModel(root, providerID, modelID)
	if model == nil {
		return offTargetInfo{}, false
	}
	api := strings.TrimSpace(stringValue(model["api"]))
	if api == "" {
		api = strings.TrimSpace(stringValue(provider["api"]))
	}
	if api != "openai-completions" || model["reasoning"] != true {
		return offTargetInfo{}, false
	}
	if levels, ok := model["thinkingLevelMap"].(map[string]any); ok {
		if _, has := levels["off"]; has {
			return offTargetInfo{}, false
		}
	} else if _, present := model["thinkingLevelMap"]; present {
		return offTargetInfo{}, false
	}
	if hasThinkingFormat(model["compat"]) || hasThinkingFormat(provider["compat"]) {
		return offTargetInfo{}, false
	}
	base := strings.TrimSpace(stringValue(model["baseUrl"]))
	if base == "" {
		base = strings.TrimSpace(stringValue(provider["baseUrl"]))
	}
	if base == "" || piDetectsThinkingFormat(providerID, base) {
		return offTargetInfo{}, false
	}
	return offTargetInfo{baseURL: base}, true
}

func findModel(root map[string]any, providerID, modelID string) (provider, model map[string]any) {
	providers, _ := root["providers"].(map[string]any)
	provider, _ = providers[providerID].(map[string]any)
	if provider == nil {
		return nil, nil
	}
	list, _ := provider["models"].([]any)
	for _, item := range list {
		if m, ok := item.(map[string]any); ok && stringValue(m["id"]) == modelID {
			return provider, m
		}
	}
	return provider, nil
}

func hasThinkingFormat(compat any) bool {
	if compat == nil {
		return false
	}
	m, ok := compat.(map[string]any)
	if !ok {
		// A compat pi would refuse is not ours to rewrite.
		return true
	}
	_, has := m["thinkingFormat"]
	return has
}

// piDetectsThinkingFormat mirrors detectCompat in pi-ai's
// api/openai-completions.js (1.6 and 1.7): these providers and hosts get a
// format other than "openai", which already turns thinking off. A check
// there would replace pi's choice with a near match.
func piDetectsThinkingFormat(provider, baseURL string) bool {
	switch provider {
	case "deepseek", "ant-ling", "zai", "zai-coding-cn", "together", "openrouter":
		return true
	}
	for _, host := range []string{
		"api.ant-ling.com", "api.z.ai", "open.bigmodel.cn", "api.together.ai", "api.together.xyz", "openrouter.ai",
	} {
		if strings.Contains(baseURL, host) {
			return true
		}
	}
	return strings.Contains(strings.ToLower(baseURL), "deepseek.com")
}

// probeOutcome is what one request showed.
type probeOutcome int

const (
	probeEmpty    probeOutcome = iota // neither thinking nor answer text
	probeThinking                     // thinking text came first
	probeAnswer                       // answer text came, without thinking
	probeRejected                     // the endpoint refused the request body
)

// detectThinkingOff tries offCandidates. It returns configured with the
// first candidate that passes; unsupported when the model thought and no
// off request was answered without thinking; ready when the model never
// thought, so nothing can be learned and sending nothing already works; and
// a problem when no request was accepted or one failed for a reason that is
// not the request body (key, model name, rate limit, network).
func detectThinkingOff(ctx context.Context, client *http.Client, plan *listPlan, model string) ThinkingOffResult {
	var (
		sawThinking, offAnswered, accepted bool
		rejected                           *ListModelsResult
	)
	probe := func(fields map[string]any) (probeOutcome, *ListModelsResult, bool) {
		outcome, problem, err := sendProbe(ctx, client, plan, model, fields)
		if err != nil {
			return 0, problemOf(classifyListError(err)), true
		}
		if problem != nil && outcome != probeRejected {
			return 0, problem, true
		}
		if outcome == probeRejected {
			rejected = problem
		} else {
			accepted = true
		}
		if outcome == probeThinking {
			sawThinking = true
		}
		return outcome, nil, false
	}
	for _, c := range offCandidates {
		off, problem, fatal := probe(c.off)
		if fatal {
			return problemResult(*problem)
		}
		if off != probeAnswer {
			continue
		}
		offAnswered = true
		on, problem, fatal := probe(c.on)
		if fatal {
			return problemResult(*problem)
		}
		if on == probeThinking {
			return ThinkingOffResult{Status: ThinkingOffConfigured, Format: c.format}
		}
	}
	switch {
	case !accepted && rejected != nil:
		return problemResult(*rejected)
	case !accepted:
		return problemResult(*problemOf(ProblemBadResponse))
	case sawThinking && !offAnswered:
		return ThinkingOffResult{Status: ThinkingOffUnsupported}
	}
	return ThinkingOffResult{Status: ThinkingOffReady}
}

// maxProbeBody bounds what one probe reads.
const maxProbeBody = 1 << 20

// sendProbe posts one streamed chat completion with fields added and reads
// until the first thinking or answer text. A 400, 422, or 5xx answer is a
// rejected body; other non-2xx answers are problems.
func sendProbe(ctx context.Context, client *http.Client, plan *listPlan, model string, fields map[string]any) (probeOutcome, *ListModelsResult, error) {
	ctx, cancel := context.WithTimeout(ctx, probeTimeout)
	defer cancel()
	body := map[string]any{
		"model":    model,
		"messages": []any{map[string]any{"role": "user", "content": probePrompt}},
		"stream":   true,
	}
	for key, value := range fields {
		body[key] = value
	}
	data, err := json.Marshal(body)
	if err != nil {
		return 0, nil, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, plan.base.JoinPath("chat", "completions").String(), bytes.NewReader(data))
	if err != nil {
		return 0, problemOf(ProblemInvalidURL), nil
	}
	req.Header = plan.header.Clone()
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "text/event-stream, application/json")
	resp, err := client.Do(req)
	if err != nil {
		return 0, nil, err
	}
	defer resp.Body.Close()
	limited := io.LimitReader(resp.Body, maxProbeBody)
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		raw, _ := io.ReadAll(limited)
		detail := redact(errorMessage(raw), plan.secrets)
		switch {
		case resp.StatusCode == http.StatusBadRequest, resp.StatusCode == http.StatusUnprocessableEntity, resp.StatusCode >= 500:
			return probeRejected, &ListModelsResult{Problem: ProblemHTTPError, Status: resp.StatusCode, Detail: detail}, nil
		case resp.StatusCode == http.StatusUnauthorized, resp.StatusCode == http.StatusForbidden:
			return 0, &ListModelsResult{Problem: ProblemUnauthorized, Status: resp.StatusCode, Detail: detail}, nil
		case resp.StatusCode == http.StatusNotFound:
			return 0, &ListModelsResult{Problem: ProblemNotFound, Status: resp.StatusCode, Detail: detail}, nil
		}
		return 0, &ListModelsResult{Problem: ProblemHTTPError, Status: resp.StatusCode, Detail: detail}, nil
	}
	outcome, err := readProbe(limited)
	if err != nil && ctx.Err() != nil {
		return 0, nil, ctx.Err()
	}
	if err != nil {
		return 0, nil, err
	}
	return outcome, nil, nil
}

// readProbe reads a server-sent event stream of chat completion chunks, or a
// whole chat completion from an endpoint that does not stream.
func readProbe(r io.Reader) (probeOutcome, error) {
	var (
		seen  probeSeen
		whole bytes.Buffer
		sse   bool
	)
	scanner := bufio.NewScanner(r)
	scanner.Buffer(make([]byte, 0, 64<<10), maxProbeBody)
	for scanner.Scan() {
		line := scanner.Bytes()
		if payload, ok := bytes.CutPrefix(line, []byte("data:")); ok {
			sse = true
			payload = bytes.TrimSpace(payload)
			if string(payload) == "[DONE]" {
				break
			}
			var chunk struct {
				Choices []struct {
					Delta map[string]any `json:"delta"`
				} `json:"choices"`
			}
			if json.Unmarshal(payload, &chunk) != nil {
				continue
			}
			for _, choice := range chunk.Choices {
				if outcome, done := seen.add(choice.Delta); done {
					return outcome, nil
				}
			}
			continue
		}
		if !sse {
			whole.Write(line)
			whole.WriteByte('\n')
		}
	}
	if err := scanner.Err(); err != nil {
		return 0, err
	}
	if !sse {
		var completion struct {
			Choices []struct {
				Message map[string]any `json:"message"`
			} `json:"choices"`
		}
		if json.Unmarshal(whole.Bytes(), &completion) == nil {
			for _, choice := range completion.Choices {
				if outcome, done := seen.add(choice.Message); done {
					return outcome, nil
				}
			}
		}
	}
	return seen.end(), nil
}

// probeSeen collects answer text until it shows whether it opens with a
// <think> tag, which an endpoint without a reasoning parser sends as text.
type probeSeen struct {
	content strings.Builder
}

const thinkTag = "<think>"

// reasoningFields are the delta fields pi reads as thinking
// (OPENAI_COMPLETIONS_REASONING_FIELDS in pi-ai).
var reasoningFields = []string{"reasoning_content", "reasoning", "reasoning_text"}

func (s *probeSeen) add(part map[string]any) (probeOutcome, bool) {
	if part == nil {
		return 0, false
	}
	if s.content.Len() == 0 {
		for _, field := range reasoningFields {
			if text, _ := part[field].(string); strings.TrimSpace(text) != "" {
				return probeThinking, true
			}
		}
		if details, _ := part["reasoning_details"].([]any); len(details) > 0 {
			return probeThinking, true
		}
	}
	text, _ := part["content"].(string)
	s.content.WriteString(text)
	trimmed := strings.TrimLeft(s.content.String(), " \t\r\n")
	switch {
	case trimmed == "":
		return 0, false
	case strings.HasPrefix(trimmed, thinkTag):
		return probeThinking, true
	case strings.HasPrefix(thinkTag, trimmed):
		return 0, false // maybe a tag split across chunks
	}
	return probeAnswer, true
}

func (s *probeSeen) end() probeOutcome {
	if strings.TrimSpace(s.content.String()) != "" {
		return probeAnswer
	}
	return probeEmpty
}

var errOffTargetChanged = errors.New("model changed during the thinking check")

// writeThinkingOff records the check's result on the model entry: format
// sets the model's compat.thinkingFormat, plus reasoning_effort "none" for
// "off" with "openai"; an empty format hides "off" with null. It writes
// nothing and returns errOffTargetChanged when the model no longer needs
// the check or moved to another endpoint.
func writeThinkingOff(path, providerID, modelID, baseURL, format string) error {
	root, data, err := readModels(path)
	if err != nil {
		return err
	}
	target, ok := offTarget(root, providerID, modelID)
	if !ok || target.baseURL != baseURL {
		return errOffTargetChanged
	}
	_, model := findModel(root, providerID, modelID)
	levels, _ := model["thinkingLevelMap"].(map[string]any)
	if levels == nil {
		levels = map[string]any{}
	}
	if format == "" {
		levels["off"] = nil
		model["thinkingLevelMap"] = levels
		return writeModels(path, data, root)
	}
	compat, _ := model["compat"].(map[string]any)
	if compat == nil {
		compat = map[string]any{}
	}
	compat["thinkingFormat"] = format
	if format == "openai" {
		compat["supportsReasoningEffort"] = true
		levels["off"] = "none"
		model["thinkingLevelMap"] = levels
	}
	model["compat"] = compat
	return writeModels(path, data, root)
}
