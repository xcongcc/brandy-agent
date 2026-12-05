package app

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"brandy-agent/internal/agent"
	"brandy-agent/internal/auth"
	"brandy-agent/internal/piinfo"
	"brandy-agent/internal/pitest"
	"brandy-agent/internal/settings"
)

const waitLimit = 5 * time.Second

func TestMain(m *testing.M) {
	pitest.RunChild()
	os.Exit(m.Run())
}

// piFixture is a set of fake pi installations and the services that use them.
type piFixture struct {
	t     *testing.T
	dir   string
	store *settings.Store
	pi    *PiResolver
	mgr   *agent.Manager
	svc   *Service
	auth  *auth.Manager
	// programs holds the fake pi program of every path the test may start.
	programs map[string]pitest.Program
}

func newPiFixture(t *testing.T) *piFixture {
	t.Helper()
	dir := t.TempDir()
	// The login shell probe must not read the host profile. The probe runs
	// once per process, so it reports a path that no test depends on. The
	// test binary stands in for the shell; Windows never starts one.
	shell, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	programs := map[string]pitest.Program{shell: {Startup: []pitest.Step{
		pitest.Emit("", "__BRANDY_AGENT_LOGIN_PATH__/brandy-agent-test/login"),
		pitest.ExitWith(0),
	}}}
	pitest.Use(t, pitest.Script{Executables: programs})
	t.Setenv("SHELL", shell)
	t.Setenv("PI_CODING_AGENT_SESSION_DIR", t.TempDir())
	t.Setenv("BRANDY_AGENT_PI", "")

	store, err := settings.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	pi := NewPiResolver(store)
	mgr := agent.NewManager(store, pi.Resolve, func(agent.Event) {})
	agent.SetDataDir(mgr, t.TempDir())
	t.Cleanup(func() { agent.Shutdown(mgr) })
	login := auth.New(pi.Executable, func(auth.Output) {}, func(auth.Exit) {})
	t.Cleanup(func() { auth.Shutdown(login) })
	return &piFixture{t: t, dir: dir, store: store, pi: pi, mgr: mgr, svc: New(store, dir, mgr, pi), auth: login, programs: programs}
}

// install places the fake pi at <name>/pi (pi.exe on Windows) and returns
// its path. It reports version and records each RPC launch.
func (f *piFixture) install(name, version string) string {
	f.t.Helper()
	dir := filepath.Join(f.dir, name)
	if err := os.Mkdir(dir, 0o755); err != nil {
		f.t.Fatal(err)
	}
	path := pitest.InstallReadOnly(f.t, filepath.Join(dir, "pi"))
	f.programs[path] = pitest.Program{
		Version: version,
		Startup: []pitest.Step{pitest.Append(path+".launches", "launched")},
		Rules:   []pitest.Rule{pitest.On("*", pitest.Reply(`{"sessionId":"$BRANDY_AGENT_SESSION_ID"}`))},
	}
	pitest.Use(f.t, pitest.Script{Executables: f.programs})
	return path
}

func (f *piFixture) launches(path string) int {
	f.t.Helper()
	raw, err := os.ReadFile(path + ".launches")
	if os.IsNotExist(err) {
		return 0
	}
	if err != nil {
		f.t.Fatal(err)
	}
	return strings.Count(string(raw), "launched")
}

func (f *piFixture) setPath(path string) PiStatus {
	f.t.Helper()
	st, err := f.svc.SetPiPath(path)
	if err != nil {
		f.t.Fatal(err)
	}
	return st
}

func (f *piFixture) start() (agent.SessionInfo, error) {
	ctx, cancel := context.WithTimeout(f.t.Context(), waitLimit)
	defer cancel()
	return f.mgr.Start(ctx, agent.StartRequest{Cwd: f.t.TempDir()})
}

func (f *piFixture) signIn() error {
	ctx, cancel := context.WithTimeout(f.t.Context(), waitLimit)
	defer cancel()
	_, err := f.auth.Start(ctx, "test", false)
	return err
}

func wantNotReady(t *testing.T, err error, reason string) {
	t.Helper()
	if err == nil || !strings.Contains(err.Error(), "pi is not ready") || !strings.Contains(err.Error(), reason) {
		t.Fatalf("expected a refusal naming %q, got %v", reason, err)
	}
}

