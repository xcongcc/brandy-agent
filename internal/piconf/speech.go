package piconf

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"mime"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync/atomic"
	"time"
	"unicode/utf8"

	"github.com/egoist/mygo"

	"brandy-agent/internal/settings"
)

// Limits of one speech request.
const (
	maxSpeechText     = 4096 // runes, the OpenAI speech API's input limit
	maxSpeechSeconds  = 600  // of PCM audio
	maxSpeechEncoded  = 8 << 20
	maxSpeechError    = 64 << 10
	maxVoicesBody     = 2 << 20
	maxVoices         = 1000
	speechReadSize    = 16 << 10
	defaultSpeechRate = 24000
	minSpeechRate     = 8000
	maxSpeechRate     = 48000
)

// Timeouts of one speech request. Tests shorten them.
var (
	speechHeaderTimeout = 30 * time.Second
	speechReadTimeout   = 15 * time.Second
	voicesTimeout       = 15 * time.Second
)

// Problem codes of a speech request, besides the model-list ones.
const (
	ProblemSpeechIncomplete = "speech_incomplete" // no model or no voice
	ProblemProviderMissing  = "provider_missing"
	ProblemKeyRequired      = "key_required" // a remote address without a key variable
	ProblemBadAudio         = "bad_audio"
)

// Speech audio formats. PCM is 16-bit little-endian mono and arrives in
// parts while the service still synthesizes; MP3 and WAV arrive whole.
const (
	SpeechPCM = "pcm"
	SpeechMP3 = "mp3"
	SpeechWAV = "wav"
)

// SpeechRequest is one text to speak and the connection to speak it with.
// ProviderID names a provider in models.json; without it BaseURL and KeyEnv
// describe a separate service. It never carries a key.
type SpeechRequest struct {
	ProviderID string  `json:"providerId"`
	BaseURL    string  `json:"baseUrl"`
	KeyEnv     string  `json:"keyEnv"`
	Model      string  `json:"model"`
	Voice      string  `json:"voice"`
	Speed      float64 `json:"speed"`
	Text       string  `json:"text"`
	// Session is a voice session opened with SpeechSessionOpen: Text is
	// spoken as its next turn. Empty for the stateless endpoint.
	Session string `json:"session,omitempty"`
}

// SpeechChunk is one part of the audio. The first chunk names the format
// and, for PCM, the sample rate; its Data may be empty.
type SpeechChunk struct {
	Format     string `json:"format,omitempty"`
	SampleRate int    `json:"sampleRate,omitempty"`
	Data       []byte `json:"data"`
}

// SpeechResult reports why a speech request produced no or incomplete audio.
// Problem is empty when all audio was sent.
type SpeechResult struct {
	Problem string `json:"problem,omitempty"`
	Status  int    `json:"status,omitempty"`
	Detail  string `json:"detail,omitempty"`
}

// SpeechVoice is one voice of a service. ID is what a speech request sends;
// Name is what the service calls it, when that differs.
type SpeechVoice struct {
	ID   string `json:"id"`
	Name string `json:"name,omitempty"`
}

// SpeechVoicesResult lists the voices a service reports at GET
// <base>/audio/voices. The endpoint is not part of the OpenAI API, so a
// problem here does not mean speech is unavailable.
type SpeechVoicesResult struct {
	Voices  []SpeechVoice `json:"voices"`
	Problem string        `json:"problem,omitempty"`
	Status  int           `json:"status,omitempty"`
	Detail  string        `json:"detail,omitempty"`
}

// Speak sends req.Text to the speech endpoint and streams the audio to the
// page. ctx is canceled when the page closes the channel, aborts the call,
// or goes away; the request to the service stops with it. Nothing on this
// path is logged.
func (s *Service) Speak(ctx context.Context, req SpeechRequest, chunks *mygo.Channel[SpeechChunk]) (SpeechResult, error) {
	return speak(ctx, req, chunks.Send)
}

