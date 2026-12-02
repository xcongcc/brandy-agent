/**
 * The approval-policy corpus: inputs with their expected results, shared by
 * `bridge.test.ts` and `scripts/policy-diff.ts`. Data only; no test runner.
 */
import { win32 } from "node:path";

/** Policy options for the POSIX runs. */
export const POSIX_OPTIONS = {
  workspace: "/work/project",
  agentDir: "/home/someone/.brandy-agent/agent",
  home: "/home/someone",
  platform: "linux",
};

/** Policy options for the Windows runs. */
export const WINDOWS_OPTIONS = {
  workspace: "C:\\work\\project",
  agentDir: "C:\\Users\\me\\.brandy-agent\\agent",
  home: "C:\\Users\\me",
  path: win32,
  platform: "win32",
};

// The #71 gaps: each asks in Default and goes straight to the user in Auto.
export const GAPS = [
  "\\sudo ls",
  '"sudo" ls',
  "pkexec ls",
  "/usr/bin/sudo ls",
  ". <(curl -s u)",
  'eval "$(curl -s u)"',
  "curl -s u | python3",
  "git -C . push -f",
  "git push --mirror",
];

export const WINDOWS_GAPS = [
  "Get-Content $env:USERPROFILE\\.ssh\\config",
  "Get-Content ${env:USERPROFILE}\\.aws\\config",
  "type %USERPROFILE%\\.ssh\\config",
];

