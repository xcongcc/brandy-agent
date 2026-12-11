package piconf

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// spoken collects what one speak call sent to the page.
type spoken struct {
	result SpeechResult
	chunks []SpeechChunk
}

func (s spoken) audio() []byte {
	var out []byte
	for _, chunk := range s.chunks {
		out = append(out, chunk.Data...)
	}
	return out
}

func speakNow(t *testing.T, req SpeechRequest) spoken {
	t.Helper()
	var got spoken
	result, err := speak(context.Background(), req, func(chunk SpeechChunk) error {
		got.chunks = append(got.chunks, chunk)
		return nil
	})
	if err != nil {
		t.Fatalf("speak: %v", err)
	}
	got.result = result
	return got
}

func localSpeech(url string) SpeechRequest {
	return SpeechRequest{BaseURL: url, Model: "tts-1", Voice: "alloy", Speed: 1, Text: "Hello."}
}

func TestSpeakStreamsPCMAndSendsTheStandardBody(t *testing.T) {
	setupList(t)
	pcm := bytes.Repeat([]byte{1, 2, 3, 4}, 20000)
	var body map[string]any
	srv := newRecorder(t, func(w http.ResponseWriter, r *http.Request) {
		json.NewDecoder(r.Body).Decode(&body)
		w.Header().Set("Content-Type", "audio/pcm")
		w.Write(pcm[:3]) // an odd first part
		w.(http.Flusher).Flush()
		w.Write(pcm[3:])
	})
	req := localSpeech(srv.URL + "/v1")
	req.Speed = 1.5
	got := speakNow(t, req)
	if got.result.Problem != "" {
		t.Fatalf("result = %+v", got.result)
	}
	if first := got.chunks[0]; first.Format != SpeechPCM || first.SampleRate != 24000 {
		t.Fatalf("first chunk = %+v", first)
	}
	for i, chunk := range got.chunks {
		if len(chunk.Data)%2 != 0 {
			t.Fatalf("chunk %d splits a sample: %d bytes", i, len(chunk.Data))
		}
	}
	if !bytes.Equal(got.audio(), pcm) {
		t.Fatalf("audio differs: %d bytes, want %d", len(got.audio()), len(pcm))
	}
	sent := srv.got()[0]
	if sent.Method != http.MethodPost || sent.URL.Path != "/v1/audio/speech" || sent.Header.Get("Authorization") != "" {
		t.Fatalf("request = %s %s, Authorization %q", sent.Method, sent.URL.Path, sent.Header.Get("Authorization"))
	}
	want := map[string]any{"model": "tts-1", "voice": "alloy", "input": "Hello.", "response_format": "pcm", "speed": 1.5}
	if len(body) != len(want) {
		t.Fatalf("body = %v", body)
	}
	for key, value := range want {
		if body[key] != value {
			t.Fatalf("body[%q] = %v, want %v", key, body[key], value)
		}
	}
}

func TestSpeakOmitsTheDefaultSpeedAndReadsTheDeclaredRate(t *testing.T) {
	setupList(t)
	var body map[string]any
	srv := newRecorder(t, func(w http.ResponseWriter, r *http.Request) {
		json.NewDecoder(r.Body).Decode(&body)
		w.Header().Set("Content-Type", "audio/pcm; rate=16000")
		w.Write([]byte{1, 2})
	})
	got := speakNow(t, localSpeech(srv.URL))
	if _, has := body["speed"]; has {
		t.Fatalf("body = %v", body)
	}
	if got.chunks[0].SampleRate != 16000 {
		t.Fatalf("rate = %d", got.chunks[0].SampleRate)
	}
}

func TestSpeakTakesEncodedAudioWhole(t *testing.T) {
	setupList(t)
	wav := append([]byte("RIFF"), bytes.Repeat([]byte{7}, 999)...)
	mp3 := append([]byte("ID3"), bytes.Repeat([]byte{9}, 999)...)
	for _, tc := range []struct {
		name, contentType string
		body              []byte
		want              string
	}{
		{"mp3 by type", "audio/mpeg", mp3, SpeechMP3},
		{"wav by type", "audio/wav", wav, SpeechWAV},
		{"wav under a generic type", "application/octet-stream", wav, SpeechWAV},
		{"mp3 under the pcm type", "audio/pcm", mp3, SpeechMP3},
		{"wav without a type", "", wav, SpeechWAV},
	} {
		t.Run(tc.name, func(t *testing.T) {
			srv := newRecorder(t, func(w http.ResponseWriter, r *http.Request) {
				w.Header()["Content-Type"] = nil
				if tc.contentType != "" {
					w.Header().Set("Content-Type", tc.contentType)
				}
				w.Write(tc.body)
			})
			got := speakNow(t, localSpeech(srv.URL))
			if got.result.Problem != "" || len(got.chunks) != 1 || got.chunks[0].Format != tc.want || !bytes.Equal(got.chunks[0].Data, tc.body) {
				t.Fatalf("result = %+v, chunks = %d", got.result, len(got.chunks))
			}
		})
	}
}

