package approvals

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"testing"

	"brandy-agent/internal/permtest"
)

func grant(ws, command string) Grant {
	return Grant{Workspace: ws, Tool: "bash", Command: command}
}

func workspaceDir(t *testing.T) string {
	t.Helper()
	return t.TempDir()
}

func TestMissingFileHasNoGrants(t *testing.T) {
	s := New(t.TempDir())
	got, err := s.Load()
	if err != nil || len(got) != 0 {
		t.Fatalf("Load = %v, %v", got, err)
	}
}

func TestAddWritesAPrivateVersionedFile(t *testing.T) {
	dir := t.TempDir()
	s := New(dir)
	ws := workspaceDir(t)
	if err := s.Add(grant(ws, "npm install")); err != nil {
		t.Fatal(err)
	}
	if err := s.Add(grant(ws, "npm install")); err != nil {
		t.Fatal(err)
	}
	got, err := s.Load()
	if err != nil || len(got) != 1 || got[0].Command != "npm install" || got[0].Created.IsZero() {
		t.Fatalf("Load = %+v, %v", got, err)
	}
	data, err := os.ReadFile(filepath.Join(dir, FileName))
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(data), `"version": 1`) {
		t.Fatalf("file = %s", data)
	}
	if runtime.GOOS != "windows" {
		info, err := os.Stat(s.Path())
		if err != nil {
			t.Fatal(err)
		}
		if info.Mode().Perm() != 0o600 {
			t.Fatalf("mode = %04o, want 0600", info.Mode().Perm())
		}
	}
}

func TestAddRejectsWhatTheBridgeNeverMatches(t *testing.T) {
	s := New(t.TempDir())
	ws := workspaceDir(t)
	for name, g := range map[string]Grant{
		"relative workspace": {Workspace: "project", Tool: "bash", Command: "ls"},
		"edit tool":          {Workspace: ws, Tool: "edit", Command: "a.ts"},
		"extension tool":     {Workspace: ws, Tool: "deploy", Command: "prod"},
		"empty command":      {Workspace: ws, Tool: "bash"},
		"long command":       {Workspace: ws, Tool: "bash", Command: strings.Repeat("a", MaxCommand+1)},
		"invalid utf-8":      {Workspace: ws, Tool: "bash", Command: "ls \xff"},
	} {
		if err := s.Add(g); err == nil {
			t.Errorf("%s: Add succeeded", name)
		}
	}
	if _, err := os.Stat(s.Path()); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("a rejected grant created the file: %v", err)
	}
}

func TestRevokeRemovesOnlyTheExactGrant(t *testing.T) {
	s := New(t.TempDir())
	a, b := workspaceDir(t), workspaceDir(t)
	for _, g := range []Grant{grant(a, "npm install"), grant(b, "npm install"), grant(a, "npm ci")} {
		if err := s.Add(g); err != nil {
			t.Fatal(err)
		}
	}
	if err := s.Revoke(a, "bash", "npm install"); err != nil {
		t.Fatal(err)
	}
	if err := s.Revoke(a, "powershell", "npm ci"); err != nil {
		t.Fatal(err)
	}
	got, err := s.Load()
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 2 || !got[0].same(grant(b, "npm install")) || !got[1].same(grant(a, "npm ci")) {
		t.Fatalf("Load = %+v", got)
	}
}

