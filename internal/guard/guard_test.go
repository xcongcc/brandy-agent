package guard

import (
	"os"
	"path/filepath"
	"reflect"
	"testing"
)

func detect(t *testing.T, settings string) []string {
	t.Helper()
	dir := t.TempDir()
	if settings != "" {
		if err := os.WriteFile(filepath.Join(dir, "settings.json"), []byte(settings), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	return Detected(dir)
}

func TestDetectedFromSettings(t *testing.T) {
	got := detect(t, `{"packages":["npm:pi-subagents","npm:cc-safety-net"]}`)
	if !reflect.DeepEqual(got, []string{"cc-safety-net"}) {
		t.Fatalf("got %v", got)
	}
}

func TestDetectedMatchesPackageIdentity(t *testing.T) {
	for _, tc := range []struct {
		name, source, want string
	}{
		{"npm with version", "npm:cc-safety-net@1.4.2", "cc-safety-net"},
		{"scoped npm with version", "npm:@juicesharp/rpiv-permissions@^2", "@juicesharp/rpiv-permissions"},
		{"git source with ref", "git:github.com/kenryu42/cc-safety-net@v1.0.0", "cc-safety-net"},
		{"https git URL", "https://github.com/kenryu42/cc-safety-net.git#main", "cc-safety-net"},
		{"ssh git URL", "git@github.com:juicesharp/rpiv-permissions.git", "@juicesharp/rpiv-permissions"},
		{"local path", "/opt/pi-packages/cc-safety-net/", "cc-safety-net"},
		{"unrelated safety name", "npm:type-safety-utils", ""},
		{"unrelated permission name", "npm:pi-permission-prompts", ""},
		{"name prefix only", "npm:cc-safety-net-extras", ""},
		{"repo with another name", "git:github.com/kenryu42/cc-safety-net-fork", ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got := detect(t, `{"packages":["`+tc.source+`"]}`)
			var want []string
			if tc.want != "" {
				want = []string{tc.want}
			}
			if !reflect.DeepEqual(got, want) {
				t.Fatalf("source %q: got %v, want %v", tc.source, got, want)
			}
		})
	}
}

func TestDetectedObjectEntries(t *testing.T) {
	got := detect(t, `{"packages":[
		{"source":"npm:cc-safety-net","extensions":[]},
		{"source":"npm:@juicesharp/rpiv-permissions","skills":[]}
	]}`)
	if !reflect.DeepEqual(got, []string{"@juicesharp/rpiv-permissions"}) {
		t.Fatalf("got %v", got)
	}
}

func TestDetectedIgnoresInstalledButUnlistedPackages(t *testing.T) {
	dir := t.TempDir()
	for _, rel := range []string{"cc-safety-net", "@juicesharp/rpiv-permissions"} {
		if err := os.MkdirAll(filepath.Join(dir, "npm", "node_modules", rel), 0o700); err != nil {
			t.Fatal(err)
		}
	}
	if got := Detected(dir); len(got) != 0 {
		t.Fatalf("leftover install detected: %v", got)
	}
	if err := os.WriteFile(filepath.Join(dir, "settings.json"), []byte(`{"packages":[]}`), 0o600); err != nil {
		t.Fatal(err)
	}
	if got := Detected(dir); len(got) != 0 {
		t.Fatalf("leftover install detected: %v", got)
	}
}