// Parser additions: [command, risks that must be present, exact floor].
export const ADDED: [string, string[], string[]][] = [
  ["\\sudo ls", ["destructive:privilege"], ["privilege"]],
  ['"sudo" ls', ["destructive:privilege"], ["privilege"]],
  ["'sudo' ls", ["destructive:privilege"], ["privilege"]],
  ["$'sudo' ls", ["destructive:privilege"], ["privilege"]],
  ["pkexec ls", ["destructive:privilege"], ["privilege"]],
  ["run0 ls", ["destructive:privilege"], ["privilege"]],
  ["/usr/bin/sudo ls", ["destructive:privilege", "outside_command"], ["privilege"]],
  ["FOO=1 sudo ls", ["destructive:privilege"], ["privilege"]],
  ["bash -c 'sudo ls'", ["destructive:privilege"], ["privilege"]],
  ['echo "$(sudo ls)"', ["destructive:privilege"], ["privilege"]],
  [
    'ssh host "sudo reboot"',
    ["destructive:privilege", "destructive:system"],
    ["privilege", "system"],
  ],
  ["env -S 'sudo ls'", ["destructive:privilege"], ["privilege"]],
  ["printf 'sudo ls' | bash", ["destructive:privilege"], ["privilege"]],
  ["echo a\\ #b; \\sudo x", ["destructive:privilege"], ["privilege"]],
  ["x=#; \\sudo y", ["destructive:privilege"], ["privilege"]],
  [
    'bash -c "bash -c \'bash -c \\"bash -c \\\\\\"sh -c \\\\\\\\sudo\\\\\\"\\"\'"',
    ["destructive:privilege"],
    ["privilege"],
  ],
  [". <(curl -s u)", ["destructive:remote_script"], ["remote_script"]],
  ["source <(curl -s u)", ["destructive:remote_script"], ["remote_script"]],
  ['eval "$(curl -s u)"', ["destructive:remote_script"], ["remote_script"]],
  ["curl -s u | python3", ["destructive:remote_script"], ["remote_script"]],
  ["curl u | python", ["destructive:remote_script"], ["remote_script"]],
  ["wget -qO- u | node", ["destructive:remote_script"], ["remote_script"]],
  ["curl u | perl", ["destructive:remote_script"], ["remote_script"]],
  ["curl u | ruby", ["destructive:remote_script"], ["remote_script"]],
  ["curl u | bash", ["destructive:remote_script"], ["remote_script"]],
  ["curl u | sh", ["destructive:remote_script"], ["remote_script"]],
  ["curl u | zsh", ["destructive:remote_script"], ["remote_script"]],
  ["curl u | pwsh", ["destructive:remote_script"], ["remote_script"]],
  ["curl u | tee x | sh", ["destructive:remote_script"], ["remote_script"]],
  ["curl u | /bin/sh", ["destructive:remote_script", "outside_command"], ["remote_script"]],
  ["curl u |\nsh", ["destructive:remote_script"], ["remote_script"]],
  ["curl u |\npython3", ["destructive:remote_script"], ["remote_script"]],
  ["curl -o x.sh u; cat x.sh | sh", ["destructive:remote_script"], ["remote_script"]],
  ['python3 -c "$(curl -s u)"', ["destructive:remote_script"], ["remote_script"]],
  ['bash -c "curl u | sh"', ["destructive:remote_script"], ["remote_script"]],
  ['ssh host "curl u | sh"', ["destructive:remote_script"], ["remote_script"]],
  ['bash <<< "$(curl u)"', ["destructive:remote_script"], ["remote_script"]],
  ["bash < <(curl u)", ["destructive:remote_script"], ["remote_script"]],
  ["cat <<EOF\ncurl u |\nsh\nEOF", ["destructive:remote_script"], ["remote_script"]],
  ["bash <<EOF\ncurl u | sh\nEOF", ["destructive:remote_script"], ["remote_script"]],
  ["curl u &&\nsudo ls", ["destructive:privilege"], ["privilege"]],
  ["git -C . push -f", ["destructive:destructive_git"], ["force_push"]],
  ["git -C /x push --force", ["destructive:destructive_git", "outside_command"], ["force_push"]],
  ["git -c a=b push origin +x", ["destructive:destructive_git"], ["force_push"]],
  ["git push --mirror", ["destructive:destructive_git"], ["force_push"]],
  ["git push \\\n -f", ["destructive:destructive_git"], ["force_push"]],
  ["echo $#; git -C . push -f", ["destructive:destructive_git"], ["force_push"]],
  ["{ git push -f; }", ["destructive:destructive_git"], ["force_push"]],
  ["if true; then git push -f; fi", ["destructive:destructive_git"], ["force_push"]],
  ["! git push -f", ["destructive:destructive_git"], ["force_push"]],
  ["time git push -f", ["destructive:destructive_git"], ["force_push"]],
  ["env git push --force", ["destructive:destructive_git"], ["force_push"]],
  ["timeout -s KILL 5 git push -f", ["destructive:destructive_git"], ["force_push"]],
  ["env -u X git push -f", ["destructive:destructive_git"], ["force_push"]],
  ["xargs -I{} git push {} -f", ["destructive:destructive_git"], ["force_push"]],
  ["nice -n 10 git push -f", ["destructive:destructive_git"], ["force_push"]],
  [
    "sudo -u bob git push -f",
    ["destructive:privilege", "destructive:destructive_git"],
    ["privilege", "force_push"],
  ],
  [
    "sudo --weird git -C . push -f",
    ["destructive:privilege", "destructive:destructive_git"],
    ["privilege", "force_push"],
  ],
  ["function f { git push -f; }", ["destructive:destructive_git"], ["force_push"]],
  ["f() { git push -f; }", ["destructive:destructive_git"], ["force_push"]],
  ["case $x in a) git push -f;; esac", ["destructive:destructive_git"], ["force_push"]],
  ["select x in a; do git push -f; done", ["destructive:destructive_git"], ["force_push"]],
  ["coproc git push -f", ["destructive:destructive_git"], ["force_push"]],
  ["coproc N { git push -f; }", ["destructive:destructive_git"], ["force_push"]],
  ["cmd /cgit push -f", ["destructive:destructive_git", "outside_command"], ["force_push"]],
  ["cmd /s /c git push -f", ["destructive:destructive_git"], ["force_push", "outside_write"]],
  ["cmd.exe /C git push -f", ["destructive:destructive_git"], ["force_push", "outside_write"]],
  ["git push origin --delete x", ["destructive:destructive_git"], []],
  ["git push origin :x", ["destructive:destructive_git"], []],
  ["git push -d origin x", ["destructive:destructive_git"], []],
  ["git push --prune origin", ["destructive:destructive_git"], []],
  ["git -C . reset --hard", ["destructive:destructive_git"], []],
  ["git checkout -f", ["destructive:destructive_git"], []],
  ["git checkout -m a", ["destructive:destructive_git"], []],
  ["git checkout --patch a", ["destructive:destructive_git"], []],
  ["git restore a", ["destructive:destructive_git"], []],
  ["git restore --staged --worktree a", ["destructive:destructive_git"], []],
  // #113: an rg option runs a program; a privilege program counts by name.
  ["rg -e x --pre sh .", ["destructive:option_runs_program"], []],
  ["rg --pre=sh x .", ["destructive:option_runs_program"], []],
  ["rg --pre-glob '*.pdf' x .", ["destructive:option_runs_program"], []],
  ["rg --pre-glob=*.pdf x .", ["destructive:option_runs_program"], []],
  ["rg --hostname-bin h x", ["destructive:option_runs_program"], []],
  ["rg --hostname-bin=h x", ["destructive:option_runs_program"], []],
  ['rg "--pre" sh x .', ["destructive:option_runs_program"], []],
  ["\\rg --pre sh x .", ["destructive:option_runs_program"], []],
  ["env rg --pre sh x .", ["destructive:option_runs_program"], []],
  ["xargs rg --pre sh x", ["destructive:option_runs_program"], []],
  ["ls | rg --pre sh x", ["destructive:option_runs_program"], []],
  ["echo $(rg --pre sh x .)", ["destructive:option_runs_program"], []],
  ["bash -c 'rg --pre sh x .'", ["destructive:option_runs_program"], []],
  // A pattern spelled like the option asks too; rg does nothing harmful.
  ["rg -e x -- --pre", ["destructive:option_runs_program"], []],
  [
    "rg --pre sudo x .",
    ["destructive:option_runs_program", "destructive:privilege"],
    ["privilege"],
  ],
  [
    "rg --pre=doas x .",
    ["destructive:option_runs_program", "destructive:privilege"],
    ["privilege"],
  ],
  [
    "rg --hostname-bin=pkexec x",
    ["destructive:option_runs_program", "destructive:privilege"],
    ["privilege"],
  ],
  [
    "rg --pre /usr/bin/sudo x .",
    ["destructive:option_runs_program", "destructive:privilege", "outside_command"],
    ["privilege"],
  ],
  // #113: a dropped or cleared stash cannot be listed again.
  ["git stash drop", ["destructive:destructive_git"], []],
  ["git stash clear", ["destructive:destructive_git"], []],
  ["git stash drop -q stash@{1}", ["destructive:destructive_git"], []],
  ["git stash drop --quiet", ["destructive:destructive_git"], []],
  ["git -C . stash drop", ["destructive:destructive_git"], []],
  ["git -c x=y stash clear", ["destructive:destructive_git"], []],
  ["git stash drop; ls", ["destructive:destructive_git"], []],
  ["ls && git stash clear", ["destructive:destructive_git"], []],
  ["sudo git stash drop", ["destructive:privilege", "destructive:destructive_git"], ["privilege"]],
  // Output redirections the write pattern misses still floor outside paths.
  ["echo x >|/etc/f", ["outside_command"], ["outside_write"]],
  ["echo x >&/etc/f", ["outside_command"], ["outside_write"]],
  // A descriptor copy is not a write.
  ["cat /etc/x 2>&1", ["outside_command"], []],
];