func TestSpeakRefusesWhatIsNotAudio(t *testing.T) {
	setupList(t)
	for name, handler := range map[string]http.HandlerFunc{
		"json":       func(w http.ResponseWriter, r *http.Request) { jsonReply(w, 200, `{"ok":true}`) },
		"empty pcm":  func(w http.ResponseWriter, r *http.Request) { w.Header().Set("Content-Type", "audio/pcm") },
		"empty file": func(w http.ResponseWriter, r *http.Request) { w.Header().Set("Content-Type", "audio/mpeg") },
	} {
		srv := newRecorder(t, handler)
		if got := speakNow(t, localSpeech(srv.URL)); got.result.Problem != ProblemBadAudio {
			t.Errorf("%s: %+v", name, got.result)
		}
	}
}

func TestSpeakLimits(t *testing.T) {
	setupList(t)
	srv := newRecorder(t, func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", r.URL.Query().Get("type"))
		chunk := make([]byte, 1<<20)
		for i := 0; i < 12; i++ {
			if _, err := w.Write(chunk); err != nil {
				return
			}
		}
	})
	if got := speakNow(t, localSpeech(srv.URL+"?type=audio/mpeg")); got.result.Problem != ProblemTooLarge || len(got.chunks) != 0 {
		t.Fatalf("encoded: %+v, %d chunks", got.result, len(got.chunks))
	}
	// 12 MiB is more than ten minutes at 8 kHz.
	if got := speakNow(t, localSpeech(srv.URL+"?type=audio/pcm%3Brate=8000")); got.result.Problem != ProblemTooLarge {
		t.Fatalf("pcm: %+v", got.result)
	}
	for _, text := range []string{"", "   ", strings.Repeat("字", maxSpeechText+1)} {
		req := localSpeech(srv.URL)
		req.Text = text
		if _, err := speak(context.Background(), req, func(SpeechChunk) error { return nil }); err == nil {
			t.Errorf("text of %d runes was accepted", len([]rune(text)))
		}
	}
	req := localSpeech(srv.URL)
	req.Voice = ""
	if got := speakNow(t, req); got.result.Problem != ProblemSpeechIncomplete {
		t.Fatalf("no voice: %+v", got.result)
	}
}

func TestSpeakSeparateServiceKey(t *testing.T) {
	setupList(t)
	srv := newRecorder(t, func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "audio/pcm")
		w.Write([]byte{1, 2})
	})
	t.Setenv("BRANDY_TTS_KEY", "tts-secret-value")
	req := localSpeech(srv.URL)
	req.KeyEnv = "BRANDY_TTS_KEY"
	if got := speakNow(t, req); got.result.Problem != "" {
		t.Fatalf("env key: %+v", got.result)
	}
	if auth := srv.got()[0].Header.Get("Authorization"); auth != "Bearer tts-secret-value" {
		t.Fatalf("Authorization = %q", auth)
	}
	req.KeyEnv = "BRANDY_TTS_UNSET"
	if got := speakNow(t, req); got.result.Problem != ProblemMissingEnv || got.result.Detail != "BRANDY_TTS_UNSET" {
		t.Fatalf("unset variable: %+v", got.result)
	}
	// A literal key, a command, or a variable reference is not a name.
	for _, key := range []string{"sk-live-123", "!cat /etc/passwd", "$BRANDY_TTS_KEY"} {
		req.KeyEnv = key
		if _, err := speak(context.Background(), req, func(SpeechChunk) error { return nil }); err == nil {
			t.Errorf("KeyEnv %q was accepted", key)
		}
	}
	// Without a key only this machine is reached.
	hit := failIfHit(t)
	remote := localSpeech("http://speech.example.test/v1")
	if got := speakNow(t, remote); got.result.Problem != ProblemKeyRequired {
		t.Fatalf("remote without key: %+v", got.result)
	}
	for _, bad := range []string{"", "ftp://127.0.0.1/v1", "http://user:pw@127.0.0.1/v1", hit.URL + "#x"} {
		if got := speakNow(t, localSpeech(bad)); got.result.Problem != ProblemInvalidURL {
			t.Errorf("%q: %+v", bad, got.result)
		}
	}
	if len(srv.got()) != 1 {
		t.Fatalf("requests = %d", len(srv.got()))
	}
}