func TestSwitchingPiRefusesWithoutFallback(t *testing.T) {
	f := newPiFixture(t)
	good := f.install("good", "1.6.3")
	pitest.AssertReadOnlyInstall(t, good)
	old := f.install("old", "0.1.0")
	// A compatible pi on PATH must not stand in for the configured one.
	onPath := f.install("on-path", "1.6.3")
	t.Setenv("PATH", filepath.Dir(onPath)+string(os.PathListSeparator)+os.Getenv("PATH"))

	goodProbe := pitest.VersionProbe{Entered: good + ".version-entered", Written: good + ".version-written"}
	oldProbe := pitest.VersionProbe{Entered: old + ".version-entered", Written: old + ".version-written"}
	pitest.Use(t, pitest.Script{
		Executables:   f.programs,
		VersionProbes: map[string]pitest.VersionProbe{good: goodProbe, old: oldProbe},
	})
	t.Cleanup(func() {
		if t.Failed() {
			observed := func(path string) bool {
				_, err := os.Stat(path)
				return err == nil
			}
			t.Logf("fake pi --version markers: good entered=%t written=%t; old entered=%t written=%t",
				observed(goodProbe.Entered), observed(goodProbe.Written),
				observed(oldProbe.Entered), observed(oldProbe.Written))
		}
	})

	if st := f.setPath(good); !st.Compatible || st.Path != good {
		t.Fatalf("compatible pi status: %+v", st)
	}
	running, err := f.start()
	if err != nil {
		t.Fatalf("start with the compatible pi: %v", err)
	}

	if st := f.setPath(old); !st.Found || st.Compatible || st.Path != old {
		t.Fatalf("incompatible pi status: %+v", st)
	}
	_, err = f.start()
	wantNotReady(t, err, "outside the supported range")
	wantNotReady(t, f.signIn(), "outside the supported range")

	missing := filepath.Join(f.dir, "missing", "pi")
	if st := f.setPath(missing); st.Found {
		t.Fatalf("missing pi status: %+v", st)
	}
	_, err = f.start()
	wantNotReady(t, err, missing)
	wantNotReady(t, f.signIn(), missing)

	// The session started before the switch keeps its process.
	ctx, cancel := context.WithTimeout(t.Context(), waitLimit)
	defer cancel()
	if _, err := f.mgr.GetStats(ctx, running.ID); err != nil {
		t.Fatalf("running session stopped working after the switch: %v", err)
	}
	if n := f.launches(good); n != 1 {
		t.Fatalf("compatible pi launched %d times, want 1", n)
	}
	if n := f.launches(old) + f.launches(onPath); n != 0 {
		t.Fatalf("a refused start launched another pi %d times", n)
	}
}

func TestUnresolvedPiRefusesWithoutPathFallback(t *testing.T) {
	f := newPiFixture(t)
	onPath := f.install("on-path", "1.6.3")
	t.Setenv("PATH", filepath.Dir(onPath)+string(os.PathListSeparator)+os.Getenv("PATH"))
	f.pi.discover = func(context.Context, string) piinfo.Status {
		return piinfo.Status{}
	}
	_, err := f.start()
	wantNotReady(t, err, "pi was not found")
	wantNotReady(t, f.signIn(), "pi was not found")
	if n := f.launches(onPath); n != 0 {
		t.Fatalf("pi on PATH launched %d times", n)
	}
}

type doneObservedContext struct {
	context.Context
	observeDone func()
}

func (c doneObservedContext) Done() <-chan struct{} {
	c.observeDone()
	return c.Context.Done()
}

