package app

import (
	"context"
	"fmt"
	"sync"

	"brandy-agent/internal/piinfo"
	"brandy-agent/internal/settings"
	"brandy-agent/internal/shellpath"
)

// PiResolver is the single source of the pi executable for new sessions,
// sign-in, and the model list. It is owned by Service and is not bound to the
// page: only the configured path and an explicit check change it.
//
// Each probe takes a generation number. A result applies only while its
// generation is the latest, so a slow probe of an older setting cannot
// overwrite a newer one.
type PiResolver struct {
	store    *settings.Store
	discover func(context.Context, string) piinfo.Status

	mu      sync.Mutex
	status  PiStatus
	exe     string // the compatible executable, or "" when pi is not ready
	gen     uint64
	started bool
	ready   chan struct{} // closed when the first probe of any generation ends
	isReady bool
}

// NewPiResolver creates a resolver that reads the configured path from store.
func NewPiResolver(store *settings.Store) *PiResolver {
	return &PiResolver{
		store:    store,
		discover: piinfo.Discover,
		status:   PiStatus{Checking: true},
		ready:    make(chan struct{}),
	}
}

// Executable returns the compatible pi executable. Before the first probe
// finishes it waits for that probe or for ctx. It never falls back to another
// installation: when the resolved pi is missing or incompatible, it returns
// an error with the reason.
func (r *PiResolver) Executable(ctx context.Context) (string, error) {
	pi, err := r.Resolve(ctx)
	return pi.Path, err
}

// Resolve is Executable with the version the probe reported.
func (r *PiResolver) Resolve(ctx context.Context) (piinfo.Executable, error) {
	r.startDiscovery()
	select {
	case <-r.ready:
	case <-ctx.Done():
		return piinfo.Executable{}, fmt.Errorf("pi is not ready: %w", ctx.Err())
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.exe != "" {
		return piinfo.Executable{Path: r.exe, Version: r.status.Version}, nil
	}
	reason := r.status.Error
	switch {
	case r.status.Checking:
		reason = "pi is still being checked"
	case reason == "":
		reason = "pi was not found"
	}
	return piinfo.Executable{}, fmt.Errorf("pi is not ready: %s", reason)
}

// Status returns the latest applied result.
func (r *PiResolver) Status() PiStatus {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.status
}

// startDiscovery runs the first probe in the background unless a probe has
// already started.
func (r *PiResolver) startDiscovery() {
	r.mu.Lock()
	if r.started {
		r.mu.Unlock()
		return
	}
	gen, cfg := r.beginLocked()
	r.mu.Unlock()
	go func() {
		if r.finish(gen, r.run(cfg)) {
			PiStatusEvent.Broadcast(PiStatusChanged{Status: r.Status()})
		}
	}()
}

// Check probes the configured path synchronously and returns the latest
// applied status.
func (r *PiResolver) Check() PiStatus {
	r.mu.Lock()
	gen, cfg := r.beginLocked()
	r.mu.Unlock()
	r.finish(gen, r.run(cfg))
	return r.Status()
}

// beginLocked starts a new generation and snapshots the settings it probes.
func (r *PiResolver) beginLocked() (uint64, settings.Settings) {
	r.gen++
	r.started = true
	return r.gen, r.store.Snapshot()
}

func (r *PiResolver) run(cfg settings.Settings) piinfo.Status {
	shellpath.Apply()
	return r.discover(context.Background(), cfg.PiPath)
}

// finish applies st when gen is still current and reports whether it did.
// Any finished probe ends the first wait in Executable.
func (r *PiResolver) finish(gen uint64, st piinfo.Status) bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	if !r.isReady {
		r.isReady = true
		close(r.ready)
	}
	if gen != r.gen {
		return false
	}
	r.exe = ""
	if st.Found && st.Compatible {
		r.exe = st.Path
	}
	r.status = PiStatus{
		Found:      st.Found,
		Path:       st.Path,
		Version:    st.Version,
		Compatible: st.Compatible,
		Error:      st.Error,
		Source:     st.Source,
	}
	return true
}