func speak(ctx context.Context, req SpeechRequest, emit func(SpeechChunk) error) (SpeechResult, error) {
	text := strings.TrimSpace(req.Text)
	if text == "" || utf8.RuneCountInString(text) > maxSpeechText {
		return SpeechResult{}, errors.New("speech text is empty or too long")
	}
	dir := listAgentDir()
	plan, problem, err := planSpeech(req, dir, os.LookupEnv)
	if err != nil || problem != nil {
		if problem != nil {
			return *problem, nil
		}
		return SpeechResult{}, err
	}
	model, voice := strings.TrimSpace(req.Model), strings.TrimSpace(req.Voice)
	if model == "" || voice == "" {
		return SpeechResult{Problem: ProblemSpeechIncomplete}, nil
	}
	client := speechClient(dir)
	defer client.CloseIdleConnections()
	// A chunk the page did not take ends the call with that error, not with
	// a network problem.
	var sendErr error
	take := func(chunk SpeechChunk) error {
		sendErr = emit(chunk)
		return sendErr
	}
	var result SpeechResult
	if session := strings.TrimSpace(req.Session); session != "" {
		if !sessionIDPattern.MatchString(session) {
			return SpeechResult{}, errors.New("invalid speech session")
		}
		result, err = plan.speakSession(ctx, client, session, model, req.Speed, text, take)
	} else {
		result, err = plan.speak(ctx, client, model, voice, req.Speed, text, take)
	}
	if ctx.Err() != nil {
		return SpeechResult{}, ctx.Err()
	}
	if sendErr != nil {
		return SpeechResult{}, sendErr
	}
	if err != nil {
		return SpeechResult{Problem: classifyListError(err)}, nil
	}
	return result, nil
}

// SpeechVoices asks the service for its voices. A service without the
// endpoint answers not_found; the page then takes a typed voice.
func (s *Service) SpeechVoices(ctx context.Context, req SpeechRequest) (SpeechVoicesResult, error) {
	dir := listAgentDir()
	plan, problem, err := planSpeech(req, dir, os.LookupEnv)
	if err != nil || problem != nil {
		if problem != nil {
			return SpeechVoicesResult{Voices: []SpeechVoice{}, Problem: problem.Problem, Status: problem.Status, Detail: problem.Detail}, nil
		}
		return SpeechVoicesResult{}, err
	}
	callCtx, cancel := context.WithTimeout(ctx, voicesTimeout)
	defer cancel()
	client := speechClient(dir)
	defer client.CloseIdleConnections()
	budget := int64(maxVoicesBody)
	body, failed, err := plan.fetch(callCtx, client, plan.base.JoinPath("audio", "voices"), &budget)
	if ctx.Err() != nil {
		return SpeechVoicesResult{}, ctx.Err()
	}
	switch {
	case err != nil:
		return SpeechVoicesResult{Voices: []SpeechVoice{}, Problem: classifyListError(err)}, nil
	case failed != nil:
		return SpeechVoicesResult{Voices: []SpeechVoice{}, Problem: failed.Problem, Status: failed.Status, Detail: failed.Detail}, nil
	}
	voices, ok := parseVoices(body, plan)
	if !ok {
		return SpeechVoicesResult{Voices: []SpeechVoice{}, Problem: ProblemBadResponse}, nil
	}
	return SpeechVoicesResult{Voices: voices}, nil
}

// speechClient is the model-list client with a longer wait for the response
// headers: a service that does not stream answers only after it synthesized
// the whole text.
func speechClient(agentDir string) *http.Client {
	client := listClient(agentDir, os.LookupEnv)
	if transport, ok := client.Transport.(*http.Transport); ok {
		transport.ResponseHeaderTimeout = speechHeaderTimeout
	}
	return client
}

// planSpeech resolves the connection of a speech request with the rules of
// the model list (ADR-028). A provider's stored key and headers go only to
// its stored base URL. A separate service gets the key of the named
// environment variable, and may go without a key only on this machine.
func planSpeech(req SpeechRequest, agentDir string, lookup func(string) (string, bool)) (*listPlan, *SpeechResult, error) {
	asSpeech := func(plan *listPlan, problem *ListModelsResult, err error) (*listPlan, *SpeechResult, error) {
		if problem != nil {
			return nil, &SpeechResult{Problem: problem.Problem, Status: problem.Status, Detail: problem.Detail}, nil
		}
		return plan, nil, err
	}
	id := strings.TrimSpace(req.ProviderID)
	if id != "" {
		if !validProviderID(id) {
			return nil, nil, errors.New("invalid provider id")
		}
		var entry map[string]any
		if agentDir != "" {
			if root, _, err := readModels(filepath.Join(agentDir, "models.json")); err == nil {
				providers, _ := root["providers"].(map[string]any)
				entry, _ = providers[id].(map[string]any)
			}
		}
		if entry == nil {
			return nil, &SpeechResult{Problem: ProblemProviderMissing}, nil
		}
		// Only the OpenAI shape has /audio/speech. A provider without an
		// API type of its own sets it per model; its base URL still decides.
		if api := strings.TrimSpace(stringValue(entry["api"])); api != "" && api != "openai-completions" && api != "openai-responses" {
			return nil, &SpeechResult{Problem: ProblemUnsupportedAPI}, nil
		}
		return asSpeech(planList(ListModelsRequest{
			ProviderID: id,
			API:        "openai-completions",
			BaseURL:    stringValue(entry["baseUrl"]),
		}, agentDir, lookup))
	}
	keyEnv := strings.TrimSpace(req.KeyEnv)
	if keyEnv != "" && !settings.ValidEnvName(keyEnv) {
		return nil, nil, errors.New("the key must be the name of an environment variable")
	}
	base, ok := parseBaseURL(strings.TrimSpace(req.BaseURL))
	if !ok {
		return nil, &SpeechResult{Problem: ProblemInvalidURL}, nil
	}
	draft := ListModelsRequest{Create: true, API: "openai-completions", BaseURL: base.String()}
	if keyEnv != "" {
		draft.APIKey = "${" + keyEnv + "}"
	} else if !loopbackHost(base.Hostname()) {
		return nil, &SpeechResult{Problem: ProblemKeyRequired}, nil
	}
	return asSpeech(planList(draft, agentDir, lookup))
}

