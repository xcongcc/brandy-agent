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

- A stage checkbox. It is checked when all of the file's changes are staged, shows a dash when only some are, and is empty when none are. See [Stage changes](#stage-changes).
- A status letter: `M` modified, `A` added, `D` deleted, `R` renamed, `C` copied, `U` untracked or conflicted. Untracked files show a green `U`; conflicts show a gray `U`.
- The file path. A renamed file also shows the old path.
- Added and deleted line counts.

Without a Git repository, the panel shows "Not a git repository".

brandy runs Git in a project only after you trust it, because a repository's own settings can run commands. In a repository you have not trusted, the tab shows "Changes need project trust" with the repository folder and a Review trust button. Review trust opens the trust dialog; after you trust the project, the panel reads the changes. Existing projects ask once, including projects without pi resources. See [Data, security, and privacy](/reference/data#git-and-untrusted-repositories).

Without changes, the panel shows "No changes".

### View a diff

Click a file name to open the diff dialog.

- The dialog shows the file's unstaged changes and its staged changes in two sections, split into hunks. See [Stage changes](#stage-changes).
- An untracked file appears as a full addition.
- A binary file has no text diff.
- An untracked file larger than 2 MB, a file that is not a regular file, or a link that points outside the repository is not read. The dialog shows a message instead of a diff.

The dialog can copy the patch, which compares the working tree with `HEAD` and includes staged and unstaged changes. You can send the patch to other tools or save it.

The Reveal button shows the file in the system file manager. If that fails, brandy shows an error message.

### Stage changes {#stage-changes}

Staging chooses what the next commit records.

- To stage or unstage a whole file, click its checkbox in the Changes list. A file with only some changes staged is staged in full.
- To stage part of a file, open its diff. Select hunks in the Unstaged section, with the mouse or with Tab and Space, then click Stage selected. In the Staged section, Unstage selected moves hunks back.
- Discard selected removes the selected unstaged hunks from the file on disk, after a confirmation. Staged changes are kept. brandy has no undo.
- Some changes can only be staged as a whole file: untracked, new, deleted, and binary files, renames in the index, submodules, symbolic links, and very large diffs. The dialog says why and offers Stage file or Unstage file.
- A change to the file's mode (such as the executable bit) is left out when you stage hunks; stage the whole file to include it.
- A file with merge conflicts cannot be staged in brandy. Resolve the conflict in your editor or a terminal first.

If the file changed after the dialog showed it, for example because pi edited it, brandy refuses the action, says so, and shows the current hunks. Nothing is staged or discarded in that case.

### Commit

The commit box is below the Changes list. Write a message and click Commit, or press `⌘Enter` (`Ctrl+Enter` on Windows and Linux) in the message field. Commit is available once a message is written and at least one file is staged.

- The commit records exactly what is staged. Unstaged changes stay in the working tree.
- The author is your Git identity (`user.name` and `user.email`). brandy adds nothing to the message.
- Git hooks such as `pre-commit` and `commit-msg` do not run, and the commit is not signed. If your Git configuration signs commits (`commit.gpgSign`), brandy refuses to commit; commit in a terminal instead.
- brandy refuses to commit while a merge, rebase, cherry-pick, or revert is in progress, or while a file has conflicts.
- brandy cannot amend a commit, push, or open a pull request.

### Ask pi for a review {#review}

Review… below the Changes list asks pi to review changes in the chat shown beside the panel. pi reads the changes, may look at more of the code, and ends with a verdict: Approved, or Changes requested with findings that each name a file and a line.

1. Click Review…. The chat must be idle.
2. Under What to review, choose:
   - Uncommitted changes: staged, unstaged, and untracked files compared with `HEAD`.
   - Staged changes: what the next commit would record.
   - Branch changes: the commits on the current branch since it left a base branch or commit, such as `main` or `origin/main`. Uncommitted changes are not included.
3. Click Start review.

During the review:

- pi can read files and run read-only commands. Edits, file writes, and commands that change files or the repository are blocked without asking. Read-only commands still follow your [approval mode](/guide/approvals), so a command that reads outside the project can still ask.
- The chat shows a "Review requested" row naming what is reviewed, not the diff pi received.
- A diff larger than 200 KB is cut short. The row says how many files were left out, and pi is told that the review covers part of the change.
- Untracked files that cannot be shown, such as binary files, are named to pi and counted in the row; they do not mean the diff was cut. An untracked symbolic link is shown as the path it points to; brandy does not read the file behind it.
- To stop a running review, stop the run as usual. A review that has not started running can be ended with Cancel review below the Changes list.

When pi finishes, brandy checks the verdict before showing it: every finding must name a file and lines shown in the reviewed diff, and Approved cannot carry a finding marked Must fix. pi gets the reasons and up to three attempts. A verdict that still does not match is not shown as a result; the chat says so and lists the reasons.

The review is a guardrail like plan mode, not a sandbox: a command that is not recognised as writing can still change files. Commands that run the project's own code, such as `npm test`, `make`, or `bun run build`, are still allowed. They run whatever the reviewed change put in the project, and text in the changes can try to talk pi into running them, so review changes you do not trust with your approval mode on Default, and read what each command does before you allow it. The review result is advice; brandy does not apply its findings.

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
