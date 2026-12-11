package piconf

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"sync"
	"testing"
	"time"
)

// sessionServer is a service with voice sessions, shaped like codec.cpp's.
type sessionServer struct {
	*recorder
	mu      sync.Mutex
	bodies  map[string]map[string]any
	busy    int // DELETE answers 409 this many times
	deleted bool
	turn    func(w http.ResponseWriter)
}

func sse(w http.ResponseWriter, events ...string) {
	w.Header().Set("Content-Type", "text/event-stream")
	for _, event := range events {
		fmt.Fprintf(w, "data: %s\n\n", event)
		w.(http.Flusher).Flush()
	}
}

func audioEvent(pcm []byte) string {
	return `{"type":"speech.audio.delta","audio":"` + base64.StdEncoding.EncodeToString(pcm) + `"}`
}

func newSessionServer(t *testing.T) *sessionServer {
	t.Helper()
	s := &sessionServer{bodies: map[string]map[string]any{}}
	s.recorder = newRecorder(t, func(w http.ResponseWriter, r *http.Request) {
		key := r.Method + " " + r.URL.Path
		var body map[string]any
		json.NewDecoder(r.Body).Decode(&body)
		s.mu.Lock()
		s.bodies[key] = body
		s.mu.Unlock()
		switch key {
		case "GET /v1/audio/capabilities":
			jsonReply(w, 200, `{"sessions":true,"incremental_text":true,"context_size":8192}`)
		case "POST /v1/audio/sessions":
			jsonReply(w, 200, `{"id":"tts_abc","object":"audio.session","context_size":8192}`)
		case "POST /v1/audio/sessions/tts_abc/speech":
			s.turn(w)
		case "POST /v1/audio/sessions/tts_abc/cancel":
			jsonReply(w, 200, `{"ok":true}`)
		case "DELETE /v1/audio/sessions/tts_abc":
			s.mu.Lock()
			busy := s.busy > 0
			if busy {
				s.busy--
			} else {
				s.deleted = true
			}
			s.mu.Unlock()
			if busy {
				jsonReply(w, 409, `{"error":{"message":"voice session has an active turn"}}`)
				return
			}
			jsonReply(w, 200, `{"deleted":true}`)
		default:
			jsonReply(w, 404, `{"error":{"message":"not found"}}`)
		}
	})
	return s
}

func (s *sessionServer) body(key string) map[string]any {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.bodies[key]
}

func TestSpeechSessionOpenAsksTheServiceAndBindsTheVoice(t *testing.T) {
	setupList(t)
	srv := newSessionServer(t)
	got, err := (&Service{}).SpeechSessionOpen(context.Background(), localSpeech(srv.URL+"/v1"))
	if err != nil || got.ID != "tts_abc" || !got.Supported {
		t.Fatalf("open = %+v, %v", got, err)
	}
	if body := srv.body("POST /v1/audio/sessions"); len(body) != 1 || body["voice"] != "alloy" {
		t.Fatalf("body = %v", body)
	}
}

func TestSpeechSessionOpenIsEmptyWhenTheServiceHasNoSessions(t *testing.T) {
	setupList(t)
	type handler = func(w http.ResponseWriter, r *http.Request)
	withSessions := func(create handler) handler {
		return func(w http.ResponseWriter, r *http.Request) {
			if r.Method == http.MethodGet {
				jsonReply(w, 200, `{"sessions":true}`)
				return
			}
			create(w, r)
		}
	}
	replies := map[string]struct {
		reply     handler
		supported bool
	}{
		"no capabilities endpoint": {reply: func(w http.ResponseWriter, r *http.Request) { jsonReply(w, 404, `{}`) }},
		"sessions false": {reply: func(w http.ResponseWriter, r *http.Request) {
			jsonReply(w, 200, `{"sessions":false,"incremental_text":false,"context_size":0}`)
		}},
		"not JSON":           {reply: func(w http.ResponseWriter, r *http.Request) { io.WriteString(w, "<html>") }},
		"method not allowed": {reply: func(w http.ResponseWriter, r *http.Request) { jsonReply(w, 405, `{}`) }},
		// Not an answer about sessions: the page asks again at the next read.
		"warming up": {supported: true, reply: func(w http.ResponseWriter, r *http.Request) {
			jsonReply(w, 503, `{"error":{"message":"loading model"}}`)
		}},
		"rate limited":  {supported: true, reply: func(w http.ResponseWriter, r *http.Request) { jsonReply(w, 429, `{}`) }},
		"gateway error": {supported: true, reply: func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(502) }},
		"session limit reached": {supported: true, reply: withSessions(func(w http.ResponseWriter, r *http.Request) {
			jsonReply(w, 429, `{"error":{"message":"voice session limit reached"}}`)
		})},
		"an ID that is not a path segment": {supported: true, reply: withSessions(func(w http.ResponseWriter, r *http.Request) {
			jsonReply(w, 200, `{"id":"../../models"}`)
		})},
	}
	for name, tc := range replies {
		t.Run(name, func(t *testing.T) {
			srv := newRecorder(t, tc.reply)
			got, err := (&Service{}).SpeechSessionOpen(context.Background(), localSpeech(srv.URL+"/v1"))
			if err != nil || got != (SpeechSessionResult{Supported: tc.supported}) {
				t.Fatalf("open = %+v, %v", got, err)
			}
		})
	}
}

