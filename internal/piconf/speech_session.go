package piconf

import (
	"bufio"
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"os"
	"regexp"
	"strings"
	"sync/atomic"
	"time"

	"brandy-agent/internal/settings"
)

// Voice sessions are a codec.cpp extension (MOSS-TTS-Realtime), not part of
// the OpenAI API: GET <base>/audio/capabilities says whether the service has
// them. A session keeps the text and audio of its earlier turns as context,
// so the parts of one reply read in one session keep their intonation across
// the joins, where independent /audio/speech requests each start afresh.
//
// brandy opens one session for one reply and closes it when the reply has
// been read or is stopped. It sends no user text and no earlier reply, so a
// session holds nothing but the reply being read.

// ProblemSpeechSession is a turn the session could not speak. The page reads
// that part, and the rest of the reply, with the stateless endpoint.
const ProblemSpeechSession = "speech_session"

const (
	maxSessionReply = 64 << 10
	// One SSE line carries one piece of audio as base64, about 32 KiB for
	// half a second of PCM.
	maxSessionLine     = 4 << 20
	sessionCloseTries  = 8
	sessionPCMRate     = 24000
	sessionEventDelta  = "speech.audio.delta"
	sessionEventDone   = "speech.audio.done"
	sessionEventFailed = "error"
)

var (
	sessionTimeout = 15 * time.Second
	// A turn that was canceled stays active until the service has written
	// its next piece of audio, and a session cannot be deleted before that.
	sessionCloseWait = 300 * time.Millisecond
	// A session ID goes into the request path. codec.cpp's look like "tts_…".
	sessionIDPattern = regexp.MustCompile(`^[A-Za-z0-9_.-]{1,128}$`)
)

// SpeechSessionResult is the session opened for a reply. An empty ID means
// there is none, and the reply is read with the stateless endpoint, which
// also reports what is wrong with the connection, if anything is. Supported
// is false only when the service answered that it has no sessions: the page
// then need not ask again. A service that could not say, because it was
// unreachable, busy, or failing, is asked again at the next read.
type SpeechSessionResult struct {
	ID        string `json:"id"`
	Supported bool   `json:"supported"`
}

// SpeechSessionOpen opens a voice session bound to req.Voice when the
// service offers them. It is not an error for a service to have none.
func (s *Service) SpeechSessionOpen(ctx context.Context, req SpeechRequest) (SpeechSessionResult, error) {
	dir := listAgentDir()
	plan, problem, err := planSpeech(req, dir, os.LookupEnv)
	voice := strings.TrimSpace(req.Voice)
	if err != nil || problem != nil || voice == "" {
		return SpeechSessionResult{}, err
	}
	ctx, cancel := context.WithTimeout(ctx, sessionTimeout)
	defer cancel()
	client := speechClient(dir)
	defer client.CloseIdleConnections()

	status, raw, err := plan.sessionCall(ctx, client, http.MethodGet, []string{"audio", "capabilities"}, nil)
	var caps struct {
		Sessions bool `json:"sessions"`
	}
	switch {
	case err != nil:
		return SpeechSessionResult{Supported: true}, ctx.Err()
	case status == http.StatusNotFound, status == http.StatusMethodNotAllowed, status == http.StatusNotImplemented:
		// No such endpoint: an OpenAI-compatible service without the extension.
		return SpeechSessionResult{}, nil
	case status != http.StatusOK:
		// 503 while a model loads, 429, a gateway error: not an answer.
		return SpeechSessionResult{Supported: true}, nil
	case json.Unmarshal(raw, &caps) != nil || !caps.Sessions:
		return SpeechSessionResult{}, nil
	}
	status, raw, err = plan.sessionCall(ctx, client, http.MethodPost, []string{"audio", "sessions"}, map[string]any{"voice": voice})
	var opened struct {
		ID string `json:"id"`
	}
	if err != nil || status != http.StatusOK || json.Unmarshal(raw, &opened) != nil || !sessionIDPattern.MatchString(opened.ID) || plan.hasSecret(opened.ID) {
		return SpeechSessionResult{Supported: true}, ctx.Err()
	}
	return SpeechSessionResult{ID: opened.ID, Supported: true}, nil
}

// SpeechSessionClose cancels the session's turn, if one is active, and
// deletes the session. It is best effort: a session left behind expires on
// the service after it has been idle.
func (s *Service) SpeechSessionClose(ctx context.Context, req SpeechRequest) error {
	id := strings.TrimSpace(req.Session)
	if !sessionIDPattern.MatchString(id) {
		return errors.New("invalid speech session")
	}
	dir := listAgentDir()
	plan, problem, err := planSpeech(req, dir, os.LookupEnv)
	if err != nil || problem != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(ctx, sessionTimeout)
	defer cancel()
	client := speechClient(dir)
	defer client.CloseIdleConnections()
	_, _, _ = plan.sessionCall(ctx, client, http.MethodPost, []string{"audio", "sessions", id, "cancel"}, nil)
	for try := 0; try < sessionCloseTries; try++ {
		status, _, err := plan.sessionCall(ctx, client, http.MethodDelete, []string{"audio", "sessions", id}, nil)
		if err != nil || status != http.StatusConflict {
			return nil
		}
		select {
		case <-ctx.Done():
			return nil
		case <-time.After(sessionCloseWait):
		}
	}
	return nil
}

