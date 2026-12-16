# Projects

A project is a working directory for brandy. A project is usually a Git repository, but it can be any folder.

## Open a project

Use one of these methods:

1. Click Open a project folder in the sidebar.
2. Press `⌘O` (`Ctrl+O` on Windows and Linux).
3. Select File > Open project… from the menu.

After you select a directory, brandy adds it to the project list and makes it the current project. If a session from that project is open, brandy shows it; otherwise it shows a new chat. Sessions from the previous project stay open.

The project name is the directory name. brandy does not change project files and does not create its own database.

## Switch projects

Click a project in the sidebar to switch the current project.

After a switch:

- The top bar shows the new project name.
- The project tree shows sessions for the new project.
- The composer uses the new project as its working directory.

Open sessions stay open. Each session has its own pi process and working directory.

## Recent projects

The sidebar lists projects by last opened time and expands each project into its open and recent chats. brandy keeps up to 20 recent projects.

On the next launch, brandy restores the last project and the saved chats that were open, and shows the last selected one. Only that chat starts pi; the others are listed as open with **Not started** and start pi when you open one. If a project's trust is not decided yet, its chat starts after you decide in the trust dialog; until then it stays listed and not started. A chat whose session file was moved or deleted is dropped from the list, and brandy says so. A new chat that has no reply yet is not saved, so it is not restored and selecting it does not replace the saved chat. Closing a chat removes it from the list, and closing the selected saved chat clears that restore target unless another saved chat has already taken its place. Closed chats remain available in history.

If the last project was moved or deleted, opening a session can fail. Open the project directory again.

## Project trust

brandy shows a trust dialog the first time you open a project with project-level pi resources.

Project-level resources include:

- `.pi/settings.json`
- `.pi/mcp.json`
- `.pi/extensions`
- `.pi/skills`
- `.pi/prompts`
- `.pi/themes`
- `.pi/SYSTEM.md`
- `.pi/APPEND_SYSTEM.md`
- `.agents/skills` in the project root or an ancestor directory

Select Trust project to let pi load these resources. Select Don't trust to let pi skip them.

brandy stores the decision per project and asks again if a trusted project's resources change. An open session keeps the trust state from its start. To change the trust scope, close the session and open a new one.

Trust also decides whether brandy runs Git in the project. A project without pi resources shows no dialog when you open it; Changes and Worktrees offer Review trust instead. See [Changes and files](/guide/changes#changes).

See [Trust, approvals, and plan mode](/guide/approvals) for the full trust dialog.

## Worktrees

Git worktrees let one repository have multiple checkouts.

brandy can list, create, open, and remove worktrees. You can open a worktree directory as a normal project.

See [Worktrees](/guide/worktrees) for the full use.

## Project files

brandy reads project files. It does not replace project files and does not create hidden directories in the project.

pi can run commands and change files in the project. The result depends on the tools you allow and the session's permission mode.

## Next

- [Sessions](/guide/sessions): create and resume sessions.
- [Composer](/guide/composer): send messages.
- [Worktrees](/guide/worktrees): check out one repository in parallel.
