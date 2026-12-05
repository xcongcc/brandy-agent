# Changes and files

The right panel shows project changes, files, plans, and subagent activity.


## Open the right panel

Use one of these methods:

1. Click the button at the right of the top bar.
2. Press `⌘⇧G` (`Ctrl+Shift+G` on Windows and Linux).
3. Select View > Toggle changes panel from the menu.

The panel has four tabs: Changes, Files, Plan, and Agents. When the panel is narrow, tabs other than the current one show only their icon and count; hover over a tab or move focus to it to see its name.

The top of the panel shows the current Git branch and the number of commits ahead of or behind the remote.

The refresh button at the top right rereads Git status and the file list.

When you switch to another project, the panel clears the previous project's changes and files and closes an open diff, preview, or revert confirmation. The selected tab stays.

## Changes

The Changes tab lists changes in the working tree.

Each file shows:

- A status letter: `M` modified, `A` added, `D` deleted, `R` renamed, `C` copied, `U` untracked or conflicted. Untracked files show a green `U`; conflicts show a gray `U`.
- The file path. A renamed file also shows the old path.
- Added and deleted line counts.
- A staged marker. A blue dot means the file has staged content.

Without a Git repository, the panel shows "Not a git repository".

brandy runs Git in a project only after you trust it, because a repository's own settings can run commands. In a repository you have not trusted, the tab shows "Changes need project trust" with the repository folder and a Review trust button. Review trust opens the trust dialog; after you trust the project, the panel reads the changes. Existing projects ask once, including projects without pi resources. See [Data, security, and privacy](/reference/data#git-and-untrusted-repositories).

Without changes, the panel shows "No changes".

### View a diff

Click a file name to open the diff dialog.

- The diff compares the working tree with `HEAD`.
- It includes staged and unstaged changes.
- An untracked file appears as a full addition.
- A binary file has no text diff.
- An untracked file larger than 2 MB, a file that is not a regular file, or a link that points outside the repository is not read. The dialog shows a message instead of a diff.

The dialog can copy the patch. You can send the patch to other tools or save it.

The Reveal button shows the file in the system file manager. If that fails, brandy shows an error message.

### Revert a file

Move the mouse over a file row, then click the revert button on the right.

brandy shows a confirmation dialog. After you confirm:

- The file returns to the `HEAD` content.
- Staged and unstaged changes are discarded.
- Only that file changes. Other files, including files with similar names, keep their staged and unstaged changes.
- brandy has no undo.

Untracked, added (`A`), renamed (`R`), and copied (`C`) files have no `HEAD` version at their path. Revert is not offered for them, so their content is never deleted.

Revert only files you have checked. Revert changes the working tree directly.

## Files

The Files tab lists project files. Each row shows the file name first, followed by its directory when present.

- Without a search, the tab lists the first 300 files. A larger project shows a note below the list; search to find the other files.
- The search box at the top searches all project files by path and shows up to 50 best matches, ranked like `@` file suggestions in the composer. A note says when only the top 50 are shown; refine the search to narrow them.
- Click a file to open a read-only preview.

The preview shows file content. Text files can be copied after the read succeeds. Copy is disabled while reading or if the read fails.

- A file larger than 512 KB is truncated. If the limit falls inside a UTF-8 character, the preview omits that incomplete character.
- A binary file shows only its size.
- The Reveal button shows the file in the system file manager.

In a trusted Git repository the file list comes from Git. Otherwise, including before you trust the project, brandy walks the project directory without Git and skips common build and dependency directories; files that `.gitignore` excludes can then appear.

brandy reads at most 50,000 files of a project. Files beyond that are neither listed nor found by search.

## Plan

The Plan tab shows the pi todo list.

- A completed step has a check mark.
- The current step is highlighted and has a Current label.
- The tab shows the completed count and total count.

The plan comes from pi todo state. brandy reads it and does not change it.

## Agents

The Agents tab shows subagent activity.

Each row shows:

- The subagent name or description.
- The agent type.
- The status: running, complete, or error.
- A result excerpt.

Subagent activity comes from pi tool calls and results. brandy does not start its own subagents.

## Refresh timing

The right panel refreshes automatically when:

- You switch sessions.
- The session produces a new message.
- The run state changes.
- You click the refresh button.

Git commands run on this computer, only in trusted projects. The first read can be slow in a large repository.

## Next

- [Trust, approvals, and plan mode](/guide/approvals): control change permissions.
- [Worktrees](/guide/worktrees): work in parallel directories.
- [Troubleshooting](/reference/troubleshooting): solve Git and file problems.
