package settings

import (
	"crypto/rand"
	"errors"
	"fmt"
	"regexp"
	"slices"
	"strings"
	"unicode/utf8"
)

// Companion is a saved, reusable prompt persona.
type Companion struct {
	ID     string `json:"id"`
	Name   string `json:"name"`
	Prompt string `json:"prompt"`
	Avatar string `json:"avatar,omitempty"`
}

const (
	maxCompanionName   = 80
	maxCompanionPrompt = 16000
)

var companionID = regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$`)

// ValidCompanionID reports whether id uses the saved companion identifier format.
func ValidCompanionID(id string) bool {
	return len(id) == 36 && companionID.MatchString(id)
}

// ErrCompanionNotFound means the identifier refers to no saved companion.
var ErrCompanionNotFound = errors.New("companion not found")

// HasCompanion reports whether id identifies a saved companion.
func (s *Store) HasCompanion(id string) bool {
	if !ValidCompanionID(id) {
		return false
	}
	s.mu.RLock()
	defer s.mu.RUnlock()
	return companionIndex(s.cfg.Companions, id) >= 0
}

// SaveCompanion creates a companion when id is empty, or updates an existing one.
// An empty avatar removes the stored image.
func (s *Store) SaveCompanion(id, name, prompt, avatar string) (Companion, error) {
	name = strings.TrimSpace(name)
	if err := validateCompanionText(name, "name", maxCompanionName); err != nil {
		return Companion{}, err
	}
	if err := validateCompanionText(prompt, "prompt", maxCompanionPrompt); err != nil {
		return Companion{}, err
	}
	if id != "" && !ValidCompanionID(id) {
		return Companion{}, errors.New("invalid companion id")
	}
	if err := validateCompanionAvatar(avatar); err != nil {
		return Companion{}, err
	}
	c := Companion{ID: id, Name: name, Prompt: prompt, Avatar: avatar}
	if err := s.Update(func(cfg *Settings) error {
		if c.ID == "" {
			for {
				c.ID = newCompanionID()
				if companionIndex(cfg.Companions, c.ID) < 0 {
					break
				}
			}
			cfg.Companions = append(cfg.Companions, c)
			return nil
		}
		i := companionIndex(cfg.Companions, c.ID)
		if i < 0 {
			return ErrCompanionNotFound
		}
		cfg.Companions[i] = c
		return nil
	}); err != nil {
		return Companion{}, err
	}
	return c, nil
}

// DeleteCompanion only removes the saved persona, not any sessions that use it.
func (s *Store) DeleteCompanion(id string) error {
	if !ValidCompanionID(id) {
		return errors.New("invalid companion id")
	}
	return s.Update(func(cfg *Settings) error {
		i := companionIndex(cfg.Companions, id)
		if i < 0 {
			return ErrCompanionNotFound
		}
		cfg.Companions = slices.Delete(cfg.Companions, i, i+1)
		return nil
	})
}

func companionIndex(companions []Companion, id string) int {
	return slices.IndexFunc(companions, func(c Companion) bool { return c.ID == id })
}

func validateCompanionText(text, field string, limit int) error {
	if !utf8.ValidString(text) || strings.TrimSpace(text) == "" || utf8.RuneCountInString(text) > limit {
		return fmt.Errorf("companion %s must be valid UTF-8 and contain 1 to %d characters", field, limit)
	}
	return nil
}

func newCompanionID() string {
	var b [16]byte
	rand.Read(b[:]) // crypto/rand.Read fills b or terminates the process.
	b[6] = b[6]&0x0f | 0x40
	b[8] = b[8]&0x3f | 0x80
	return fmt.Sprintf("%x-%x-%x-%x-%x", b[:4], b[4:6], b[6:8], b[8:10], b[10:])
}