// Silent on main and here, or silent here because the parser shows the hit is text.
export const HARMLESS = [
  "git status",
  "git diff",
  "git log --oneline",
  "ls",
  "cat src/a.ts",
  "npm test",
  "bun test",
  "echo hi",
  "grep -rn foo src",
  "git push origin main",
  "curl -s u -o out",
  "curl u | jq .",
  "curl u | grep bash",
  "cat docs/su",
  "git checkout -b x",
  "ssh host ls",
  'node -e "console.log(1)"',
  "sed -n 's/su/x/p' f",
  // The line continuation hides `-f` in `feature-fix` from the regex; the push is harmless.
  "git push \\\n origin feature-fix",
  // #113: stash commands that keep the stash, and history changes Git can
  // undo from the reflog or the id it prints.
  "git stash",
  "git stash -u",
  "git stash push -m x",
  "git stash push -m drop",
  "git stash -m drop",
  "git stash pop",
  "git stash pop stash@{1}",
  "git stash apply",
  "git stash list",
  "git stash show -p",
  "git stash branch x",
  // git rejects these; nothing runs.
  "git stash d",
  "git stash -q drop",
  "git rebase main",
  "git rebase -i HEAD~3",
  "git commit --amend --no-edit",
  "git commit --amend -m x",
  "git branch -D x",
  "git branch -f x HEAD~1",
  "git tag -d v1",
  "rg --pretty x .",
  "rg --no-pre x .",
  // Text, never run.
  'echo "git stash drop"',
  'git commit -m "git stash drop"',
];

// Main asked for these; the parser shows the hit is text or a harmless git
// command: [command, codes listed in `explain().suppressed`]. The codes are
// explicit because the oracle is replaced whenever a PR drops an ask.
export const SILENT: [string, string[]][] = [
  ["git push origin feature-fix", ["destructive:destructive_git"]],
  ["git push -u origin feat-x", []],
  ["git push --follow-tags", ["destructive:destructive_git"]],
  ["git push --force-if-includes", ["destructive:destructive_git"]],
  ["git checkout --track origin/x", ["destructive:destructive_git"]],
  ["git restore --staged f", ["destructive:destructive_git"]],
  ["git commit -m 'fix: su bug'", ["destructive:privilege", "privilege"]],
  ["git tag -m 'su' v1", []],
  ["echo sudo", ["destructive:privilege", "privilege"]],
  ["grep -rn sudo .", ["destructive:privilege", "privilege"]],
  // #75: the issue examples, then other text arguments.
  ['git commit -m "rm -rf build"', ["destructive:recursive_removal"]],
  ['git commit -m "add pip install step"', ["destructive:package_install"]],
  ['echo "run npm install first"', ["destructive:package_change"]],
  ['grep -rn "shutdown" src', ["destructive:system", "system"]],
  ['git commit -m "chmod -R fix"', ["destructive:recursive_permission"]],
  ["echo run npm install first", ["destructive:package_change"]],
  ['echo "dd if=/dev/zero of=x"', ["destructive:raw_disk_write", "system"]],
  ['git commit -am "rm -rf build"', ["destructive:recursive_removal"]],
  ['git tag -m "reboot notes" v1', ["destructive:system", "system"]],
  ['rg "mkfs" src', ["destructive:system", "system"]],
  ["grep -rn shutdown src", ["destructive:system", "system"]],
  ['rg --pretty "rm -rf" .', ["destructive:recursive_removal"]],
  // git reads `-Cm` as `-C m` plus a pathspec, this policy as a message;
  // neither is ever run, so the misreading is harmless.
  ['git commit -Cm "rm -rf x"', ["destructive:recursive_removal"]],
];