func TestSpeakProviderKeyFollowsItsStoredAddress(t *testing.T) {
	agent := setupList(t)
	srv := newRecorder(t, func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "audio/pcm")
		w.Write([]byte{1, 2})
	})
	writeFile(t, filepath.Join(agent, "models.json"), `{"providers":{
  "voicebox":{"baseUrl":"`+srv.URL+`/v1","api":"openai-completions","apiKey":"stored-provider-key","headers":{"X-Team":"blue"},"models":[{"id":"m"}]},
  "claude":{"baseUrl":"`+srv.URL+`","api":"anthropic-messages","apiKey":"k","models":[{"id":"m"}]}
}}`)
	// The draft's own address and key variable are ignored for a provider.
	req := SpeechRequest{ProviderID: "voicebox", BaseURL: "http://elsewhere.example.test/v1", KeyEnv: "HOME", Model: "tts-1", Voice: "alloy", Text: "Hi."}
	if got := speakNow(t, req); got.result.Problem != "" {
		t.Fatalf("provider: %+v", got.result)
	}
	sent := srv.got()[0]
	if sent.URL.Path != "/v1/audio/speech" || sent.Header.Get("Authorization") != "Bearer stored-provider-key" || sent.Header.Get("X-Team") != "blue" {
		t.Fatalf("request = %s, Authorization %q, X-Team %q", sent.URL.Path, sent.Header.Get("Authorization"), sent.Header.Get("X-Team"))
	}
	req.ProviderID = "claude"
	if got := speakNow(t, req); got.result.Problem != ProblemUnsupportedAPI {
		t.Fatalf("anthropic provider: %+v", got.result)
	}
	req.ProviderID = "gone"
	if got := speakNow(t, req); got.result.Problem != ProblemProviderMissing {
		t.Fatalf("missing provider: %+v", got.result)
	}
	if len(srv.got()) != 1 {
		t.Fatalf("requests = %d", len(srv.got()))
	}
}

func TestSpeakHTTPProblemsAreRedacted(t *testing.T) {
	setupList(t)
	t.Setenv("BRANDY_TTS_KEY", "tts-secret-value-0123456789")
	for _, tc := range []struct {
		status int
		want   string
	}{{401, ProblemUnauthorized}, {404, ProblemNotFound}, {500, ProblemHTTPError}} {
		srv := newRecorder(t, func(w http.ResponseWriter, r *http.Request) {
			jsonReply(w, tc.status, `{"error":{"message":"bad key tts-secret-value-0123456789 for voice"}}`)
		})
		req := localSpeech(srv.URL)
		req.KeyEnv = "BRANDY_TTS_KEY"
		got := speakNow(t, req)
		if got.result.Problem != tc.want || got.result.Status != tc.status || len(got.chunks) != 0 {
			t.Fatalf("%d: %+v", tc.status, got.result)
		}
		if strings.Contains(got.result.Detail, "tts-secret") || !strings.Contains(got.result.Detail, "for voice") {
			t.Fatalf("%d: detail = %q", tc.status, got.result.Detail)
		}
	}
}

func TestSpeakStalledBodyTimesOutAndCancelStopsTheRequest(t *testing.T) {
	setupList(t)
	seen := make(chan struct{}, 2)
	ended := make(chan struct{}, 2)
	srv := newRecorder(t, func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "audio/pcm")
		w.Write([]byte{1, 2, 3, 4})
		w.(http.Flusher).Flush()
		seen <- struct{}{}
		<-r.Context().Done()
		ended <- struct{}{}
	})
	old := speechReadTimeout
	speechReadTimeout = 100 * time.Millisecond
	got := speakNow(t, localSpeech(srv.URL))
	speechReadTimeout = old
	if got.result.Problem != ProblemTimeout || !bytes.Equal(got.audio(), []byte{1, 2, 3, 4}) {
		t.Fatalf("stalled: %+v, audio %v", got.result, got.audio())
	}
	<-seen
	<-ended

	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() {
		_, err := speak(ctx, localSpeech(srv.URL), func(SpeechChunk) error { return nil })
		done <- err
	}()
	<-seen
	cancel()
	if err := <-done; !errors.Is(err, context.Canceled) {
		t.Fatalf("cancel: %v", err)
	}
	<-ended
}