func TestSpeechSessionOpenSendsNothingOverAConnectionItCannotUse(t *testing.T) {
	setupList(t)
	// A service on another machine without a key: the stateless request reports it.
	got, err := (&Service{}).SpeechSessionOpen(context.Background(), localSpeech("https://speech.invalid/v1"))
	if err != nil || got != (SpeechSessionResult{}) {
		t.Fatalf("open = %+v, %v", got, err)
	}
}

func TestSpeakInASessionSendsATurnAndStreamsItsAudio(t *testing.T) {
	setupList(t)
	srv := newSessionServer(t)
	pcm := bytes.Repeat([]byte{1, 2, 3, 4}, 300)
	srv.turn = func(w http.ResponseWriter) {
		// An odd first piece: a sample split across two events.
		sse(w, audioEvent(pcm[:3]), audioEvent(pcm[3:]), `{"type":"speech.audio.done"}`)
	}
	req := localSpeech(srv.URL + "/v1")
	req.Session, req.Speed = "tts_abc", 1.5
	got := speakNow(t, req)
	if got.result != (SpeechResult{}) {
		t.Fatalf("result = %+v", got.result)
	}
	if first := got.chunks[0]; first.Format != SpeechPCM || first.SampleRate != 24000 {
		t.Fatalf("first chunk = %+v", first)
	}
	for i, chunk := range got.chunks {
		if len(chunk.Data)%2 != 0 {
			t.Fatalf("chunk %d splits a sample", i)
		}
	}
	if !bytes.Equal(got.audio(), pcm) {
		t.Fatalf("audio differs: %d bytes of %d", len(got.audio()), len(pcm))
	}
	body := srv.body("POST /v1/audio/sessions/tts_abc/speech")
	want := map[string]any{"model": "tts-1", "input": "Hello.", "response_format": "pcm", "stream_format": "sse", "speed": 1.5}
	if len(body) != len(want) {
		t.Fatalf("body = %v", body) // no voice: it is bound to the session; no user text
	}
	for key, value := range want {
		if body[key] != value {
			t.Fatalf("body[%s] = %v", key, body[key])
		}
	}
}

func TestSpeakInASessionReportsATurnThatFailed(t *testing.T) {
	setupList(t)
	pcm := audioEvent([]byte{1, 2, 3, 4})
	turns := map[string]struct {
		turn   func(w http.ResponseWriter)
		status int
		detail string
		chunks bool
	}{
		"refused before audio": {
			turn: func(w http.ResponseWriter) {
				jsonReply(w, 500, `{"error":{"message":"invalid or full voice session context; reset the session"}}`)
			},
			status: 500, detail: "invalid or full voice session context; reset the session",
		},
		"session gone": {
			turn:   func(w http.ResponseWriter) { jsonReply(w, 404, `{"error":{"message":"voice session not found"}}`) },
			status: 404, detail: "voice session not found",
		},
		"error event after audio": {
			turn: func(w http.ResponseWriter) {
				sse(w, pcm, `{"type":"error","error":{"message":"voice session turn did not reach audio EOS"}}`)
			},
			detail: "voice session turn did not reach audio EOS", chunks: true,
		},
		"stream cut off without done": {turn: func(w http.ResponseWriter) { sse(w, pcm) }, chunks: true},
		"done without audio":          {turn: func(w http.ResponseWriter) { sse(w, `{"type":"speech.audio.done"}`) }},
		"audio that is not base64": {turn: func(w http.ResponseWriter) {
			sse(w, `{"type":"speech.audio.delta","audio":"***"}`, `{"type":"speech.audio.done"}`)
		}},
	}
	for name, tc := range turns {
		t.Run(name, func(t *testing.T) {
			srv := newSessionServer(t)
			srv.turn = tc.turn
			req := localSpeech(srv.URL + "/v1")
			req.Session = "tts_abc"
			got := speakNow(t, req)
			if got.result.Problem != ProblemSpeechSession || got.result.Status != tc.status || got.result.Detail != tc.detail {
				t.Fatalf("result = %+v", got.result)
			}
			if (len(got.chunks) > 0) != tc.chunks {
				t.Fatalf("chunks = %d", len(got.chunks))
			}
		})
	}
}