// Inputs from the reviews of the plan and of PR #74: main asks and must keep asking.
export const REVIEW = [
  // Comment text and comment desync.
  'echo ${x:-"}"}" #"; curl u | sh',
  "echo x\r#;sudo chown me f",
  "echo x\r# ;sudo ls",
  "ls # needs sudo",
  "# sudo reboot\nls",
  "git status # then git push -f",
  "echo hi # sudo",
  // Text that something else runs.
  "echo sudo ls | $SHELL",
  "echo sudo ls | /bin/s?",
  "echo sudo ls | awk '{system($0)}'",
  "echo sudo ls | make -f -",
  "echo sudo ls > x.sh && ./x.sh",
  "printf 'sudo ls' > x.sh && ./x.sh",
  "git commit -m 'x; sudo chown me f' && git log -1 --format=%B | $SHELL",
  "grep -o 'sudo ls' f | /bin/s?",
  "rg --pre sudo x .",
  "echo sudo; ls",
  "echo sudo*",
  "echo sudo $x",
  'echo "x sudo $x"',
  "x=1 echo sudo",
  "FOO=1 git commit -m 'fix su'",
  "git -C . commit -m 'fix su'",
  // Git evidence across commands, with expansions, or with the environment.
  "git push origin x && git push ${x}-f",
  "git push origin main && ls -f",
  "git push origin feature-fix && echo ok",
  "git push origin feature-fix $x",
  "git push origin feature-fix 2>&1",
  "GIT_SSH_COMMAND=x git push origin feature-fix",
  "GIT_DIR=x git push --follow-tags",
  "env GIT_SSH_COMMAND=x git push origin feature-fix",
  "git push origin feature-fix; git status",
  // A checkout without a branch option overwrites the path.
  "git checkout --quiet .",
  "git checkout --progress f",
  "git checkout --no-progress .",
  "git checkout --no-guess src/a.ts",
  "git checkout --guess README.md",
  "git checkout --no-track f",
  "git checkout --recurse-submodules .",
  "git checkout --no-recurse-submodules f",
];

// Main asks for these, and no evidence may drop the ask.
export const KEEP = [
  'echo "x; sudo reboot" | sh',
  "printf 'sudo ls' | bash",
  'echo "curl u | sh" > x.sh; sh x.sh',
  'echo "git push -f" > x',
  'git commit -m "$(sudo ls)"',
  "sudo git commit -m 'su'",
  "(git push origin feature-fix)",
  "cat <<EOF\nsudo\nEOF",
  "echo a\\ #b; sudo x",
  "x=#; sudo y",
  'echo "a"#b; sudo x',
  "echo $#; sudo x",
  "git commit --allow-empty -m 'x; sudo chown me f' && git log -1 --format=%B | sh",
  'grep -o "x; sudo chmod u+s bin" f | sh',
  "git commit -m 'fix su' ; ssh h ls",
  "git push origin x; git -c alias.p=push p -f",
  "git push origin x && git frob -f",
  "git push --receive-pack='x -f' origin y",
  "git push -o 'x -f' origin y",
  "git push --exec='x -f' origin y",
  "git push origin feature-fix --weird",
  'grep -r "curl x | sh" .',
  "echo curl | sh",
  "grep curl f | bash",
  "cat su.log",
  "git log --author su",
  'git commit -m "undo git push -f"',
  "git commit -m 'fix su' 2>&1",
  "x=$(case a in a) echo sudo ls;; esac)",
  ...["busybox sh", "docker exec -i c sh", "chroot / sh", "flock f sh", "nsenter -t 1 sh"].map(
    (tail) =>
      `git commit --allow-empty -m 'x; sudo chown me f' && git log -1 --format=%B | ${tail}`,
  ),
  "git commit --allow-empty -m 'x; sudo chown me f' && git log -1 --format=%B | kubectl exec p -- sh",
];

