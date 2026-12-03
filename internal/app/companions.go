package app

import (
	"errors"
	"strings"

	"brandy-agent/internal/companions"
	"brandy-agent/internal/workspace"
)

// SetCompanions sets the companion store. main.go runs its migration before
// binding the service, so no session can start before it.
func SetCompanions(s *Service, store *companions.Store) { s.companions = store }

func (s *Service) companionStore() (*companions.Store, error) {
	if s.companions == nil {
		return nil, errors.New("companions are not available")
	}
	return s.companions, nil
}

// companionCwd returns the canonical project directory, or "" for none.
func companionCwd(cwd string) (string, error) {
	if strings.TrimSpace(cwd) == "" {
		return "", nil
	}
	return workspace.Normalize(cwd)
}

// ListCompanions returns the companions usable in cwd ("" for the user's
// own only), the files that could not be loaded, and the migration and index
// state.
func (s *Service) ListCompanions(cwd string) (companions.List, error) {
	store, err := s.companionStore()
	if err != nil {
		return companions.List{}, err
	}
	dir, err := companionCwd(cwd)
	if err != nil {
		return companions.List{}, err
	}
	return store.List(dir), nil
}

// SaveCompanion creates a companion file or edits one.
func (s *Service) SaveCompanion(req companions.SaveRequest) (companions.Companion, error) {
	store, err := s.companionStore()
	if err != nil {
		return companions.Companion{}, err
	}
	if req.Cwd, err = companionCwd(req.Cwd); err != nil {
		return companions.Companion{}, err
	}
	return store.Save(req)
}

// AdoptCompanion gives a hand-written companion file a UUID so a chat can
// use it.
func (s *Service) AdoptCompanion(cwd, scope, file string) (companions.Companion, error) {
	store, err := s.companionStore()
	if err != nil {
		return companions.Companion{}, err
	}
	dir, err := companionCwd(cwd)
	if err != nil {
		return companions.Companion{}, err
	}
	return store.Adopt(dir, scope, file)
}

// DeleteCompanion moves the companion file to the Trash. Its chats stay.
func (s *Service) DeleteCompanion(id, cwd string) error {
	store, err := s.companionStore()
	if err != nil {
		return err
	}
	dir, err := companionCwd(cwd)
	if err != nil {
		return err
	}
	return store.Delete(id, dir)
}

// RetryCompanionMigration runs the companion migration again and returns
// the list for cwd.
func (s *Service) RetryCompanionMigration(cwd string) (companions.List, error) {
	store, err := s.companionStore()
	if err != nil {
		return companions.List{}, err
	}
	_ = store.Migrate() // The list reports the error.
	return s.ListCompanions(cwd)
}

// ResetCompanionIndex keeps a damaged companions.json as a backup and
// starts an empty one, then returns the list for cwd.
func (s *Service) ResetCompanionIndex(cwd string) (companions.List, error) {
	store, err := s.companionStore()
	if err != nil {
		return companions.List{}, err
	}
	if err := store.ResetIndex(); err != nil {
		return companions.List{}, err
	}
	return s.ListCompanions(cwd)
}
