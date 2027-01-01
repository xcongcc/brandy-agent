# Trust, approvals, and plan mode

Three features control different scopes:

| Feature | Scope |
|---|---|
| Project trust | Whether project-level pi resources load and whether brandy runs Git in the project |
| Approval | Whether one tool call runs |
| Plan mode | Whether the current session can change files |

None of them replaces system isolation.

## Project trust

pi can load project-level resources. These resources can contain executable code:

- `.pi/settings.json`
- `.pi/mcp.json`
- `.pi/extensions`
- `.pi/skills`
- `.pi/prompts`
- `.pi/themes`
- `.pi/SYSTEM.md`
- `.pi/APPEND_SYSTEM.md`
- `.agents/skills` in the project root or an ancestor directory

brandy shows a trust dialog the first time you open a project with these resources.


The dialog lists the detected resources. Check the paths and content, then select:

- Trust project: pi loads these resources.
- Don't trust: pi skips them.

brandy reads pi's trust record but does not write to it. brandy stores its own decision in its settings.

If you trusted a project and its resources change later, for example a new extension appears or a skill file is edited, brandy asks again with "Project resources changed" and lists what is there now. pi does not load the project resources until you trust the project again. Edits brandy makes for you, such as adding a project MCP server, do not ask again. A project you chose not to trust stays untrusted.

An open session keeps the trust state from its start. After you change trust, close the session and open it again.