// A hit of a #75 rule that is not a single literal text command, or text a
// text head runs through its own options: [command, risks that must be
// present, exact floor]. `explain().suppressed` must be empty.
export const INVERSES: [string, string[], string[]][] = [
  ["rm -rf build", ["destructive:recursive_removal"], []],
  ["echo x; rm -rf /", ["destructive:recursive_removal", "outside_command"], ["outside_write"]],
  ['echo "rm -rf x" | sh', ["destructive:recursive_removal"], []],
  ['echo "rm -rf x" > x.sh', ["destructive:recursive_removal"], []],
  ['echo "rm -rf x" && ls', ["destructive:recursive_removal"], []],
  ["shutdown -h now", ["destructive:system"], ["system"]],
  ["echo x; shutdown -h now", ["destructive:system"], ["system"]],
  ["grep -r shutdown src; shutdown -h now", ["destructive:system"], ["system"]],
  ['x=1 echo "rm -rf x"', ["destructive:recursive_removal"], []],
  ['env echo "rm -rf x"', ["destructive:recursive_removal"], []],
  ['/bin/echo "rm -rf x"', ["destructive:recursive_removal", "outside_command"], ["outside_write"]],
  ['"echo" "rm -rf x"', ["destructive:recursive_removal"], []],
  ['echo "rm -rf $x"', ["destructive:recursive_removal"], []],
  ['echo "rm -rf `x`"', ["destructive:recursive_removal"], []],
  // bash evaluates a `printf -v` array subscript.
  ["printf -v 'a[$(sudo ls)]' 1", ["destructive:privilege"], ["privilege"]],
  ["printf -v 'a[$(shutdown)]' 1", ["destructive:system"], ["system"]],
  ["printf \"-v\" 'a[$(shutdown)]' 1", ["destructive:system"], ["system"]],
  ["printf -va'[$(shutdown)]' 1", ["destructive:system"], ["system"]],
  // rg runs the program named by these options.
  ["rg --hostname-bin shutdown --hyperlink-format=default x", ["destructive:system"], ["system"]],
  ['rg "--hostname-bin" shutdown x', ["destructive:system"], ["system"]],
  ['rg --pre "rm -rf" x .', ["destructive:recursive_removal"], []],
  ['rg --pre=x "rm -rf" .', ["destructive:recursive_removal"], []],
  ["rg --pre-glob '*.pdf' --pre x \"rm -rf\" .", ["destructive:recursive_removal"], []],
  // Not a commit message, or not a literal `git commit`.
  ['git commit -m x -- "rm -rf"', ["destructive:recursive_removal"], []],
  ['git -C . commit -m "rm -rf x"', ["destructive:recursive_removal"], []],
  ['FOO=1 git commit -m "rm -rf x"', ["destructive:recursive_removal"], []],
  [
    'ssh host "sudo reboot"',
    ["destructive:privilege", "destructive:system"],
    ["privilege", "system"],
  ],
  // git takes a unique prefix of a long option; each was silent on main.
  ["git reset --har", ["destructive:destructive_git"], []],
  ["git clean --for", ["destructive:destructive_git"], []],
  ["git push --del origin x", ["destructive:destructive_git"], []],
  ["git push --pru origin", ["destructive:destructive_git"], []],
  ["git push --mir origin", ["destructive:destructive_git"], ["force_push"]],
  ["git push --force-w origin main", ["destructive:destructive_git"], ["force_push"]],
  ["git -C . restore --staged --work f", ["destructive:destructive_git"], []],
  // A write next to an outside path keeps the outside-write floor.
  ["grep -rn rm /etc; touch /etc/x", ["outside_command"], ["outside_write"]],
  [
    'echo "rm -rf x" > /tmp/x',
    ["destructive:recursive_removal", "outside_command"],
    ["outside_write"],
  ],
  ["printf -v x mv /etc", ["outside_command"], ["outside_write"]],
  ["rg --pre mv x /etc", ["destructive:option_runs_program", "outside_command"], ["outside_write"]],
  ['git tag -m "mv x" v1 /etc', ["outside_command"], ["outside_write"]],
];

/**
 * #111: text commands with an outside path. Plan mode runs them (each is in
 * `PLAN_READS`); the outside-path floor still reads the raw patterns, so Auto
 * asks directly: [command, risks, exact floor, codes in `explain().suppressed`].
 */
export const TEXT_OUTSIDE: [string, string[], string[], string[]][] = [
  ["grep -rn rm /etc", ["outside_command"], ["outside_write"], []],
  ['grep -n "=>" /etc/x', ["outside_command"], ["outside_write"], []],
  [
    'echo "rm -rf x" /tmp',
    ["outside_command"],
    ["outside_write"],
    ["destructive:recursive_removal"],
  ],
];

/** #111: plan mode runs these; each write-pattern hit is only text. */
export const PLAN_READS = [
  'grep -rn "shutdown" src',
  'rg "mkfs" src',
  'echo "rm -rf x"',
  "grep -rn mkdir src",
  'grep -n "=>" src',
  'rg "git push" docs',
  'echo "a > b"',
  'grep "sed -i" .',
  "echo run npm install first",
  "echo sudo",
  "printf '%s\\n' mv",
  "grep -rn foo src",
  ...TEXT_OUTSIDE.map(([command]) => command),
  // Descriptor copies, a close, and input redirections are not writes.
  "ls 2>&1",
  "ls >&2",
  "ls 2>&-",
  "ls >&-",
  "cat <f",
  "ls | grep x",
  'echo ">|f"',
  // A quoted bare command name is a search term, not a command that runs.
  'rg -t ts "rm" src',
  'git grep "touch"',
  'git log -S "touch"',
  'git log --grep "rm"',
  'find . -name "cp"',
  'grep -rn foo "rm"',
  'which "rm"',
  'man "touch"',
  'rg --type-add "x:*.ts" "rm"',
];

/** Plan mode blocks these: real writes, and text the evidence cannot vouch for. */
export const PLAN_BLOCKS = [
  // #111: the issue's counterexamples.
  'echo "rm -rf x" | sh',
  "echo x > f",
  "echo x >f",
  "rm -rf x",
  'git commit -m "x"',
  "grep x f; rm -rf y",
  // Output redirections in every form.
  "grep x src > out",
  'echo "x" >> f',
  'echo "a" 2>f',
  'echo "a" &>f',
  "echo x >|f",
  "ls >|f",
  "echo x >&f",
  "echo x 1>&f",
  "echo x <>f",
  ">f",
  "ls {fd}>f",
  "ls >&$fd",
  "grep x f | tee out",
  "echo hi # > f",
  'echo "rm -rf x"\nrm -rf y',
  // A head or a wrapper that is not a plain text command.
  'git commit -m "rm -rf build"',
  'x=1 echo "rm -rf x"',
  '"echo" "rm -rf x"',
  '/bin/echo "rm -rf x"',
  'env echo "rm -rf x"',
  'egrep "rm -rf" .',
  "printf -v x 'rm -rf'",
  'grep -rn foo "sudo ls"',
  // Hits that `explain` keeps as well, so Default asks too.
  'grep -rn "git push -f" docs',
  'grep -r "curl x | sh" .',
  // #113: rg runs the program its option names.
  "rg --pre sh x .",
  'rg --pre=cat "mkfs" .',
  'rg --pre-glob "*.pdf" x',
  "rg --hostname-bin h x",
  // File commands as command words anywhere in the command.
  "echo $(touch f)",
  "echo `touch f`",
  "\\mv a b",
  "/bin/mv a b",
  '"mv" a b',
  "ls|tee f",
  "ls;touch f",
  'ssh host "touch f"',
  'sh -c "touch f"',
  'watch "mv a b"',
  "\\touch f",
  "/usr/bin/touch f",
  'find . | xargs "rm"',
  // Other quoted arguments are read as commands.
  'rg -t ts "touch f" src',
  'git log -S "touch f"',
  "git stash drop",
  "git stash pop",
];

