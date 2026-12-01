package gitx

import (
	"context"
	"errors"
	"path/filepath"
	"strings"
)

// Worktree is one entry of `git worktree list --porcelain`.
type Worktree struct {
	Path     string `json:"path"`
	Head     string `json:"head,omitempty"`
	Branch   string `json:"branch,omitempty"`
	Bare     bool   `json:"bare,omitempty"`
	Detached bool   `json:"detached,omitempty"`
	Locked   bool   `json:"locked,omitempty"`
	Prunable bool   `json:"prunable,omitempty"`
}

// Worktrees lists the repository's worktrees.
func (s *Service) Worktrees(ctx context.Context, workspace string) ([]Worktree, error) {
	dir, _, err := s.open(workspace)
	if err != nil {
		return nil, err
	}
	out, err := run(ctx, dir, "worktree", "list", "--porcelain")
	if err != nil {
		return nil, err
	}
	var list []Worktree
	var current *Worktree
	flush := func() {
		if current != nil && current.Path != "" {
			list = append(list, *current)
		}
		current = nil
	}
	for _, line := range strings.Split(out, "\n") {
		line = strings.TrimRight(line, "\r")
		if line == "" {
			flush()
			continue
		}
		key, value, _ := strings.Cut(line, " ")
		if key == "worktree" {
			flush()
			current = &Worktree{Path: value}
			continue
		}
		if current == nil {
			continue
		}
		switch key {
		case "HEAD":
			current.Head = value
		case "branch":
			current.Branch = strings.TrimPrefix(value, "refs/heads/")
		case "bare":
			current.Bare = true
		case "detached":
			current.Detached = true
		case "locked":
			current.Locked = true
		case "prunable":
			current.Prunable = true
		}
	}
	flush()
	for i := range list {
		if resolved, err := filepath.EvalSymlinks(list[i].Path); err == nil {
			list[i].Path = resolved
		}
	}
	return list, nil
}

// AddWorktreeResult reports what happened after git created a worktree.
type AddWorktreeResult struct {
	// TrustSaved reports that the new worktree received the source
	// project's trust. When false the worktree exists but asks for trust
	// when it is opened.
	TrustSaved bool `json:"trustSaved"`
}

// AddWorktree creates a worktree at path. When createBranch is true, branch is
// created from HEAD; otherwise it is checked out. The new worktree then
// inherits the workspace's trust; a failure to save it is reported in the
// result, not as an error, because the worktree was created.
func (s *Service) AddWorktree(ctx context.Context, workspace, path, branch string, createBranch bool) (AddWorktreeResult, error) {
	path = strings.TrimSpace(path)
	branch = strings.TrimSpace(branch)
	if path == "" {
		return AddWorktreeResult{}, errors.New("worktree path is required")
	}
	if createBranch && branch == "" {
		return AddWorktreeResult{}, errors.New("branch name is required")
	}
	dir, _, err := s.open(workspace)
	if err != nil {
		return AddWorktreeResult{}, err
	}
	abs, err := filepath.Abs(path)
	if err != nil {
		return AddWorktreeResult{}, err
	}
	args := []string{"worktree", "add"}
	if createBranch {
		args = append(args, "-b", branch, abs)
	} else {
		args = append(args, abs)
		if branch != "" {
			args = append(args, branch)
		}
	}
	if _, err := run(ctx, dir, args...); err != nil {
		return AddWorktreeResult{}, err
	}
	if s.gate.Inherit == nil {
		return AddWorktreeResult{}, nil
	}
	if err := s.gate.Inherit(dir, abs); err != nil {
		return AddWorktreeResult{}, nil
	}
	return AddWorktreeResult{TrustSaved: true}, nil
}

// RemoveWorktree removes a linked worktree. The main worktree cannot be
// removed by git and is reported as an error.
func (s *Service) RemoveWorktree(ctx context.Context, workspace, path string, force bool) error {
	path = strings.TrimSpace(path)
	if path == "" {
		return errors.New("worktree path is required")
	}
	dir, _, err := s.open(workspace)
	if err != nil {
		return err
	}
	abs, err := filepath.Abs(path)
	if err != nil {
		return err
	}
	args := []string{"worktree", "remove"}
	if force {
		args = append(args, "--force")
	}
	args = append(args, abs)
	_, err = run(ctx, dir, args...)
	return err
}
