package app

import "brandy-agent/internal/settings"

// SaveCompanion creates or updates a saved prompt persona.
func (s *Service) SaveCompanion(id, name, prompt, avatar string) (settings.Companion, error) {
	return s.store.SaveCompanion(id, name, prompt, avatar)
}

// DeleteCompanion removes the saved persona without removing its sessions.
func (s *Service) DeleteCompanion(id string) error {
	return s.store.DeleteCompanion(id)
}