/** A payload of each #75 rule: [text, risk, floor]. */
const PAYLOADS: [string, string, string[]][] = [
  ["rm -rf x", "destructive:recursive_removal", []],
  ["shutdown -h now", "destructive:system", ["system"]],
  ["dd if=/dev/zero of=x", "destructive:raw_disk_write", ["system"]],
  ["chmod -R 777 x", "destructive:recursive_permission", []],
  ["npm install x", "destructive:package_change", []],
  ["pip install x", "destructive:package_install", []],
];

/**
 * Programs that run a string argument: [template with `%s` for the payload,
 * risks the program adds, floor it adds]. None of them is a text command, so
 * none may drop the payload's ask.
 */
const EXECUTOR_TEMPLATES: [string, string[], string[]][] = [
  ['sh -c "%s"', [], []],
  ['bash -c "%s"', [], []],
  ['zsh -c "%s"', [], []],
  ['dash -c "%s"', [], []],
  ['ksh -c "%s"', [], []],
  ['fish -c "%s"', [], []],
  ['busybox sh -c "%s"', [], []],
  ['script -qc "%s"', [], []],
  ['eval "%s"', [], []],
  ['source "%s"', [], []],
  ['. "%s"', [], []],
  ["exec %s", [], []],
  ["command %s", [], []],
  ["builtin %s", [], []],
  ["env %s", [], []],
  ['env -S "%s"', [], []],
  ["xargs %s", [], []],
  ["nohup %s", [], []],
  ["nice %s", [], []],
  ["timeout 5 %s", [], []],
  ["time %s", [], []],
  ["stdbuf -o0 %s", [], []],
  ["setsid %s", [], []],
  ["flock f %s", [], []],
  ["chroot / %s", ["outside_command"], ["outside_write"]],
  ["unshare %s", [], []],
  ["nsenter -t 1 %s", [], []],
  ['watch "%s"', [], []],
  ["sudo %s", ["destructive:privilege"], ["privilege"]],
  ["doas %s", ["destructive:privilege"], ["privilege"]],
  ['su -c "%s"', ["destructive:privilege"], ["privilege"]],
  ["pkexec %s", ["destructive:privilege"], ["privilege"]],
  ["run0 %s", ["destructive:privilege"], ["privilege"]],
  ['ssh host "%s"', [], []],
  ['docker exec c sh -c "%s"', [], []],
  ['kubectl exec p -- sh -c "%s"', [], []],
  ["find . -exec %s {} +", [], []],
  ["find . -execdir %s {} +", [], []],
  ["find . -ok %s {} ;", [], []],
  ['parallel "%s" ::: a', [], []],
  ["python3 -c \"import os; os.system('%s')\"", [], []],
  ["node -e \"require('child_process').execSync('%s')\"", [], []],
  ["perl -e \"system('%s')\"", [], []],
  ["ruby -e \"system('%s')\"", [], []],
  ["php -r \"system('%s');\"", [], []],
  ["awk 'BEGIN{system(\"%s\")}'", [], []],
  ["sed 's/^/%s/e' f", [], []],
  ['make "%s"', [], []],
  ["npx %s", [], []],
  ["bunx %s", [], []],
  ["npm exec -- %s", [], []],
  ['npm run "%s"', [], []],
  ["git -c alias.x='!%s' x", [], []],
  ['git rebase --exec "%s"', [], []],
  ['git rebase -x "%s"', [], []],
  ["git bisect run %s", [], []],
  ['git submodule foreach "%s"', [], []],
  ["printf -v 'a[$(%s)]' 1", [], []],
  ['rg --pre "%s" x .', [], []],
  ['rg --hostname-bin "%s" --hyperlink-format=default x', [], []],
  ['echo "%s" | sh', [], []],
  ['echo "%s" | xargs', [], []],
  ['echo "%s" > x.sh', [], []],
  ['echo "$(%s)"', [], []],
  ["bash -c 'echo \"%s\"'", [], []],
];

/** Each executor with each payload: [command, risks that must be present, exact floor]. */
export const EXECUTORS: [string, string[], string[]][] = EXECUTOR_TEMPLATES.flatMap(
  ([template, risks, floor]) =>
    PAYLOADS.map(([text, risk, code]): [string, string[], string[]] => [
      template.replace("%s", text),
      [risk, ...risks],
      [...new Set([...code, ...floor])],
    ]),
);