func loopbackHost(host string) bool {
	if strings.EqualFold(host, "localhost") {
		return true
	}
	ip := net.ParseIP(host)
	return ip != nil && ip.IsLoopback()
}

// speak posts one speech request and passes the audio to emit. It asks for
// PCM, which a service can send while it synthesizes, and accepts MP3 or WAV
// from a service that sends those instead.
func (p *listPlan) speak(ctx context.Context, client *http.Client, model, voice string, speed float64, text string, emit func(SpeechChunk) error) (SpeechResult, error) {
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	body := map[string]any{"model": model, "voice": voice, "input": text, "response_format": SpeechPCM}
	if speed >= settings.SpeechSpeedMin && speed <= settings.SpeechSpeedMax && speed != settings.SpeechSpeedDefault {
		body["speed"] = speed
	}
	data, err := json.Marshal(body)
	if err != nil {
		return SpeechResult{}, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, p.base.JoinPath("audio", "speech").String(), bytes.NewReader(data))
	if err != nil {
		return SpeechResult{Problem: ProblemInvalidURL}, nil
	}
	req.Header = p.header.Clone()
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "audio/pcm, audio/*, application/octet-stream")
	resp, err := client.Do(req)
	if err != nil {
		return SpeechResult{}, err
	}
	defer resp.Body.Close()

	// A read that gets nothing for speechReadTimeout ends the request. The
	// timer runs only during a read: the page may take its time to play.
	var stalled atomic.Bool
	idle := time.AfterFunc(speechReadTimeout, func() {
		stalled.Store(true)
		cancel()
	})
	idle.Stop()
	defer idle.Stop()
	read := func(buf []byte) (int, error) {
		idle.Reset(speechReadTimeout)
		n, err := resp.Body.Read(buf)
		idle.Stop()
		if err != nil && stalled.Load() {
			return n, context.DeadlineExceeded
		}
		return n, err
	}

	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		raw, _ := io.ReadAll(io.LimitReader(readerFunc(read), maxSpeechError))
		result := SpeechResult{Problem: ProblemHTTPError, Status: resp.StatusCode, Detail: redact(errorMessage(raw), p.secrets)}
		switch resp.StatusCode {
		case http.StatusUnauthorized, http.StatusForbidden:
			result.Problem = ProblemUnauthorized
		case http.StatusNotFound, http.StatusMethodNotAllowed:
			result.Problem = ProblemNotFound
		}
		return result, nil
	}

	format, rate := speechFormat(resp.Header.Get("Content-Type"))
	if format == "" {
		return SpeechResult{Problem: ProblemBadAudio}, nil
	}
	// A service that ignores response_format may send a file under a
	// generic type. Played as PCM it would be noise, so its header decides.
	head := make([]byte, 0, 4)
	for len(head) < cap(head) {
		n, err := read(head[len(head):cap(head)])
		head = head[:len(head)+n]
		if err != nil {
			if err != io.EOF {
				return SpeechResult{}, err
			}
			break
		}
	}
	if format == SpeechPCM {
		switch {
		case bytes.HasPrefix(head, []byte("RIFF")):
			format = SpeechWAV
		case bytes.HasPrefix(head, []byte("ID3")):
			format = SpeechMP3
		}
	}
	rest := io.MultiReader(bytes.NewReader(head), readerFunc(read))

	if format != SpeechPCM {
		audio, err := io.ReadAll(io.LimitReader(rest, maxSpeechEncoded+1))
		switch {
		case err != nil:
			return SpeechResult{}, err
		case len(audio) > maxSpeechEncoded:
			return SpeechResult{Problem: ProblemTooLarge}, nil
		case len(audio) == 0:
			return SpeechResult{Problem: ProblemBadAudio}, nil
		}
		return SpeechResult{}, emit(SpeechChunk{Format: format, Data: audio})
	}

	if err := emit(SpeechChunk{Format: SpeechPCM, SampleRate: rate, Data: []byte{}}); err != nil {
		return SpeechResult{}, err
	}
	// Chunks hold whole 16-bit samples: an odd byte waits for the next read.
	var (
		buf     = make([]byte, speechReadSize+1)
		pending = 0
		total   = 0
		limit   = rate * 2 * maxSpeechSeconds
	)
	for {
		n, err := rest.Read(buf[pending:])
		n += pending
		whole := n &^ 1
		if whole > 0 {
			total += whole
			if total > limit {
				return SpeechResult{Problem: ProblemTooLarge}, nil
			}
			if sendErr := emit(SpeechChunk{Data: bytes.Clone(buf[:whole])}); sendErr != nil {
				return SpeechResult{}, sendErr
			}
		}
		pending = n - whole
		if pending == 1 {
			buf[0] = buf[whole]
		}
		if err == io.EOF {
			break
		}
		if err != nil {
			return SpeechResult{}, err
		}
	}
	if total == 0 {
		return SpeechResult{Problem: ProblemBadAudio}, nil
	}
	return SpeechResult{}, nil
}