The same decision lets brandy run Git for Changes, Diff, Revert, staging, commit, and Worktrees. When the project is in a Git repository, the dialog names that repository and, for a linked worktree or submodule, the folder that holds its Git settings. Review trust in Changes or Worktrees opens the dialog even for a folder without pi resources; it then says that trusting only lets brandy run Git there. See [Data, security, and privacy](/reference/data#git-and-untrusted-repositories).

Trust only a project you have checked. Extensions and skills can change model behavior. Extensions can also run code.

## Approval

An approval decides whether one tool call runs.

Each session has a permission mode:

| Mode | Behavior |
|---|---|
| Default | Ask when the Smart checks below flag a call: destructive commands, sensitive files, and shell commands, edits, or writes outside the workspace |
| Auto | Calls Smart does not flag run. For a flagged call, an AI check with the session's model decides whether it runs or asks you. Some calls always ask; see [Auto](#auto) |
| Full access | Do not show built-in approvals |

### Choose a mode

The shield button next to Plan in the composer shows the mode of the current session. In Default and Auto it is a bare shield (half filled in Auto); point at it to see the mode name. In Full access it also reads Full access. Click it and choose Default, Auto, or Full access.

- The change applies to the session's next tool call, also during a run. An approval dialog that is already open keeps its question, and your answer decides that call.
- brandy saves the mode in the session file. The session keeps it after a restart, and a fork or clone of the session starts with it.
- Choosing Full access asks for confirmation every time. Cancel keeps the current mode. Default and Auto apply at once.
- On an empty composer, the choice applies to the chat that your first message starts.

Settings → Approvals → Default for new sessions sets the mode that new sessions start with: Default, Auto, or Full access. Choosing Full access there also asks for confirmation. Changing the default never changes an existing session. A session without a saved mode uses the default from when it was opened and saves it with its next message.

When built-in approvals are off (see [Other guard extensions](#other-guard-extensions)), the button is a crossed-out shield; point at it to see Approvals off or Other guard. It cannot be changed.

Full access and Auto do not change plan mode or project trust. Neither is a sandbox: tools run with your account's permissions.

### Auto

In Auto, a call that Smart does not flag runs, as in Default. For a call that Smart flags, brandy asks the session's current model whether the call is low-risk and fits your request. The model can only let the call run or leave it to you; it never denies a call.

- **Runs:** the model answered "allow" at low risk. The tool card shows an **Auto-approved** badge with the model's reason; point at it for the full text. The reason is the model's own words and is not translated. The same call (same tool and the same command, or for an extension tool the same input) later in the session runs without a new check and gets the same badge.
- **Asks you:** the model answered "ask", or "allow" at medium or high risk. The approval dialog shows its risk and reason.
- **Asks you with a note:** the check could not decide. The dialog says why: the check timed out (after 8 seconds), no model is selected, the command is too long to check (over 2 KB), the provider returned an error, or the answer was cut off, empty, or not in the expected format. brandy does not retry and stays in Auto.
- **Stops:** when you stop the run while the check is running, the call is cancelled without a dialog.

These calls always ask you in Auto, without the AI check:

| Always asks | Examples |
|---|---|
| Elevated privileges | `sudo`, `doas`, `su`, `pkexec`, `run0`, `runas`, `gsudo`, also written `\sudo`, `"sudo"`, or `/usr/bin/sudo`, or run by `rg --pre sudo`; PowerShell `Start-Process -Verb RunAs` |
| Downloaded scripts | `curl … \| sh`, `curl … \| python3` and other interpreters, `sh -c "$(curl …)"`, `bash <(curl …)`, `. <(curl …)`, `eval "$(curl …)"`, PowerShell `iex (irm …)` |
| System and disk commands | `mkfs`, `shutdown`, `reboot`, `dd if=` |
| Fork bombs | `:(){ :\|:& };:` |
| Force pushes | `git push --force`, `--force-with-lease`, `-f`, `git push origin +main`, `git push --mirror`, also with Git options first (`git -C <dir> push -f`) |
| Credentials and secrets | Any sensitive file or credential folder in a command, edit, read, or search |
| Changes outside the project | Edits and writes outside the workspace, shell commands that change files with a path outside it, and any PowerShell command with a path outside it |

In Auto, a search that names a path outside the project still asks you directly, for example `grep -rn rm /etc`.

So the AI check only sees flagged shell commands and extension tools; edits and file contents never reach it.

What brandy sends for each check, as data in one extra request to the session's model:

- the tool name and the command, or the extension tool's input as JSON (up to 2 KB; longer calls ask you instead);
- the reasons Smart flagged the call;
- the workspace path and the operating system;
- the text of your latest message, up to 1 KB (a longer message is cut and marked `[truncated]`).

File contents, earlier messages, images, and tool results are not sent. The request goes to the provider of the session's model, which already receives your conversation. Your provider bills it, and its usage is not shown in the session's usage. Expect a short delay on each flagged call.

Switching modes while an approval dialog is open does not close it: your answer still decides that call, and the new mode applies from the next call. A check that is already running finishes under the mode it started in. Each switch forgets earlier AI approvals, so a session switched back to Auto checks again. Allow for this session from the dialog is your decision and survives switches.

Auto is a convenience, not a security boundary. A model can be wrong or misled by text in the command, which is why the calls above always ask.

### What Smart checks

Smart checks:

- Destructive shell commands, for example recursive deletion, forced Git operations, system changes, and package installs. Package installs include npm's short forms such as `npm i` and `npm isntall`, `pnpm i`, `bun i`, and `bun a`, and global installs anywhere in the command (`-g`, `--global`, `--location=global`, `npm -g i x`, `yarn global add`). Removing packages asks like installing them (`npm uninstall x`, `npm rm x`, `pnpm rm x`). Commands that change the whole computer or your own configuration ask as installs for the whole computer: `npm link`, `pnpm link`, `bun link`, `yarn link`, global removals (`npm uninstall -g x`), `npm config set` (also for pnpm and yarn), `corepack enable`, `corepack install -g`, `pnpm env use --global`, `pnpm setup`, `bun upgrade`, a command that sets `npm_config_global`, `npm_config_location`, or `npm_config_prefix`, and `pip`, `pipx`, `uv tool`, `brew`, `cargo`, `gem`, `go install`, `deno install -g`, `volta`, and `nvm` installs. Quotes and escapes do not change this: `npm "i" -g x`, `"npm" i -g x`, `n\pm i -g x`, `"rm" -rf build`, and in PowerShell `& "npm" i -g x` or `Start-Process npm 'i -g x'` ask like the plain command, also behind `command`, `env`, `npx`, or `bunx`. When Smart cannot read the program name (`$PM i -g x`), it asks if the words after it would be a package command or `-r -f`; it also asks when it cannot read the subcommand (`npm $verb x`). `npm ci` does not ask: it installs what the lockfile lists and, like `npm run`, runs the project's own scripts. It also runs the install scripts of the dependencies in the lockfile; npm 12 blocks those unless you allow them, older npm versions run them. Forced Git operations include `git reset --hard`, `git clean -f`, `git checkout -f` (also `--merge`, `--ours`, `--theirs`), `git checkout <file>`, `git restore <file>`, `git switch -f` (also `-m`, `--discard-changes`), deleting remote branches (`git push --delete`, `git push origin :branch`, `--prune`), and `git stash drop` and `git stash clear`. Abbreviated options such as `git reset --har` count too. Smart cannot tell a branch name from a file name, so any `git checkout <name>` without a branch option asks, for example `git checkout main`; use `git switch main` to switch branches without a prompt.
  Rewriting or deleting local history does not ask: `git rebase`, `git commit --amend`, `git branch -D`/`-f`, and `git tag -d` can be undone from `git reflog` or from the id Git prints, and `git stash pop` keeps the stash when it cannot apply cleanly. Dropped or cleared stashes cannot be listed again, so those ask.
- Commands whose options run another program: `rg` with `--pre`, `--pre-glob`, or `--hostname-bin`.
- Shell command paths outside the workspace, including absolute paths, `../` paths, and `$HOME` paths. On Windows, `$env:USERPROFILE`, `${env:USERPROFILE}`, and `%USERPROFILE%` paths count as home paths.
- Edits or writes to files outside the workspace.
- Sensitive files, for example `.env`, SSH private keys, npm and PyPI credentials, and `auth.json`, in shell commands, edits, and writes.
- Reads, searches, and listings (`read`, `grep`, `find`, `ls`) of sensitive files or of `~/.ssh`, `~/.aws`, and `~/.gnupg`, and `grep` globs that aim at sensitive files, for example `.env*` or `id_*`.
- A `grep` of your home directory or a parent of it, because the search reaches `~/.ssh`, `~/.aws`, and `~/.gnupg`. It does not ask when the glob's directory part rules those directories out, for example `src/**/*.ts`. Listing your home directory with `ls` does not ask.
- pi's credential files in `~/.brandy-agent/agent`: `auth.json`, `models.json`, and `mcp.json`. A `grep` of `~/.brandy-agent/agent` or a parent directory asks unless its glob cannot match these files, for example `*.md`. Skills, prompts, and packages in that directory do not ask, and listing it with `ls` does not ask.
- Extension tools whose names look like tools that change files.

Reads outside the workspace do not ask unless the target is sensitive. pi reads skills and documentation from outside the workspace.

Smart reads a shell command word by word. When the whole command is one plain command, without `;`, `&&`, `|`, redirection, `$`, backticks, comments, globs, or a leading `NAME=value`, some words are known not to run:

- a commit or tag message: `git commit -m 'fix: su bug'`, `git tag -m 'su' v1`;
- the arguments of `echo`, `printf`, `grep`, and `rg`: `echo sudo`, `grep -rn shutdown src`, `echo "run npm install first"`. This does not apply to `printf -v` or to `rg` with `--pre`, `--pre-glob`, or `--hostname-bin`, which can run what they are given;
- the options of a `git push` or `git restore` without Git options before the subcommand, and of a `git checkout` that switches to a branch with `--track`, `-t`, `-b`, `-B`, `--orphan`, or `--detach`: `git push origin feature-fix`, `git push --follow-tags`, `git push --force-if-includes`, `git checkout --track origin/x`, `git restore --staged f`. Any other `git checkout` with options, such as `git checkout --quiet .`, still asks because it can overwrite files.

These words do not trigger the privilege, recursive deletion, system and disk, recursive permission, package, and Git checks: `git commit -m "rm -rf build"` runs without asking, while `echo x; rm -rf build` asks. Anything else keeps the plain checks, so `git push origin main && ls -f`, `echo sudo | sh`, and `ls # needs sudo` still ask. Other quoted arguments are read as commands, so `bash -c 'sudo ls'` and `ssh host "sudo reboot"` ask. PowerShell commands always keep the plain checks. On Windows, command names count in any case and with or without `.exe`, `.cmd`, or `.bat`, in the bash tool (Git Bash) and in PowerShell, so `git.exe push --force` and `RM.EXE -rf x` ask like `git push --force` and `rm -rf x`.

Smart uses heuristics. It does not cover every command. It does not follow aliases, shell functions, brace expansion (`{npm,i,-g,x}`), options kept in a variable (`npm i $flags x`), what a script or a `package.json` script runs, or a quoted command behind a program such as `ssh`, `uv run`, or `docker exec`, and it does not read npm configuration that already makes installs global (a `.npmrc` with `global=true`). Its list of installers is not complete: for example `winget`, `scoop`, and `choco` do not ask. A script interpreter can bypass the command checks, for example:

```sh
python3 -c "open('file.txt', 'w').write('x')"
```

Use a container, a VM, a restricted user, or pi's own isolation when you need a hard boundary.

### Approval dialog


The dialog shows:

- The tool name.
- The command or file path.
- Every reason Smart flagged the call.
- In Auto: why the call always asks, or what the AI check said.
- The options below. Always allow in this project appears only for some commands; see [Always allow](#always-allow).

Options:

| Option | Result |
|---|---|
| Allow once | Allow this call |
| Allow for this session | Do not ask again for the same operation in this session |
| Always allow in this project | Do not ask again for exactly this command in this project, in this and later sessions |
| Deny | Block the call and return the result to the model |

brandy does not auto-deny. The request waits until you choose. Screen readers announce the request ("Approval needed: Allow bash?"); focus moves to it unless you are typing elsewhere, and never to an option, so a stray Enter does not approve. Esc moves focus back to the composer and leaves the request waiting.

### Always allow

**Always allow in this project** saves one package command so that it no longer asks in this project, also in new sessions. It appears only when all of these hold:

- You trusted the project in brandy, or pi's trust record approves it, and its resources have not changed since. A folder without pi resources that you never trusted does not qualify.
- The call is a `bash` or PowerShell command. Edits, reads, searches, and extension tools are never saved.
- The whole command adds, installs, or removes packages in the project with npm, pnpm, yarn, or bun, for example `npm install`, `pnpm add -D typescript`, or `yarn remove left-pad`. It names packages from the registry, with an optional version, and only options that keep the change in the project, such as `-D` or `--save-dev`. Short forms such as `npm i` are not saved; write `npm install`.

Every other command asks every time and is never saved, in any mode. That includes any command that reaches outside the project, even one that only reads there (`ls /etc`, `cat ~/.netrc`), global installs (`npm install -g`, `yarn global add`), installs and changes for the whole computer (`pip install`, `brew install`, `cargo install`, `npm link`, `npm config set`, `corepack enable`), removals other than `remove` (`npm uninstall x`), a quoted spelling of a command (`npm "install" x` is not covered by a saved `npm install x`), packages from a path (including a version starting with `.`, such as `x@..`), URL, or Git repository, names or versions ending in `.tgz`, `.tar`, or `.tar.gz` (npm installs them from a file), versions with `*` (the shell matches it against file names; leave the version out instead), publishing, and a package command joined with another command (`npm install && …`). Calls that brandy always asks about are never saved either: elevated privileges, downloaded scripts, system and disk commands, fork bombs, force pushes, credentials and secrets, recursive deletion, destructive Git commands, recursive permission changes, and options that run another program. brandy checks this again every time it uses a saved command.

A saved command matches only the exact same text in the same project folder: `npm install` does not cover `npm install left-pad`, `npm install ` with a trailing space, or `npm install` in another project or a subfolder. A saved command runs whatever it runs at that moment; for example, `npm install` runs the package scripts in `package.json`.

Settings → Approvals → Always allowed commands lists the saved commands by project. **Remove** removes one and **Remove all** removes every one. The change applies from the next call, also in chats that are open. After you stop trusting a project, its saved commands no longer apply in sessions started afterwards; a running session keeps using them until you close it.

brandy stores the commands in `approvals.json` in its data folder; on macOS and Linux only your account can read or write it. If the file cannot be read, is damaged, or other users can read or write it, brandy applies none of the saved commands, says so once in each chat, and shows the reason in Settings → Approvals. **Reset saved approvals** keeps the old file as a backup next to it and starts an empty list.

### Other guard extensions

brandy detects `cc-safety-net` and `@juicesharp/rpiv-permissions` when they are listed in `packages` in `~/.brandy-agent/agent/settings.json`. An npm source matches by package name with any version. A Git URL or local path matches by its last path segment. An entry with `extensions: []` does not count. Installed files that are not listed, and other packages with similar names, are not detected.

brandy cannot see whether a listed guard is active in a running session.

When another guard is detected, brandy turns off built-in approvals by default. When both guards are on, you see two prompts.

You can force brandy approvals on in Settings. When both guards are on, each tool call can ask twice.

Use brandy approvals applies only to sessions started after the change. Open sessions keep the setting they started with; close and reopen a session to apply the change there. A fork or clone of an open session runs in that session's process and keeps its setting. The permission mode applies only in sessions started with approvals on; to turn approvals on for an open session, close and reopen it.

## Plan mode

Plan mode switches the session to read-only exploration.


To turn it on:

1. Click Plan below the composer.
2. The button shows Planning when plan mode is on.

Plan mode:

- Limits pi to read-only tools.
- Blocks file edits and writes.
- Blocks common mutating shell commands, for example `git push` (also `git -C <dir> push`), `git stash`, `git rm`, `mv`, and `cp`, also inside another command (`echo $(touch f)`) or written as `/bin/mv`, output redirections to a file, and every command that Smart flags as destructive. `rg --pre` is blocked.
- Blocks commands whose options or subcommands write files or run code:
  - `sed -i` (also `--in-place`) or a `sed` script with `w` or `e`;
  - `dd of=`, `tar` except `-t`/`tf`, `unzip` except `-l`, `zip`, `cpio` except `-t`, `rsync` except `--dry-run`/`--list-only`, `patch` except `--dry-run`;
  - `curl -o <file>`, and `wget` except `-O -` and `--spider`;
  - `sort -o`, `shuf -o`, `uniq <in> <out>`, compressors (`gzip`, `xz`, `zstd`, `bzip2`) except `-c`/`-t`/`-l`, `split`, `csplit`, `mktemp`;
  - `chmod`, `chown`, `install`, `rmdir`, `unlink`, `shred`, `mkfifo`, `find -delete`, `strace -o`, `time -o`;
  - formatters and fixers unless they only check: `gofmt -w`, `go fmt`, `prettier --write`, `eslint --fix` (and `eslint -o <file>`), `stylelint --fix`, `black` (except `--check`/`--diff`), `ruff check --fix`, `ruff format` (except `--check`), `rustfmt`, `cargo fmt` (except `--check`), `clang-format -i`, `biome … --write`, `deno fmt` and `bun fmt` (except `--check`);
  - package commands other than reading and running scripts: `npm i`, `npm exec`, `npx`, `pnpm add`, bare `yarn`, `yarn add`/`dedupe`/`pack`/`version`/`link`/`publish`/`npm publish`/`import`/`patch`/`create`/`cache clean`/`global add`/`constraints --fix`/`dlx`/`exec`, `bun add`/`exec`/`publish`/`patch`/`upgrade`/`unlink`/`repl`/`x`/`dedupe`/`prune`, `bun build --outdir`/`--outfile`;
  - toolchain changes: `pip install`, `python -m venv`/`pip`/`ensurepip`/`compileall`, `go get`, `go mod tidy`, `go install`, `cargo add`/`install`/`fix`/`update`, `uv add`/`sync`/`lock`/`pip install`, `uvx`, `poetry add`/`install`/`lock`;
  - a formatter or fixer run through a package manager: `yarn prettier --write .`, `yarn run eslint --fix .`, `bun run prettier --write .`, `npx prettier --write .`;
  - a package command with an option before the subcommand that brandy does not know, because it may take the subcommand as its value (`npm --foo test`); known ones such as `npm -w docs install`, `pnpm --dir d install`, and `go -C d mod tidy` are read normally;
  - the Git commands that write: `init`, `clone`, `config <key> <value>`, `branch <name>`, `worktree add`, `remote add`, `fetch` into a local branch, `bundle create`, `gc`, `hash-object -w`, `write-tree`, `filter-branch`, `fast-import`, `lfs pull`/`install`/`track`/…, `rerere`, and others;
  - `script <file>`;
  - code given to an interpreter on the command line or through stdin: `python3 -c`, `node -e`, `perl -e`, `pwsh -Command`, `cat x.py | python3`.

  Still allowed: `sed -n`, `tar -t`, `unzip -l`, `gzip -c`, `sort` without `-o`, `git config --get`, `git branch`, `git fetch`, `git tag -l`, `git stash list`/`show`, `git apply --check`/`--stat`, `npm ls`/`view`, `yarn prettier --check .`, and script runners as before: `npm test`/`npm run`, `yarn <script>`/`yarn run`, `pnpm <script>`/`pnpm run`, `bun <script or file>`/`bun run`/`bun test`, `go test`/`run`/`vet`/`build`, `cargo build`/`test`/`run`/`check`/`clippy`, `uv run`, `poetry run`, `make`. These can still write; see [Limits of plan mode](#limits-of-plan-mode).
- On Windows, reads command names as Smart does: `git.exe push`, `TOUCH f`, and `sed.exe -i` are blocked.
- In PowerShell, blocks cmdlets that change files or system state: `Set-Content`, `Add-Content`, `Out-File`, `Clear-Content`, `Remove-Item`, `New-Item`, `Copy-Item`, `Move-Item`, `Rename-Item`, `Set-ItemProperty`/`New-ItemProperty` (registry too), `Export-Csv`, `Expand-Archive`, `Invoke-WebRequest -OutFile`, `Start-Process`, and any cmdlet whose verb changes something (`Set-`, `New-`, `Remove-`, `Install-`, `Stop-`, …), with their aliases (`del`, `ri`, `ni`, `md`, `copy`, `move`, `ren`, `sc`, `sp`, `start`, …), also after `$x =`, in `{ … }`, or after `&`. It also blocks `ForEach-Object Delete` (`% Delete`, `MoveTo`, `CopyTo`, …); `[IO.File]::WriteAllText` and other `[IO.File]`/`[IO.Directory]` writes, and `[IO.Compression.ZipFile]::ExtractToDirectory`; and `cmd /c del` and the other `cmd` file commands. A cmdlet with `-WhatIf` runs. `Get-*`, `Select-String`, `Test-Path`, `Measure-Object`, `Format-*`, `Out-String`, `Write-Output`, and `Set-Location` run.
- Blocks Windows programs other than their read forms, from every shell: `reg` (except `reg query`), `icacls` with changes, `cipher` (except no arguments or `/c`), `bcdedit` (except `/enum`, `/v`), `schtasks` (except `/query`; `/run` and `/end` too), `sc.exe` (except `query`, `qc`, `queryex`, …), `fsutil` (except query forms and `fsinfo`), `robocopy` (except `/l` alone), `xcopy` (except `/l`), `attrib +x`/`-x`, `setx`, `takeown`, `mklink`, `format`, `diskpart`, `msiexec`, `winget`/`choco`/`scoop` other than list/search/info, and `certutil -urlcache`/`-decode`/`-encode`.
- A redirection to `/dev/null`, or in PowerShell to `$null` or `NUL`, writes no file and runs (`ls 2>/dev/null`, `Get-Item x 2>$null`). Printed text runs: `echo "rm -rf x"` in bash and `Write-Host "rm x"` in PowerShell.
- Runs a `grep`, `rg`, `echo`, or `printf` command whose match is only in its text as Smart reads it (see [What Smart checks](#what-smart-checks)), such as `grep -rn "rm -rf" src` or `echo "rm -rf x"`, and a search whose quoted term is only the name of a file command, such as `git log -S "rm"` or `find . -name "cp"`. Other quoted arguments are read as commands, so `git log -S "touch f"` is blocked. With a redirection (`grep x src > out`, `echo x >| f`) or in a compound command it is blocked.
- Makes the model write a plan first.

After you turn plan mode off, pi restores the original tool set.

brandy stores plan mode in the session. It restores plan mode when you open the session again.

A [review from the Changes panel](/guide/changes#review) uses the same read-only rules for one run: edits, writes, and the commands listed above are blocked without asking, any tool outside the read-only set is blocked, and read-only commands still follow the session's permission mode. The rules end when that run ends, not when pi reports its verdict, and they are not restored when you reopen the session.

### Approve a plan

When the model has finished a plan, a Plan ready card appears above the composer:

- **Approve and start** turns plan mode off and asks the model to carry out the plan in the same chat. The chat shows "Plan approved. Starting." where the run begins. From then on the session's permission mode (Default, Auto, or Full access) applies as usual.
- **Edit plan…** opens the plan for review before you approve it. See [Review a plan before approving](#review-a-plan-before-approving).
- **Keep planning** moves the cursor to the composer. Type what to change; the model's next reply is the new plan, and the card offers that one.
- **Exit plan mode** turns plan mode off without starting anything. The card does not come back for that plan.

Screen readers announce "Plan ready" when the card appears; the card does not take focus. After Approve and start or Exit plan mode, focus moves to the composer.

The card waits while the model is still working, a request is open, or messages are queued. If the plan changed after the card appeared, brandy says so and keeps plan mode on; look at the latest plan and approve again.

#### Review a plan before approving

**Edit plan…** opens a dialog with the plan's text. Before pi starts you can:

- **Edit the plan.** Change, add, or remove steps. pi's plan reply in the chat stays as pi wrote it; the edited plan goes with your approval as a new message, and pi is told to follow it instead.
- **Add notes for the implementation**, such as "keep the public API" or "add tests first".
- **Choose the model for the implementation.** The list is the one in the model picker. A different model is switched for this chat before the approval, just as choosing it in the model picker does, so it also becomes the default model for new chats. If pi cannot switch to it, brandy shows the error and nothing is approved: plan mode stays on and the card stays.

**Approve and start** in the dialog approves with your changes. If you change nothing, it approves exactly like the card's button. Enter adds a new line; there is no shortcut that approves. Esc or Cancel closes the dialog without approving; your edits are kept while the same plan is offered, so **Edit plan…** opens them again. Each chat keeps its own edits. A new plan starts from its own text.

After a reviewed approval, the chat shows your notes under "Plan approved. Starting.", and an **Edited plan** line that opens to the plan you approved. If the plan stops waiting for approval while the dialog is open (for example, a request comes in), Approve and start is unavailable and says why; your edits are kept.

If the run does not start after you approve (for example, the model cannot be reached), plan mode is already off. Turn plan mode on again, or ask the model to go ahead with the plan.

Approving a plan does not make the run safer. The approved run has the same permissions as any other; plan mode is not a sandbox.

### Limits of plan mode

Plan mode is a workflow guard, not a security boundary.

The command checks use rules, and unknown extension tools can bypass them. Plan mode catches accidental changes, not a command written to get around it. These still run:

- **Encoded or indirect code:** text a shell decodes (`printf '\x74ouch f' | (sh)`); an interpreter reading `/dev/stdin` or a process substitution (`python3 /dev/stdin <<<'…'`, `bash <(echo 'touch f')`); `xargs sh -c '…' {}` fed from a pipe.
- **Programs run through configuration or options:** `git -c core.fsmonitor='touch f' status`, `git fetch --upload-pack='touch f' origin`, `git grep -O'sh -c "touch f"' x`, Git aliases (`git co`); `rsync -e 'sh -c …'`, `--rsh`, `--rsync-path`; `~/.curlrc`, `~/.wgetrc`.
- **Transfers and side files:** `curl -T file u` uploads (`-T`, `file:` URLs); `curl --ssl-sessions f`, `curl -w '%output{f}'`; `wget -b` (writes `wget-log`), `wget --hsts-file f`.
- **Scripts and tools named by path:** `python3 x.py`, `npm test`, `npm run build`, `make`, `go test`, `go build`, `cargo build`, and `uv run`, which syncs the environment first (writes `uv.lock` and `.venv`). `eslint --cache` writes `.eslintcache`. Plan mode blocks only code given on the command line or through stdin.
- **PowerShell code plan mode does not read:** instance methods (`(Get-Item f).Delete()`, `$sw.WriteLine()`), `Add-Type` C# code, COM objects, `Invoke-CimMethod`/`Invoke-WmiMethod`, a command or script block in a variable (`& $cmd`), and strings built at run time for `Invoke-Expression`.
- **Other programs that are not in the table,** for example `git pack-objects`, and output redirected by configuration such as `RIPGREP_CONFIG_PATH`.

Use a read-only file system, a container, or a restricted account when you need strict read-only behavior.

### Other plan commands

If the project already has another plan command, brandy shows that command.

When you click Plan, brandy inserts the command into the composer and does not control built-in plan mode.

## Markdown images

Markdown images in a session load directly, including `http(s)` URLs.

Model output or an imported session can reference a remote image. Loading the image makes a network request. It can reveal your IP address and can reach services on this computer.

Links still open only after a click. The renderer blocks `data:` and `file:` images.

This behavior is intentional. See ADR-019 in the repository. Use a sandbox when you need a strict network boundary.

## Next

- [Models and sign-in](/guide/models): sign in to a provider.
- [Settings](/guide/settings): change the default permission mode and notifications.
- [Troubleshooting](/reference/troubleshooting): solve trust and approval problems.