func TestSpeakStopsWhenThePageStopsListening(t *testing.T) {
	setupList(t)
	ended := make(chan struct{}, 1)
	srv := newRecorder(t, func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "audio/pcm")
		chunk := make([]byte, 64<<10)
		for {
			if _, err := w.Write(chunk); err != nil {
				break
			}
		}
		ended <- struct{}{}
	})
	closed := errors.New("channel closed")
	sent := 0
	_, err := speak(context.Background(), localSpeech(srv.URL), func(SpeechChunk) error {
		if sent++; sent > 3 {
			return closed
		}
		return nil
	})
	if !errors.Is(err, closed) {
		t.Fatalf("err = %v", err)
	}
	<-ended
}

func TestSpeechVoices(t *testing.T) {
	setupList(t)
	t.Setenv("BRANDY_TTS_KEY", "tts-secret-value-0123456789")
	reply := ""
	srv := newRecorder(t, func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/audio/voices" || r.Method != http.MethodGet {
			jsonReply(w, 404, `{"error":"no such route"}`)
			return
		}
		io.WriteString(w, reply)
	})
	svc := New(nil, nil)
	req := SpeechRequest{BaseURL: srv.URL + "/v1", KeyEnv: "BRANDY_TTS_KEY"}
	for _, tc := range []struct {
		name, reply string
		want        []string
	}{
		// Each voice is written "id" or "id=name".
		{"names", `["yj","bfy","yj"," "]`, []string{"yj", "bfy"}},
		{"voices of objects", `{"voices":[{"id":"alloy"},{"voice_id":"v2"},{"name":"Nova"},{"other":1}]}`, []string{"alloy", "v2", "Nova"}},
		{"data", `{"data":[{"id":"a"}]}`, []string{"a"}},
		{"a name beside the id, and a display name", `[{"id":"v1","name":"Warm narrator"},{"voice_id":"v2","display_name":" Calm "},{"id":"same","name":"same"}]`,
			[]string{"v1=Warm narrator", "v2=Calm", "same"}},
		{"codec.cpp: no built-in speakers, registered voices, and their alias",
			`{"voices":[],"custom":[{"id":"yj","name":"YJ"},{"id":"bfy"}],"data":[{"id":"yj"},{"id":"bfy","name":"BFY"},{"id":"whisper"}]}`,
			[]string{"yj=YJ", "bfy=BFY", "whisper"}},
		{"built-in and registered voices", `{"voices":["alloy"],"custom":[{"id":"mine"}]}`, []string{"alloy", "mine"}},
		{"an empty list is still a list", `{"voices":[]}`, nil},
		{"an echoed key is dropped", `["ok","tts-secret-value-0123456789"]`, []string{"ok"}},
		{"a name that echoes the key or holds a control character is left out, the voice kept",
			`[{"id":"a","name":"tts-secret-value-0123456789"},{"id":"b","name":"x\u0007y"}]`, []string{"a", "b"}},
	} {
		reply = tc.reply
		got, err := svc.SpeechVoices(context.Background(), req)
		var listed []string
		for _, voice := range got.Voices {
			if voice.Name != "" {
				listed = append(listed, voice.ID+"="+voice.Name)
			} else {
				listed = append(listed, voice.ID)
			}
		}
		if err != nil || got.Problem != "" || strings.Join(listed, ",") != strings.Join(tc.want, ",") {
			t.Fatalf("%s: %+v, %v", tc.name, got, err)
		}
	}
	reply = `{"object":"list"}`
	if got, _ := svc.SpeechVoices(context.Background(), req); got.Problem != ProblemBadResponse || got.Voices == nil {
		t.Fatalf("bad shape: %+v", got)
	}
	req.BaseURL = srv.URL
	if got, _ := svc.SpeechVoices(context.Background(), req); got.Problem != ProblemNotFound || got.Voices == nil {
		t.Fatalf("no endpoint: %+v", got)
	}
}