type readerFunc func([]byte) (int, error)

func (f readerFunc) Read(p []byte) (int, error) { return f(p) }

// speechFormat reads the audio format and, for PCM, the sample rate from a
// Content-Type. A missing or generic type is PCM, the format that was asked
// for; "" means a type that is not audio.
func speechFormat(contentType string) (string, int) {
	if strings.TrimSpace(contentType) == "" {
		return SpeechPCM, defaultSpeechRate
	}
	media, params, err := mime.ParseMediaType(contentType)
	if err != nil {
		return "", 0
	}
	switch media {
	case "audio/mpeg", "audio/mp3":
		return SpeechMP3, 0
	case "audio/wav", "audio/x-wav", "audio/wave", "audio/vnd.wave":
		return SpeechWAV, 0
	case "audio/pcm", "audio/x-pcm", "audio/l16", "application/octet-stream":
		for _, name := range []string{"rate", "sample_rate", "sample-rate"} {
			if rate, err := strconv.Atoi(params[name]); err == nil && rate >= minSpeechRate && rate <= maxSpeechRate {
				return SpeechPCM, rate
			}
		}
		return SpeechPCM, defaultSpeechRate
	}
	return "", 0
}

// parseVoices reads a voice list: a top-level array, or an object whose
// "voices", "custom", and "data" arrays are read in that order and joined.
// codec.cpp lists built-in speakers in "voices" and registered ones in
// "custom", with "data" repeating the latter; other services use one of the
// three. An item is an ID, or an object with an "id" or "voice_id" and
// perhaps a "name" or "display_name"; an object with only a name uses it as
// the ID. An ID that is too long, holds control characters, echoes a secret,
// or repeats is dropped; such a name is left out and its voice kept. A voice
// listed again takes the name the first listing lacked. An object with none
// of the arrays is not a voice list.
func parseVoices(body []byte, plan *listPlan) ([]SpeechVoice, bool) {
	var root any
	if json.Unmarshal(bytes.TrimSpace(body), &root) != nil {
		return nil, false
	}
	items, ok := root.([]any)
	if !ok {
		object, _ := root.(map[string]any)
		for _, key := range []string{"voices", "custom", "data"} {
			if list, isList := object[key].([]any); isList {
				items = append(items, list...)
				ok = true
			}
		}
		if !ok {
			return nil, false
		}
	}
	usable := func(text string) bool {
		return text != "" && len(text) <= maxListedIDLen && !hasControl(text) && !plan.hasSecret(text)
	}
	voices := []SpeechVoice{}
	index := map[string]int{}
	for _, item := range items {
		id, _ := item.(string)
		name := ""
		if object, ok := item.(map[string]any); ok {
			for _, key := range []string{"id", "voice_id"} {
				if id = stringValue(object[key]); id != "" {
					break
				}
			}
			for _, key := range []string{"name", "display_name"} {
				if name = stringValue(object[key]); name != "" {
					break
				}
			}
		}
		id, name = strings.TrimSpace(id), strings.TrimSpace(name)
		if id == "" {
			id, name = name, ""
		}
		if !usable(id) {
			continue
		}
		if name == id || !usable(name) {
			name = ""
		}
		if at, listed := index[id]; listed {
			if voices[at].Name == "" {
				voices[at].Name = name
			}
			continue
		}
		if len(voices) == maxVoices {
			continue
		}
		index[id] = len(voices)
		voices = append(voices, SpeechVoice{ID: id, Name: name})
	}
	return voices, true
}