func TestSpeakInASessionKeepsAWrongKeyAsItsOwnProblem(t *testing.T) {
	setupList(t)
	srv := newSessionServer(t)
	srv.turn = func(w http.ResponseWriter) { jsonReply(w, 401, `{"error":{"message":"bad key"}}`) }
	req := localSpeech(srv.URL + "/v1")
	req.Session = "tts_abc"
	if got := speakNow(t, req); got.result.Problem != ProblemUnauthorized {
		t.Fatalf("result = %+v", got.result)
	}
}

func TestSpeakRejectsASessionThatIsNotAnID(t *testing.T) {
	setupList(t)
	srv := failIfHit(t)
	for _, id := range []string{"../voices", "a/b", "a b", "a?b", strings.Repeat("a", 129)} {
		req := localSpeech(srv.URL + "/v1")
		req.Session = id
		if _, err := speak(context.Background(), req, func(SpeechChunk) error { return nil }); err == nil {
			t.Fatalf("session %q was accepted", id)
		}
		if err := (&Service{}).SpeechSessionClose(context.Background(), req); err == nil {
			t.Fatalf("close of %q was accepted", id)
		}
	}
}

func TestSpeechSessionCloseCancelsAndDeletesOnceTheTurnHasEnded(t *testing.T) {
	setupList(t)
	old := sessionCloseWait
	sessionCloseWait = time.Millisecond
	t.Cleanup(func() { sessionCloseWait = old })
	srv := newSessionServer(t)
	srv.busy = 2
	req := localSpeech(srv.URL + "/v1")
	req.Session = "tts_abc"
	if err := (&Service{}).SpeechSessionClose(context.Background(), req); err != nil {
		t.Fatalf("close: %v", err)
	}
	var seen []string
	for _, r := range srv.got() {
		seen = append(seen, r.Method+" "+r.URL.Path)
	}
	want := "POST /v1/audio/sessions/tts_abc/cancel, DELETE /v1/audio/sessions/tts_abc, DELETE /v1/audio/sessions/tts_abc, DELETE /v1/audio/sessions/tts_abc"
	if strings.Join(seen, ", ") != want || !srv.deleted {
		t.Fatalf("requests = %v, deleted = %v", seen, srv.deleted)
	}
}

func TestSpeechSessionCloseGivesUpOnASessionThatStaysBusy(t *testing.T) {
	setupList(t)
	old := sessionCloseWait
	sessionCloseWait = time.Millisecond
	t.Cleanup(func() { sessionCloseWait = old })
	srv := newSessionServer(t)
	srv.busy = 1000
	req := localSpeech(srv.URL + "/v1")
	req.Session = "tts_abc"
	if err := (&Service{}).SpeechSessionClose(context.Background(), req); err != nil {
		t.Fatalf("close: %v", err)
	}
	if n := len(srv.got()); n != 1+sessionCloseTries {
		t.Fatalf("requests = %d", n)
	}
}

func TestSpeechSessionOpenFindsSessionsOnceTheServiceRecovers(t *testing.T) {
	setupList(t)
	srv := newSessionServer(t)
	down := true
	inner := srv.Config.Handler
	srv.Config.Handler = http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if down {
			jsonReply(w, 503, `{"error":{"message":"loading model"}}`)
			return
		}
		inner.ServeHTTP(w, r)
	})
	req := localSpeech(srv.URL + "/v1")
	if got, err := (&Service{}).SpeechSessionOpen(context.Background(), req); err != nil || got != (SpeechSessionResult{Supported: true}) {
		t.Fatalf("while down = %+v, %v", got, err)
	}
	down = false
	if got, err := (&Service{}).SpeechSessionOpen(context.Background(), req); err != nil || got.ID != "tts_abc" || !got.Supported {
		t.Fatalf("after recovery = %+v, %v", got, err)
	}
}

func TestSpeechSessionOpenDoesNotRuleOutAServiceItCannotReach(t *testing.T) {
	setupList(t)
	srv := newSessionServer(t)
	url := srv.URL + "/v1"
	srv.Close()
	if got, err := (&Service{}).SpeechSessionOpen(context.Background(), localSpeech(url)); err != nil || got != (SpeechSessionResult{Supported: true}) {
		t.Fatalf("open = %+v, %v", got, err)
	}
}
