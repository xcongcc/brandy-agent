package piinfo

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
)

// TestPinnedContractVersions keeps the supported range in step with the pi
// versions scripts/test-real-pi.sh tests: min pins exactly Min, so the floor
// is always a tested version, and latest pins a supported version no older
// than min.
func TestPinnedContractVersions(t *testing.T) {
	pinned := func(name string) Version {
		t.Helper()
		data, err := os.ReadFile(filepath.Join("..", "..", "scripts", "pi-contract", name, "package.json"))
		if err != nil {
			t.Fatal(err)
		}
		var pkg struct {
			Dependencies map[string]string `json:"dependencies"`
		}
		if err := json.Unmarshal(data, &pkg); err != nil {
			t.Fatal(err)
		}
		spec := pkg.Dependencies["@earendil-works/pi-coding-agent"]
		v, ok := ParseVersion(spec)
		if !ok || v.String() != spec {
			t.Fatalf("pi-contract/%s pins %q; it must pin one exact x.y.z version", name, spec)
		}
		return v
	}
	min, latest := pinned("min"), pinned("latest")
	if min.String() != Min {
		t.Errorf("pi-contract/min pins %s but piinfo.Min is %s; change both together", min, Min)
	}
	if !Compatible(latest) {
		t.Errorf("pi-contract/latest pins %s, outside the supported range", latest)
	}
	if latest.Major < min.Major || (latest.Major == min.Major && (latest.Minor < min.Minor || (latest.Minor == min.Minor && latest.Patch < min.Patch))) {
		t.Errorf("pi-contract/latest pins %s, older than min %s", latest, min)
	}
}