// sessionCall sends one small JSON request of the session API and returns
// the status and at most maxSessionReply of the body.
func (p *listPlan) sessionCall(ctx context.Context, client *http.Client, method string, path []string, body any) (int, []byte, error) {
	var payload io.Reader
	if body != nil {
		data, err := json.Marshal(body)
		if err != nil {
			return 0, nil, err
		}
		payload = bytes.NewReader(data)
	}
	req, err := http.NewRequestWithContext(ctx, method, p.base.JoinPath(path...).String(), payload)
	if err != nil {
		return 0, nil, err
	}
	req.Header = p.header.Clone()
	req.Header.Set("Accept", "application/json")
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	resp, err := client.Do(req)
	if err != nil {
		return 0, nil, err
	}
	defer resp.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(resp.Body, maxSessionReply))
	return resp.StatusCode, raw, err
}

// speakSession speaks text as the next turn of a session. It asks for
// server-sent events: a turn that runs past the service's limit for one
// turn is cut off mid-stream, and only the event stream says so.
func (p *listPlan) speakSession(ctx context.Context, client *http.Client, session, model string, speed float64, text string, emit func(SpeechChunk) error) (SpeechResult, error) {
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	body := map[string]any{"model": model, "input": text, "response_format": SpeechPCM, "stream_format": "sse"}
	if speed >= settings.SpeechSpeedMin && speed <= settings.SpeechSpeedMax && speed != settings.SpeechSpeedDefault {
		body["speed"] = speed
	}
	data, err := json.Marshal(body)
	if err != nil {
		return SpeechResult{}, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, p.base.JoinPath("audio", "sessions", session, "speech").String(), bytes.NewReader(data))
	if err != nil {
		return SpeechResult{Problem: ProblemInvalidURL}, nil
	}
	req.Header = p.header.Clone()
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "text/event-stream")
	resp, err := client.Do(req)
	if err != nil {
		return SpeechResult{}, err
	}
	defer resp.Body.Close()

	// As in speak: the timer runs only during a read.
	var stalled atomic.Bool
	idle := time.AfterFunc(speechReadTimeout, func() {
		stalled.Store(true)
		cancel()
	})
	idle.Stop()
	defer idle.Stop()
	read := readerFunc(func(buf []byte) (int, error) {
		idle.Reset(speechReadTimeout)
		n, err := resp.Body.Read(buf)
		idle.Stop()
		if err != nil && stalled.Load() {
			return n, context.DeadlineExceeded
		}
		return n, err
	})

	failed := func(status int, message string) SpeechResult {
		return SpeechResult{Problem: ProblemSpeechSession, Status: status, Detail: redact(message, p.secrets)}
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		raw, _ := io.ReadAll(io.LimitReader(read, maxSpeechError))
		if resp.StatusCode == http.StatusUnauthorized || resp.StatusCode == http.StatusForbidden {
			return SpeechResult{Problem: ProblemUnauthorized, Status: resp.StatusCode, Detail: redact(errorMessage(raw), p.secrets)}, nil
		}
		return failed(resp.StatusCode, errorMessage(raw)), nil
	}

	var (
		lines   = bufio.NewScanner(read)
		started = false
		odd     []byte
		total   = 0
		limit   = sessionPCMRate * 2 * maxSpeechSeconds
	)
	lines.Buffer(make([]byte, 0, 64<<10), maxSessionLine)
	for lines.Scan() {
		payload, isData := bytes.CutPrefix(lines.Bytes(), []byte("data:"))
		if !isData {
			continue
		}
		var event struct {
			Type  string `json:"type"`
			Audio string `json:"audio"`
			Error struct {
				Message string `json:"message"`
			} `json:"error"`
		}
		if json.Unmarshal(bytes.TrimSpace(payload), &event) != nil {
			continue
		}
		switch event.Type {
		case sessionEventFailed:
			return failed(0, event.Error.Message), nil
		case sessionEventDone:
			if total == 0 {
				return failed(0, ""), nil
			}
			return SpeechResult{}, nil
		case sessionEventDelta:
			audio, err := base64.StdEncoding.DecodeString(event.Audio)
			if err != nil {
				return failed(0, ""), nil
			}
			// Chunks hold whole 16-bit samples: an odd byte waits for the next event.
			audio = append(odd, audio...)
			whole := len(audio) &^ 1
			odd = bytes.Clone(audio[whole:])
			if whole == 0 {
				continue
			}
			if total += whole; total > limit {
				return SpeechResult{Problem: ProblemTooLarge}, nil
			}
			if !started {
				started = true
				if err := emit(SpeechChunk{Format: SpeechPCM, SampleRate: sessionPCMRate, Data: []byte{}}); err != nil {
					return SpeechResult{}, err
				}
			}
			if err := emit(SpeechChunk{Data: audio[:whole]}); err != nil {
				return SpeechResult{}, err
			}
		}
	}
	if err := lines.Err(); err != nil {
		if errors.Is(err, bufio.ErrTooLong) {
			return failed(0, ""), nil
		}
		return SpeechResult{}, err
	}
	// The stream ended without saying it was done: the turn was cut off.
	return failed(0, ""), nil
}
