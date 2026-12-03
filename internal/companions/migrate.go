package companions

import (
	"fmt"
	"os"
	"strconv"
	"strings"
	"unicode/utf8"

	"brandy-agent/internal/settings"
)

// Migrate copies the companion list of a settings file before version 8 to
// companion files and the index, once. It keeps every UUID, name, prompt,
// and valid avatar; a later companion with a name already used gets
// "Name (2)" and so on. The settings list is never changed or deleted. A
// failure keeps what was already written and leaves the migration flag off;
// running it again resumes. The error, or nil, is also kept for List.
func (s *Store) Migrate() error {
	s.mu.Lock()
	defer s.mu.Unlock()
	err := s.migrate()
	s.migration = err
	return err
}

// MigrationError returns the error of the last migration attempt.
func (s *Store) MigrationError() error {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.migration
}

func (s *Store) migrate() error {
	if s.settings == nil {
		return nil
	}
	if err := s.settings.LoadError(); err != nil {
		return fmt.Errorf("companions were not migrated because settings.json could not be read: %w", err)
	}
	cfg := s.settings.Snapshot()
	if cfg.CompanionsMigrated {
		return nil
	}
	legacy, err := settings.LegacyCompanions(cfg)
	if err != nil {
		return fmt.Errorf("migrate companions: %w", err)
	}
	if len(legacy) > 0 {
		if err := s.migrateFiles(legacy); err != nil {
			return fmt.Errorf("migrate companions: %w", err)
		}
	}
	if err := s.settings.Update(func(c *settings.Settings) error {
		c.CompanionsMigrated = true
		return nil
	}); err != nil {
		return fmt.Errorf("migrate companions: %w", err)
	}
	return nil
}

func validLegacy(c settings.Companion) bool {
	name := strings.TrimSpace(c.Name)
	prompt := jsTrim(normalizeNewlines(c.Prompt))
	return settings.ValidCompanionID(c.ID) && name != "" && !strings.ContainsAny(name, "\r\n") &&
		utf8.ValidString(name) && utf8.RuneCountInString(name) <= MaxName &&
		prompt != "" && utf8.ValidString(prompt) && utf8.RuneCountInString(prompt) <= MaxPrompt
}

func (s *Store) migrateFiles(legacy []settings.Companion) error {
	dir := s.UserDir()
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	var renamed []Rename
	err := s.withIndex(func(idx *index, commit func() error) error {
		indexed := map[string]bool{}
		for _, e := range idx.Companions {
			if e.Project == "" {
				indexed[e.File] = true
			}
		}
		files, _ := Scan(dir, ScopeUser)
		taken := map[string]bool{}
		for _, f := range files {
			taken[f.Def.Name] = true
		}
		for _, c := range legacy {
			if !validLegacy(c) {
				// The old store validated every save; such an entry was
				// edited by hand and was not usable before either.
				continue
			}
			if _, ok := idx.Companions[c.ID]; ok {
				continue
			}
			base := strings.TrimSpace(c.Name)
			prompt := jsTrim(normalizeNewlines(c.Prompt))
			avatar := c.Avatar
			if ValidAvatar(avatar) != nil {
				avatar = ""
			}
			file, name, err := s.placeLegacy(dir, files, indexed, taken, base, prompt)
			if err != nil {
				return err
			}
			idx.Companions[c.ID] = Entry{File: file, Avatar: avatar}
			if err := commit(); err != nil {
				return err
			}
			indexed[file] = true
			taken[name] = true
			if name != base {
				renamed = append(renamed, Rename{From: base, To: name})
			}
		}
		return nil
	})
	s.renamed = renamed
	return err
}

// placeLegacy picks the name and file of one migrated companion. For each
// candidate name it first adopts a file with exactly the bytes it would
// write that no index entry points to: a run that stopped between writing
// the file and the index. Otherwise it skips names in use and creates the
// file.
func (s *Store) placeLegacy(dir string, files []File, indexed, taken map[string]bool, base, prompt string) (file, name string, err error) {
	for n := 1; n <= 1000; n++ {
		name = base
		if n > 1 {
			name = base + " (" + strconv.Itoa(n) + ")"
			if utf8.RuneCountInString(name) > MaxName {
				suffix := " (" + strconv.Itoa(n) + ")"
				name = strings.TrimSpace(string([]rune(base)[:MaxName-len(suffix)])) + suffix
			}
		}
		data := Create(name, "", prompt)
		for _, f := range files {
			if !indexed[f.Name] && string(f.Data) == string(data) {
				return f.Name, name, nil
			}
		}
		if taken[name] {
			continue
		}
		file, err = createUnique(dir, Slug(name), data)
		if err != nil {
			return "", "", err
		}
		return file, name, nil
	}
	return "", "", fmt.Errorf("no free companion name for %q", base)
}
