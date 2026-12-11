package agent

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"brandy-agent/internal/companions"
	"brandy-agent/internal/piinfo"
	"brandy-agent/internal/settings"
)

// TestCompanionHiddenSectionsRealPi checks the request a real pi sends for a
// companion chat: every pi section by default, and without the sections the
// companion hides. It uses a local fake provider, so it spends no model
// tokens.
func TestCompanionHiddenSectionsRealPi(t *testing.T) {
	if os.Getenv("BRANDY_AGENT_INTEGRATION") != "1" {
		t.Skip("set BRANDY_AGENT_INTEGRATION=1 to run against the installed pi")
	}
	agentDir := t.TempDir()
	t.Setenv("PI_CODING_AGENT_DIR", agentDir)
	t.Setenv("PI_CODING_AGENT_SESSION_DIR", t.TempDir())
	t.Setenv("PI_OFFLINE", "1")
	ctx, cancel := context.WithTimeout(t.Context(), 90*time.Second)
	defer cancel()
	st := piinfo.Discover(ctx, os.Getenv("BRANDY_AGENT_PI"))
	if !st.Found || !st.Compatible {
		t.Fatalf("pi is not usable: %+v", st)
	}
	bodies := make(chan string, 64)
	srv := fakeCompletions(t, "Greeting test.", bodies)
	models := fmt.Sprintf(`{"providers":{"fake":{"baseUrl":%q,"api":"openai-completions","apiKey":"test","models":[{"id":"fake-model"}]}}}`, srv.URL+"/v1")
	for name, data := range map[string]string{
		"models.json":      models,
		"settings.json":    `{"defaultProvider":"fake","defaultModel":"fake-model"}`,
		"APPEND_SYSTEM.md": "ADDENDUM-MARKER\n",
	} {
		if err := os.WriteFile(filepath.Join(agentDir, name), []byte(data), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	cwd := t.TempDir()
	if err := os.WriteFile(filepath.Join(cwd, "AGENTS.md"), []byte("PROJECT-MARKER\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	dataDir := t.TempDir()
	store, err := settings.Open(dataDir)
	if err != nil {
		t.Fatal(err)
	}
	comps := companions.New(store, agentDir)
	settled := make(chan struct{}, 16)
	m := newTestManager(t, store, discovered(st), func(ev Event) {
		var raw struct {
			Type string `json:"type"`
		}
		if ev.Kind == "event" && json.Unmarshal(ev.Raw, &raw) == nil && raw.Type == "agent_settled" {
			settled <- struct{}{}
		}
	})
	t.Cleanup(m.shutdown)
	m.setDataDir(dataDir)
	SetCompanions(m, comps)

	// systemOf returns the text of a request's system messages.
	systemOf := func(body string) string {
		var req struct {
			Messages []struct {
				Role    string          `json:"role"`
				Content json.RawMessage `json:"content"`
			} `json:"messages"`
		}
		if err := json.Unmarshal([]byte(body), &req); err != nil {
			t.Fatalf("request body: %v\n%s", err, body)
		}
		var out []string
		for _, msg := range req.Messages {
			if msg.Role == "system" || msg.Role == "developer" {
				out = append(out, string(msg.Content))
			}
		}
		return strings.Join(out, "\n")
	}
	// run starts a chat with a companion hiding the given sections, sends
	// two prompts, and returns the system text and body of each request.
	run := func(t *testing.T, name string, hide []string) (systems, requests []string) {
		t.Helper()
		companion, err := comps.Save(companions.SaveRequest{Name: name, Prompt: "PERSONA-MARKER", Hide: hide})
		if err != nil {
			t.Fatal(err)
		}
		info, err := m.Start(ctx, StartRequest{ID: "ui-" + name, Cwd: cwd, CompanionID: companion.ID})
		if err != nil {
			t.Fatalf("Start: %v", err)
		}
		defer m.Close(info.ID)
		for _, text := range []string{"first question", "second question"} {
			if _, err := m.Prompt(ctx, PromptRequest{SessionID: info.ID, Message: text}); err != nil {
				t.Fatalf("Prompt: %v", err)
			}
			select {
			case <-settled:
			case <-ctx.Done():
				t.Fatal("the run did not settle")
			}
		}
		for {
			select {
			case body := <-bodies:
				// The title request has its own system prompt.
				if system := systemOf(body); strings.Contains(system, "PERSONA-MARKER") {
					systems, requests = append(systems, system), append(requests, body)
				}
				continue
			default:
			}
			break
		}
		if len(systems) != 2 {
			t.Fatalf("got %d companion requests, want 2", len(systems))
		}
		return systems, requests
	}
	// Text from each section a companion can hide, and from what always stays.
	markers := map[string]string{
		"preamble":        "You are a coding assistant running inside pi",
		"tools":           "Additional tools may be available.",
		"rules":           "Be concise in your responses",
		"docs":            "Pi documentation",
		"addendum":        "ADDENDUM-MARKER",
		"project_context": "PROJECT-MARKER",
	}
	cwdSection := "<cwd>"

	t.Run("sends every section by default", func(t *testing.T) {
		systems, _ := run(t, "appended", nil)
		for section, marker := range markers {
			if !strings.Contains(systems[0], marker) {
				t.Errorf("section %s is missing:\n%s", section, systems[0])
			}
		}
		if !strings.Contains(systems[0], "<brandy-agent-companion>") || !strings.Contains(systems[0], cwdSection) {
			t.Errorf("the role prompt section or the working directory is missing:\n%s", systems[0])
		}
	})

	t.Run("leaves hidden sections out of every request", func(t *testing.T) {
		systems, requests := run(t, "standalone", companions.HideSections)
		for i, system := range systems {
			for section, marker := range markers {
				if strings.Contains(system, marker) {
					t.Errorf("request %d still has section %s:\n%s", i+1, section, system)
				}
			}
			if strings.Contains(system, "<brandy-agent-companion>") || !strings.Contains(system, cwdSection) {
				t.Errorf("request %d: want the bare role prompt and the working directory:\n%s", i+1, system)
			}
			// Tools are declared to the provider apart from the prompt text.
			if !strings.Contains(requests[i], `"name":"bash"`) {
				t.Errorf("request %d declares no bash tool:\n%s", i+1, requests[i])
			}
		}
		if systems[0] != systems[1] {
			t.Errorf("the prompt changed between requests:\n%s\n---\n%s", systems[0], systems[1])
		}
	})

	t.Run("hides single sections", func(t *testing.T) {
		systems, _ := run(t, "partial", []string{"project_context", "docs"})
		for section, marker := range markers {
			hidden := section == "project_context" || section == "docs"
			if strings.Contains(systems[0], marker) == hidden {
				t.Errorf("section %s: hidden = %v, want %v:\n%s", section, !strings.Contains(systems[0], marker), hidden, systems[0])
			}
		}
		if !strings.Contains(systems[0], "<brandy-agent-companion>") {
			t.Errorf("the role prompt section is missing:\n%s", systems[0])
		}
	})
}