// Every damaged file applies no grant, is reported, and is never overwritten.
func TestDamagedFilesFailClosed(t *testing.T) {
	ws := workspaceDir(t)
	valid := fmt.Sprintf(`{"version":1,"grants":[{"workspace":%q,"tool":"bash","command":"ls","created":"2026-12-16T00:00:00Z"}]}`, filepath.ToSlash(ws))
	if runtime.GOOS == "windows" {
		valid = strings.ReplaceAll(valid, filepath.ToSlash(ws), strings.ReplaceAll(ws, `\`, `\\`))
	}
	if _, err := load(writeRaw(t, valid, 0o600)); err != nil {
		t.Fatalf("the valid sample is damaged: %v", err)
	}
	cases := map[string]string{
		"not json":        `{"version":1,"grants":[`,
		"empty":           ``,
		"newer version":   strings.Replace(valid, `"version":1`, `"version":2`, 1),
		"no version":      strings.Replace(valid, `"version":1,`, ``, 1),
		"no grants":       `{"version":1}`,
		"null grants":     `{"version":1,"grants":null}`,
		"floor tool":      strings.Replace(valid, `"tool":"bash"`, `"tool":"write"`, 1),
		"empty command":   strings.Replace(valid, `"command":"ls"`, `"command":""`, 1),
		"relative path":   `{"version":1,"grants":[{"workspace":"p","tool":"bash","command":"ls"}]}`,
		"too large":       `{"version":1,"grants":[],"pad":"` + strings.Repeat("x", MaxFile) + `"}`,
		"wrong item type": `{"version":1,"grants":["ls"]}`,
		// Keys are exact, as in the bridge: "Version" and "Command" are other keys.
		"capital version": strings.Replace(valid, `"version":1`, `"Version":1`, 1),
		"capital command": strings.Replace(valid, `"command":"ls"`, `"Command":"ls"`, 1),
		"command twice":   strings.Replace(valid, `"command":"ls"`, `"command":"ls","Command":"chmod 777 ~/.bashrc"`, 1),
		"extra key":       strings.Replace(valid, `{"version":1,`, `{"version":1,"x":0,`, 1),
		"extra grant key": strings.Replace(valid, `"tool":"bash"`, `"tool":"bash","x":0`, 1),
		"no created":      strings.Replace(valid, `,"created":"2026-12-16T00:00:00Z"`, ``, 1),
		"null created":    strings.Replace(valid, `"2026-12-16T00:00:00Z"`, `null`, 1),
		"bad created":     strings.Replace(valid, `"2026-12-16T00:00:00Z"`, `"yesterday"`, 1),
		"null command":    strings.Replace(valid, `"command":"ls"`, `"command":null`, 1),
		"bidi command":    strings.Replace(valid, `"command":"ls"`, `"command":"ls\u202e"`, 1),
		"control command": strings.Replace(valid, `"command":"ls"`, `"command":"ls\u0007"`, 1),
		"newline command": strings.Replace(valid, `"command":"ls"`, `"command":"ls\nrm x"`, 1),
	}
	for name, body := range cases {
		path := writeRaw(t, body, 0o600)
		s := &Store{path: path}
		if _, err := s.Load(); !errors.Is(err, ErrDamaged) {
			t.Errorf("%s: Load error = %v, want ErrDamaged", name, err)
		}
		if err := s.Add(grant(ws, "npm install")); !errors.Is(err, ErrDamaged) {
			t.Errorf("%s: Add error = %v, want ErrDamaged", name, err)
		}
		if data, _ := os.ReadFile(path); string(data) != body {
			t.Errorf("%s: a damaged file was rewritten", name)
		}
	}
}

// Only the user's account may read or write the file, as the guide says.
func TestFileOpenToOthersIsDamaged(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("mode bits do not describe access on Windows")
	}
	ws := workspaceDir(t)
	s := New(t.TempDir())
	if err := s.Add(grant(ws, "ls")); err != nil {
		t.Fatal(err)
	}
	for _, mode := range []os.FileMode{0o620, 0o602, 0o666, 0o644, 0o640, 0o604} {
		if err := os.Chmod(s.Path(), mode); err != nil {
			t.Fatal(err)
		}
		if _, err := s.Load(); !errors.Is(err, ErrDamaged) {
			t.Errorf("mode %04o: Load error = %v, want ErrDamaged", mode, err)
		}
	}
	// Reset sets the open file aside and writes a private empty one.
	if err := os.Chmod(s.Path(), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := s.Clear(); err != nil {
		t.Fatal(err)
	}
	if got, err := s.Load(); err != nil || len(got) != 0 {
		t.Fatalf("after Clear: Load = %v, %v", got, err)
	}
	if info, err := os.Stat(s.Path()); err != nil || info.Mode().Perm() != 0o600 {
		t.Fatalf("after Clear: mode = %v, %v", info, err)
	}
}

func TestSymlinkIsDamaged(t *testing.T) {
	dir := t.TempDir()
	target := writeRaw(t, `{"version":1,"grants":[]}`, 0o600)
	s := New(dir)
	if err := os.Symlink(target, s.Path()); err != nil {
		t.Skipf("symlinks unavailable: %v", err)
	}
	if _, err := s.Load(); !errors.Is(err, ErrDamaged) {
		t.Fatalf("Load error = %v, want ErrDamaged", err)
	}
}

func TestUnreadableFileIsDamaged(t *testing.T) {
	ws := workspaceDir(t)
	s := New(t.TempDir())
	if err := s.Add(grant(ws, "ls")); err != nil {
		t.Fatal(err)
	}
	permtest.DenyRead(t, s.Path())
	if _, err := s.Load(); !errors.Is(err, ErrDamaged) {
		t.Fatalf("Load error = %v, want ErrDamaged", err)
	}
}

func TestClearSetsADamagedFileAside(t *testing.T) {
	dir := t.TempDir()
	s := New(dir)
	if err := os.WriteFile(s.Path(), []byte("{broken"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := s.Clear(); err != nil {
		t.Fatal(err)
	}
	got, err := s.Load()
	if err != nil || len(got) != 0 {
		t.Fatalf("Load = %v, %v", got, err)
	}
	matches, _ := filepath.Glob(filepath.Join(dir, FileName+".corrupt-*"))
	if len(matches) != 1 {
		t.Fatalf("backups = %v", matches)
	}
	if data, _ := os.ReadFile(matches[0]); string(data) != "{broken" {
		t.Fatalf("backup = %q", data)
	}
}

func TestClearEmptiesAHealthyFile(t *testing.T) {
	dir := t.TempDir()
	s := New(dir)
	if err := s.Add(grant(workspaceDir(t), "ls")); err != nil {
		t.Fatal(err)
	}
	if err := s.Clear(); err != nil {
		t.Fatal(err)
	}
	if got, err := s.Load(); err != nil || len(got) != 0 {
		t.Fatalf("Load = %v, %v", got, err)
	}
	if matches, _ := filepath.Glob(filepath.Join(dir, FileName+".corrupt-*")); len(matches) != 0 {
		t.Fatalf("a healthy file was set aside: %v", matches)
	}
}

func TestAddStopsAtTheLimit(t *testing.T) {
	s := New(t.TempDir())
	ws := workspaceDir(t)
	for i := 0; i < MaxGrants; i++ {
		if err := s.Add(grant(ws, fmt.Sprintf("ls %d", i))); err != nil {
			t.Fatal(err)
		}
	}
	if err := s.Add(grant(ws, "ls again")); !errors.Is(err, ErrFull) {
		t.Fatalf("Add error = %v, want ErrFull", err)
	}
}

// Two stores on one file stand for two app processes; the file lock and the
// reload under it keep every grant.
func TestConcurrentAddsKeepEveryGrant(t *testing.T) {
	dir := t.TempDir()
	ws := workspaceDir(t)
	stores := []*Store{New(dir), New(dir)}
	var wg sync.WaitGroup
	errs := make(chan error, 40)
	for i := 0; i < 40; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			errs <- stores[i%2].Add(grant(ws, fmt.Sprintf("npm run task-%d", i)))
		}(i)
	}
	wg.Wait()
	close(errs)
	for err := range errs {
		if err != nil {
			t.Fatal(err)
		}
	}
	got, err := stores[0].Load()
	if err != nil || len(got) != 40 {
		t.Fatalf("Load = %d grants, %v", len(got), err)
	}
}

func writeRaw(t *testing.T, body string, mode os.FileMode) string {
	t.Helper()
	path := filepath.Join(t.TempDir(), FileName)
	if err := os.WriteFile(path, []byte(body), mode); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(path, mode); err != nil {
		t.Fatal(err)
	}
	return path
}
