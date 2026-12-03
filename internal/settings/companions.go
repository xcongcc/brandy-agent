package settings

import (
	"encoding/json"
	"errors"
	"regexp"
)

// Companion is one entry of the companion list that settings files before
// version 8 held. Companions now live in Markdown files; this type only reads
// the old list for migration.
type Companion struct {
	ID     string `json:"id"`
	Name   string `json:"name"`
	Prompt string `json:"prompt"`
	Avatar string `json:"avatar,omitempty"`
}

var companionID = regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$`)

// ValidCompanionID reports whether id uses the companion identifier format.
func ValidCompanionID(id string) bool {
	return len(id) == 36 && companionID.MatchString(id)
}

// LegacyCompanions decodes the companion list kept in cfg. Fields with the
// wrong JSON type read as empty, so one damaged entry does not hide the
// others; the caller validates each entry. A missing or null list is empty.
func LegacyCompanions(cfg Settings) ([]Companion, error) {
	if len(cfg.Companions) == 0 {
		return nil, nil
	}
	var raw []json.RawMessage
	if err := json.Unmarshal(cfg.Companions, &raw); err != nil {
		return nil, errors.New("the companion list in settings.json is not a list")
	}
	out := make([]Companion, 0, len(raw))
	for _, item := range raw {
		var entry map[string]json.RawMessage
		_ = json.Unmarshal(item, &entry)
		text := func(key string) string {
			var s string
			if json.Unmarshal(entry[key], &s) != nil {
				return ""
			}
			return s
		}
		out = append(out, Companion{ID: text("id"), Name: text("name"), Prompt: text("prompt"), Avatar: text("avatar")})
	}
	return out, nil
}