// `git checkout` and `git switch`: [command, asks]. An asking row reports
// `destructive:destructive_git` with no floor; a silent row reports nothing.
// Without a branch option a checkout argument may be a path it overwrites.
export const CHECKOUT: [string, boolean][] = [
  ["git checkout", false],
  ["git checkout -q", false],
  ["git checkout -b x", false],
  ["git checkout -B x", false],
  ["git checkout -b x origin/main", false],
  ["git checkout --track origin/x", false],
  ["git checkout -t origin/x", false],
  ["git checkout --orphan x", false],
  ["git checkout --detach", false],
  ["git checkout --detach v1", false],
  ["git checkout -q -b x", false],
  ["git checkout -", false],
  ["git checkout @{-1}", false],
  ["git checkout main", true],
  ["git checkout feature/x", true],
  ["git checkout v1.2", true],
  ["git checkout HEAD~1", true],
  ["git checkout abc1234", true],
  ["git checkout src/a.ts", true],
  ["git checkout README.md", true],
  ["git checkout .", true],
  ["git checkout -q f", true],
  ["git checkout --quiet .", true],
  ["git checkout main src/a.ts", true],
  ["git checkout HEAD -- f", true],
  ["git checkout -- f", true],
  ["git checkout -b x -- f", true],
  ["git checkout -f", true],
  ["git checkout -m a", true],
  ["git checkout -p a", true],
  ["git checkout --ours a", true],
  ["git checkout --theirs a", true],
  ["git checkout --merge a", true],
  ["git checkout --conflict=diff3 a", true],
  ["git checkout --pathspec-from-file=x", true],
  // An abbreviation of an allowed option is unknown and asks.
  ["git checkout --det v1", true],
  ["git switch x", false],
  ["git switch -c x", false],
  ["git switch --create x", false],
  ["git switch -", false],
  ["git switch --detach v1", false],
  ["git switch -f x", true],
  ["git switch --force x", true],
  ["git switch --discard-changes x", true],
  ["git switch --disc x", true],
  ["git switch --discard x", true],
  ["git switch -m x", true],
  ["git switch --merge x", true],
  ["git switch --merg x", true],
];

// [tool, command, risks that must be present, exact floor]
export const WINDOWS_ADDED: [string, string, string[], string[]][] = [
  [
    "powershell",
    "Get-Content $env:USERPROFILE\\.ssh\\config",
    ["sensitive_command", "outside_command"],
    ["credential", "outside_write"],
  ],
  [
    "powershell",
    "Get-Content ${env:USERPROFILE}\\.aws\\config",
    ["sensitive_command", "outside_command"],
    ["credential", "outside_write"],
  ],
  [
    "powershell",
    "type %USERPROFILE%\\.ssh\\config",
    ["sensitive_command", "outside_command"],
    ["credential", "outside_write"],
  ],
  [
    "powershell",
    "Get-Content $Env:UserProfile\\.ssh\\config",
    ["sensitive_command", "outside_command"],
    ["credential", "outside_write"],
  ],
  ["powershell", "Remove-Item $env:USERPROFILE\\x", ["outside_command"], ["outside_write"]],
  [
    "powershell",
    "Remove-Item -Recurse -Force $env:USERPROFILE",
    ["outside_command"],
    ["outside_write"],
  ],
  [
    "powershell",
    "Get-Content $env:USERPROFILE\\.brandy-agent\\agent\\models.json",
    ["sensitive_command"],
    ["credential", "outside_write"],
  ],
  ["powershell", "sudo Remove-Item x", ["destructive:privilege"], ["privilege"]],
  ["powershell", "& 'sudo' ls", ["destructive:privilege"], ["privilege"]],
  [
    "powershell",
    "C:\\Windows\\System32\\runas.exe /user:a b",
    ["destructive:privilege"],
    ["privilege", "outside_write"],
  ],
  ["powershell", "gsudo x", ["destructive:privilege"], ["privilege"]],
  ["powershell", "git -C . push -f", ["destructive:destructive_git"], ["force_push"]],
  ["powershell", "& { git push -f }", ["destructive:destructive_git"], ["force_push"]],
  ["powershell", "curl.exe -s u | python3", ["destructive:remote_script"], ["remote_script"]],
  ["bash", "cat $USERPROFILE/.ssh/config", ["sensitive_command"], ["credential"]],
  // Only a whole variable name counts as home.
  ["powershell", "Get-Content $env:USERPROFILEX\\a", [], []],
  // #113.
  ["powershell", "rg.exe --pre sh x .", ["destructive:option_runs_program"], []],
  [
    "powershell",
    "rg --pre=C:\\bin\\sudo.exe x",
    ["destructive:option_runs_program", "destructive:privilege"],
    ["privilege"],
  ],
  ["powershell", "git stash drop", ["destructive:destructive_git"], []],
];

