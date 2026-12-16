package agent

import (
	"context"
	"testing"
)

func TestIsReviewCommand(t *testing.T) {
	for _, message := range []string{
		"/brandy-agent-review start {}",
		"/brandy-agent-review cancel",
		"/brandy-agent-review",
		" /brandy-agent-review start {}",
		"\t/brandy-agent-review start {}",
		"\n\r /brandy-agent-review cancel",
		"/brandy-agent-reviewer",
	} {
		if !isReviewCommand(message) {
			t.Errorf("isReviewCommand(%q) = false", message)
		}
	}
	for _, message := range []string{
		"",
		"review my changes",
		"please run /brandy-agent-review start {}",
		"/brandy-agent-plan on",
		"//brandy-agent-review start {}",
	} {
		if isReviewCommand(message) {
			t.Errorf("isReviewCommand(%q) = true", message)
		}
	}
}

// Prompt refuses the review command before it reaches any session, so the
// page cannot start a review with a diff of its own.
func TestPromptRefusesReviewCommand(t *testing.T) {
	m := &Manager{sessions: map[string]*session{}}
	for _, message := range []string{"/brandy-agent-review start {}", "  /brandy-agent-review cancel"} {
		_, err := m.Prompt(context.Background(), PromptRequest{SessionID: "s", Message: message})
		if err == nil || err.Error() != "start a review from the Changes panel" {
			t.Fatalf("Prompt(%q) err = %v", message, err)
		}
	}
}
