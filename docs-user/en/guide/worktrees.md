# Worktrees

A Git worktree gives one repository multiple checkouts. Each checkout can use a different branch.

brandy can list, create, open, and remove worktrees.


## Open the worktree dialog

1. Press `⌘K` (`Ctrl+K` on Windows and Linux) to open the command palette.
2. Select Manage worktrees….

The dialog needs a current project. Without a project, it asks you to open one.

Listing and creating worktrees runs Git, so the project must be trusted. In a repository you have not trusted, the dialog shows the repository folder and a Review trust button, and the New worktree fields are disabled. Review trust closes the worktree dialog, opens the trust dialog, and reopens the worktree dialog when you are done.

## View worktrees

The list shows all worktrees of the repository.

Each entry shows:

- The branch name.
- The detached HEAD state.
- The lock state.
- The directory path.

The main worktree and linked worktrees appear in the list. You cannot remove the main worktree.

## Create a worktree

Fill in the New worktree area:

| Field | Description |
|---|---|
| Absolute path | The directory for the new worktree |
| Branch | A new branch name or an existing branch name |
| Create branch | Create a new branch |

When Create branch is on:

- The branch name is required.
- pi creates a branch from `HEAD`.
- The new worktree checks out that branch.

When Create branch is off:

- The branch name is optional.
- If you enter a branch name, brandy checks it out.
- If you leave it empty, Git uses the default behavior.

After you click Create worktree, brandy runs `git worktree add`.

On success:

- The list refreshes.
- The new directory appears in the list.
- You can click Open to open the directory as a project.
- The new worktree keeps the source project's trust. If brandy could not save that trust, it says so, and the new project asks for trust when you open it.

On failure, brandy shows the Git error. Common causes:

- The directory exists.
- The branch exists.
- The path is not writable.
- The branch is checked out in another worktree.

## Open a worktree

Click Open on a worktree entry.

brandy opens the directory as a project. You can then:

- Create a session in the project.
- View changes in the directory.
- Use the branch of the directory.

A worktree directory is a normal project. Project trust rules apply. A worktree created in brandy keeps the source project's trust, unless its pi resources differ from the ones you approved; then brandy asks again. A worktree created outside brandy, or a folder you open by hand, asks like any other project.

## Remove a worktree

Click Remove.

After you confirm, brandy tries a normal removal.

If Git finds uncommitted files, it refuses the removal. brandy then shows a second confirmation dialog.

The second dialog explains:

- Forced removal deletes uncommitted files.
- The branch and committed work stay in the repository.

After you confirm, Git deletes the directory.

You cannot remove:

- The main worktree.
- A locked worktree. Unlock it in Git first.
- A directory used by another process.

Removing a worktree does not delete the branch. Use Git commands or pi Git tools to delete a branch.

## Worktrees and sessions

A worktree is a separate directory. A session in a worktree uses that directory as its working directory.

pi manages session files. brandy lists sessions by project directory.

When you switch between worktrees, check the current project. The top bar and sidebar show the project name.

## Next

- [Projects](/guide/projects): open and manage projects.
- [Sessions](/guide/sessions): create sessions in a project.
- [Changes and files](/guide/changes): view changes in a worktree.