func TestStartCancelsDuringFirstDiscovery(t *testing.T) {
	f := newPiFixture(t)
	const version = "1.6.3"
	good := f.install("good", version)
	if err := f.store.Update(func(c *settings.Settings) error { c.PiPath = good; return nil }); err != nil {
		t.Fatal(err)
	}
	entered := make(chan struct{})
	release := make(chan struct{})
	releaseDiscovery := sync.OnceFunc(func() { close(release) })
	defer releaseDiscovery()
	f.pi.discover = func(_ context.Context, explicit string) piinfo.Status {
		close(entered)
		<-release
		// Keep resolver readiness independent of a --version subprocess.
		return piinfo.Status{Found: true, Compatible: true, Path: explicit, Version: version, Source: "settings"}
	}

	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	waiting := make(chan struct{})
	startCtx := doneObservedContext{Context: ctx, observeDone: sync.OnceFunc(func() { close(waiting) })}
	req := agent.StartRequest{Cwd: t.TempDir()}
	returned := make(chan struct{})
	var startErr error
	t.Cleanup(func() {
		if t.Failed() {
			// The deferred cancellation and gate release run before cleanup.
			receive(t, returned, "cancelled start to return during cleanup")
			ctx, cancel := context.WithTimeout(context.Background(), waitLimit)
			defer cancel()
			if _, err := f.pi.Resolve(ctx); err != nil {
				t.Errorf("settle discovery during cleanup: %v", err)
			}
		}
	})
	go func() {
		defer close(returned)
		_, startErr = f.mgr.Start(startCtx, req)
	}()
	receive(t, entered, "first discovery")
	// Done is evaluated at the resolver's select boundary; this does not
	// require Start's goroutine to be parked before we cancel it.
	receive(t, waiting, "start to reach the resolver's cancellation boundary")
	cancel()
	receive(t, returned, "cancelled start to return before discovery completes")
	if !errors.Is(startErr, context.Canceled) {
		t.Fatalf("start during first discovery: got %v, want %v", startErr, context.Canceled)
	}
	if n := f.launches(good); n != 0 {
		t.Fatalf("cancelled start launched pi %d times, want 0", n)
	}

	releaseDiscovery()
	readyCtx, cancelReady := context.WithTimeout(t.Context(), waitLimit)
	defer cancelReady()
	got, err := f.pi.Resolve(readyCtx)
	if err != nil {
		t.Fatalf("resolve after releasing first discovery: %v", err)
	}
	if want := (piinfo.Executable{Path: good, Version: version}); got != want {
		t.Fatalf("resolve after releasing first discovery: got %+v, want %+v", got, want)
	}
}

func TestNewerPathWinsOverSlowerProbe(t *testing.T) {
	f := newPiFixture(t)
	good := f.install("good", "1.6.3")
	old := f.install("old", "0.1.0")
	entered := make(chan struct{})
	release := make(chan struct{})
	f.pi.discover = func(ctx context.Context, explicit string) piinfo.Status {
		if explicit == good {
			close(entered)
			<-release
		}
		return piinfo.Discover(ctx, explicit)
	}

	slow := make(chan PiStatus, 1)
	go func() {
		st, _ := f.svc.SetPiPath(good)
		slow <- st
	}()
	receive(t, entered, "the slower probe")
	if st := f.setPath(old); st.Path != old || st.Compatible {
		t.Fatalf("newer path status: %+v", st)
	}
	close(release)
	select {
	case st := <-slow:
		if st.Path != old {
			t.Fatalf("superseded check returned %+v", st)
		}
	case <-time.After(waitLimit):
		t.Fatal("the slower probe did not finish")
	}
	if st := f.svc.pi.Status(); st.Path != old || st.Compatible {
		t.Fatalf("the slower probe overwrote the newer path: %+v", st)
	}
	_, err := f.start()
	wantNotReady(t, err, "outside the supported range")
	if n := f.launches(good); n != 0 {
		t.Fatalf("the superseded pi launched %d times", n)
	}
}

func TestLateDiscoveryDoesNotOverwriteNewerPath(t *testing.T) {
	f := newPiFixture(t)
	good := f.install("good", "1.6.3")
	old := f.install("old", "0.1.0")
	if err := f.store.Update(func(c *settings.Settings) error { c.PiPath = good; return nil }); err != nil {
		t.Fatal(err)
	}
	// Begin the background probe the way startDiscovery does, but finish it
	// after the user's change.
	f.pi.mu.Lock()
	gen, cfg := f.pi.beginLocked()
	f.pi.mu.Unlock()
	if st := f.setPath(old); st.Path != old {
		t.Fatalf("newer path status: %+v", st)
	}
	if f.pi.finish(gen, f.pi.run(cfg)) {
		t.Fatal("a late discovery result was applied")
	}
	if st := f.pi.Status(); st.Path != old || st.Compatible {
		t.Fatalf("late discovery overwrote the newer path: %+v", st)
	}
	_, err := f.start()
	wantNotReady(t, err, "outside the supported range")
	if n := f.launches(good); n != 0 {
		t.Fatalf("the earlier pi launched %d times", n)
	}
}

func TestStaleProbeEndsFirstWait(t *testing.T) {
	f := newPiFixture(t)
	f.pi.mu.Lock()
	stale, _ := f.pi.beginLocked()
	f.pi.beginLocked() // A newer probe is still running.
	f.pi.mu.Unlock()
	f.pi.finish(stale, piinfo.Status{})
	ctx, cancel := context.WithTimeout(t.Context(), waitLimit)
	defer cancel()
	_, err := f.pi.Executable(ctx)
	wantNotReady(t, err, "still being checked")
}

func receive(t *testing.T, ch <-chan struct{}, what string) {
	t.Helper()
	select {
	case <-ch:
	case <-time.After(waitLimit):
		t.Fatalf("timed out waiting for %s", what)
	}
}
