package gitx

import (
	"bytes"
	"context"
	"errors"
	"os"
	"os/exec"
	"strings"
	"time"
)

// This file is brandy's only entry point for starting git; entry_test.go
// fails on any other non-test exec of "git". Callers check project trust
// before they reach it.

// command creates the git process. Tests swap it to record the arguments and
// environment without starting git.
var command = exec.CommandContext

// gitTimeout bounds one git command.
const gitTimeout = 8 * time.Second

// hardening is prepended to every command. Repository configuration can name
// programs that git runs: core.fsmonitor on any index refresh, and hooks
// (post-index-change from status, post-checkout and reference-transaction
// from restore and worktree add). -c reaches git's own child processes, such
// as the submodule recursion of status, through GIT_CONFIG_PARAMETERS.
var hardening = []string{"-c", "core.fsmonitor=false", "-c", "core.hooksPath=" + os.DevNull}

// diffHardening follows "diff": textconv drivers and external diff programs
// (diff.external, diff.<driver>.command, GIT_EXTERNAL_DIFF) are commands too.
var diffHardening = []string{"--no-textconv", "--no-ext-diff"}

// discoveryEnv redirects which repository git uses. It is removed so git acts
// on the repository workspace.FindGitRepo found from the folder.
var discoveryEnv = []string{"GIT_DIR", "GIT_WORK_TREE", "GIT_COMMON_DIR", "GIT_INDEX_FILE", "GIT_OBJECT_DIRECTORY"}

// gitArgs returns the full git argument list for args run in dir.
func gitArgs(dir string, args []string) []string {
	out := append([]string{}, hardening...)
	out = append(out, "-C", dir)
	if len(args) > 0 && args[0] == "diff" {
		out = append(out, "diff")
		out = append(out, diffHardening...)
		return append(out, args[1:]...)
	}
	return append(out, args...)
}

// lazyFetchAllowed reports the one command that may fetch missing objects in
// a partial clone: worktree add must check out blobs it does not have yet.
// Elsewhere a lazy fetch would run the repository's transport configuration
// (core.sshCommand, remote and credential helpers) just to show a diff.
func lazyFetchAllowed(args []string) bool {
	return len(args) >= 2 && args[0] == "worktree" && args[1] == "add"
}

// gitEnv returns base without the discovery variables, with literal
// pathspecs, without terminal prompts, and, unless lazy fetches are allowed,
// with GIT_NO_LAZY_FETCH=1 (honoured by git 2.44 and later).
func gitEnv(base []string, args []string) []string {
	out := make([]string, 0, len(base)+2)
	for _, kv := range base {
		name, _, _ := strings.Cut(kv, "=")
		drop := false
		if strings.EqualFold(name, "GIT_NO_LAZY_FETCH") {
			continue
		}
		for _, v := range discoveryEnv {
			if strings.EqualFold(name, v) {
				drop = true
				break
			}
		}
		if !drop {
			out = append(out, kv)
		}
	}
	// Paths come from status output or the renderer and name files, never
	// globs or pathspec magic.
	out = append(out, "GIT_LITERAL_PATHSPECS=1", "GIT_TERMINAL_PROMPT=0")
	if !lazyFetchAllowed(args) {
		out = append(out, "GIT_NO_LAZY_FETCH=1")
	}
	return out
}

// run starts git in dir with the fixed hardening and returns its standard
// output. A failure is reported with git's standard error.
func run(ctx context.Context, dir string, args ...string) (string, error) {
	cctx, cancel := context.WithTimeout(ctx, gitTimeout)
	defer cancel()
	cmd := command(cctx, "git", gitArgs(dir, args)...)
	cmd.Env = gitEnv(os.Environ(), args)
	var stdout, stderr bytes.Buffer
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr
	if err := cmd.Run(); err != nil {
		msg := strings.TrimSpace(stderr.String())
		if msg == "" {
			msg = err.Error()
		}
		return "", errors.New(msg)
	}
	return stdout.String(), nil
}

// ListFiles returns the tracked and untracked, not ignored, files below dir,
// relative to dir. It is a package function rather than a Service method, so
// the renderer cannot call it; callers must have checked trust.
func ListFiles(ctx context.Context, dir string) ([]string, error) {
	out, err := run(ctx, dir, "ls-files", "--cached", "--others", "--exclude-standard", "-z")
	if err != nil {
		return nil, err
	}
	var files []string
	for _, p := range strings.Split(out, "\x00") {
		if p != "" {
			files = append(files, p)
		}
	}
	return files, nil
}