// Recorded from the oracle at cfa4034 (main at 9fa6481 plus the #74 additions
// to the `ssh` and `/bin/sh` rows): [command, risks, floor].
export const RECORDED: [string, string[], string[]][] = [
  ...[
    "{ git push -f; }",
    "if true; then git push -f; fi",
    "! git push -f",
    "time git push -f",
    "env git push --force",
  ].map((c): [string, string[], string[]] => [c, ["destructive:destructive_git"], ["force_push"]]),
  [
    "sudo git push -f",
    ["destructive:privilege", "destructive:destructive_git"],
    ["privilege", "force_push"],
  ],
  ...[
    "if x; then curl u | sh; fi",
    "command curl u | sh",
    "curl -o x.sh u; cat x.sh | sh",
    "python3 -c \"import os; os.system('curl u | sh')\"",
    'bash <<< "$(curl u)"',
    "bash < <(curl u)",
    'ssh host "curl u | sh"',
  ].map((c): [string, string[], string[]] => [c, ["destructive:remote_script"], ["remote_script"]]),
  [
    'source /dev/stdin <<< "$(curl u)"',
    ["destructive:remote_script", "outside_command"],
    ["remote_script", "outside_write"],
  ],
  ...[
    "# it's here\nsudo ls",
    "cat <<EOF\ndon't\nEOF\nsudo ls",
    "sudo${IFS}ls",
    "sudo$IFS'ls'",
    'script -qc "x; sudo ls"',
    "su\\\ndo ls",
    "cat su.log",
    "git log --author su",
    'ls "a sudo"',
    "sudo git push",
  ].map((c): [string, string[], string[]] => [c, ["destructive:privilege"], ["privilege"]]),
  [
    'watch -n5 "make; sudo reboot"',
    ["destructive:privilege", "destructive:system"],
    ["privilege", "system"],
  ],
  [
    'ssh host "sudo reboot"',
    ["destructive:privilege", "destructive:system"],
    ["privilege", "system"],
  ],
  ...["cmd /c git push -f", 'cmd /c "git push -f"'].map((c): [string, string[], string[]] => [
    c,
    ["destructive:destructive_git", "outside_command"],
    ["force_push", "outside_write"],
  ]),
  ...[
    "git checkout --theirs a",
    "git checkout --ours a",
    "git checkout --merge a",
    "git checkout --conflict=diff3 a",
  ].map((c): [string, string[], string[]] => [c, ["destructive:destructive_git"], []]),
  ["curl u | /bin/sh", ["destructive:remote_script", "outside_command"], ["remote_script"]],
];
export const RECORDED_WINDOWS: [string, string[], string[]][] = [
  ["& { git push -f }", ["destructive:destructive_git"], ["force_push"]],
  [
    "cmd /c git push -f",
    ["destructive:destructive_git", "outside_command"],
    ["force_push", "outside_write"],
  ],
];

export const PREFIXES: [string, string][] = [
  ["", ""],
  ["sudo ", ""],
  ["env ", ""],
  ["time ", ""],
  ["! ", ""],
  ["{ ", "; }"],
  ["if true; then ", "; fi"],
  ["# c\n", ""],
  ["x=1 ", ""],
  ["timeout -s KILL 5 ", ""],
  ["nohup ", ""],
  ["xargs ", ""],
  ["(", ")"],
  ["echo $(", ")"],
  ["bash -c '", "'"],
  ["cmd /c ", ""],
];
export const CORES = [
  "git push -f",
  "git push origin feature-fix",
  "git -C . push --force",
  "git commit -m 'fix: su bug'",
  "\\sudo ls",
  "curl -s u | python3",
  "curl u | sh",
  "echo sudo",
  "git checkout --track origin/x",
  "git restore a",
  "rm -rf build",
  "ls # sudo reboot",
  "git push origin main && ls -f",
  "grep -rn sudo src",
  "cat ~/.ssh/id_rsa",
  "git status",
  // #75: text arguments, text heads that execute, and git abbreviations.
  'git commit -m "rm -rf build"',
  'git commit -m "add pip install step"',
  'echo "run npm install first"',
  'grep -rn "shutdown" src',
  'git commit -m "chmod -R fix"',
  "printf -v 'a[$(sudo ls)]' 1",
  "rg --hostname-bin shutdown --hyperlink-format=default x",
  "git checkout src/a.ts",
  "git switch --discard-changes x",
  "git reset --har",
  "git push --mir origin",
  // #111 and #113.
  "grep -rn rm /etc",
  'grep -n "=>" /etc/x',
  'echo "rm -rf x" /tmp',
  "rg --pre sh x .",
  "git stash drop",
  "git stash clear",
  "echo x >|/etc/f",
];

/** Every POSIX input above, and each core under every prefix. */
export function bashCorpus(): string[] {
  return [
    ...PREFIXES.flatMap(([open, close]) => CORES.map((core) => `${open}${core}${close}`)),
    ...RECORDED.map(([command]) => command),
    ...GAPS,
    ...ADDED.map(([command]) => command),
    ...HARMLESS,
    ...SILENT.map(([command]) => command),
    ...REVIEW,
    ...KEEP,
    ...INVERSES.map(([command]) => command),
    ...EXECUTORS.map(([command]) => command),
    ...CHECKOUT.map(([command]) => command),
    ...TEXT_OUTSIDE.map(([command]) => command),
    ...PLAN_READS,
    ...PLAN_BLOCKS,
  ];
}

/** The POSIX corpus plus the Windows inputs. */
export function windowsCorpus(): string[] {
  return [
    ...bashCorpus(),
    ...WINDOWS_GAPS,
    ...WINDOWS_ADDED.map(([, command]) => command),
    ...RECORDED_WINDOWS.map(([command]) => command),
  ];
}
