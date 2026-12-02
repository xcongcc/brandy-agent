package app

import (
	"testing"

	"brandy-agent/internal/settings"
)

func TestGuardGate(t *testing.T) {
	detected := []string{"npm:cc-safety-net"}
	for _, tc := range []struct {
		name     string
		policy   settings.PermissionPolicy
		disabled bool
		force    bool
		detected []string
		want     string
	}{
		{"default", settings.PolicySmart, false, false, nil, "on"},
		{"full access keeps the gate on", settings.PolicyAllow, false, false, nil, "on"},
		{"disabled", settings.PolicySmart, true, false, nil, "off"},
		{"disabled with full access", settings.PolicyAllow, true, false, nil, "off"},
		{"another guard", settings.PolicySmart, false, false, detected, "off"},
		{"another guard with full access", settings.PolicyAllow, false, false, detected, "off"},
		{"forced over another guard", settings.PolicySmart, false, true, detected, "on"},
		{"forced with full access", settings.PolicyAllow, false, true, detected, "on"},
		{"disabled wins over force", settings.PolicySmart, true, true, detected, "off"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			cfg := settings.Defaults()
			cfg.Permissions = settings.Permissions{Policy: tc.policy, Disabled: tc.disabled, Force: tc.force}
			if got := GuardGate(cfg, tc.detected); got != tc.want {
				t.Fatalf("GuardGate = %q, want %q", got, tc.want)
			}
		})
	}
}
