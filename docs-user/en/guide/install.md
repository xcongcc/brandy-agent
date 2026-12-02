# Install and first run

## Install a release

Download the file for your system from the project's [GitHub Releases](https://github.com/xcongcc/brandy-agent/releases). The release notes list the file for each system and a one-line install command for a terminal. brandy does not bundle pi: install [pi](https://pi.dev) `>= 1.6 < 2` separately. brandy uses your installed copy without reusing terminal pi's sign-in. Linux needs WebKitGTK at runtime. Windows uses WebView2.

### Open an unsigned installer {#open-an-unsigned-installer}

This release is not code-signed: it has no Apple Developer ID signature or Windows code-signing certificate, and Apple has not notarized it. The macOS app has only an ad-hoc signature. macOS and Windows therefore cannot confirm who published the download and warn you the first time you open it. The warning is about the missing signature, not a problem found in the file. [Check the download](#check-a-download) before you allow it.

On macOS 15 Sequoia and later:

1. Open the disk image, drag `brandy-agent` to Applications, and open it from there. macOS blocks the first launch because it cannot verify the app. Close the message; do not move the app to the Trash.
2. Open **System Settings → Privacy & Security**.
3. Under **Security**, find the message that the app was blocked and click **Open Anyway**.
4. Confirm **Open Anyway** in the dialog that follows, and enter your password if asked.

You only need to do this once for each installed copy. Repeat it if you install a newly downloaded disk image.

If you prefer a terminal, removing the quarantine attribute has the same effect. Do this only for a file you have checked:

```sh
xattr -dr com.apple.quarantine /Applications/brandy-agent.app
```

On Windows, when Microsoft Defender SmartScreen shows **Windows protected your PC**:

1. Click **More info**.
2. Check that the file name is the installer you downloaded, then click **Run anyway**.

If an organization policy or Smart App Control blocks unsigned programs, there is no **Run anyway** button. Ask your administrator, or [run brandy from source](#run-from-source).

On Linux, the `.deb`, `.rpm`, and `.tar.gz` packages do not show this prompt. Install them as usual.

The terminal install commands work differently:

- On macOS, `install.sh` downloads the app with `curl`, which does not mark the file as downloaded from the internet, so macOS does not show the prompt. The script does not change quarantine attributes. Before it replaces the app, it checks the archive's size and its signature against the project's update key.
- On Linux, `install.sh` installs the portable archive, which does not need these steps.
- On Windows, `install.ps1` downloads the installer for your PC, checks its SHA-256 against `SHA256SUMS`, and runs it. If SmartScreen still shows its prompt, use the steps above.

### Check a download {#check-a-download}

Each release includes `SHA256SUMS`, which lists the SHA-256 checksum of every installer, archive, and script. Download it to the folder that holds your file, then compute the file's checksum and compare it with the line for the same file name.

On macOS:

```sh
shasum -a 256 brandy-agent-0.1.0-arm64.dmg
```

On Linux, `sha256sum` can check every listed file that is in the folder:

```sh
sha256sum --check --ignore-missing SHA256SUMS
```

On Windows, in PowerShell:

```powershell
Get-FileHash .\brandy-agent-setup-0.1.0-amd64.exe -Algorithm SHA256
```

`Get-FileHash` prints uppercase letters; `SHA256SUMS` uses lowercase. The checksums match if the letters and digits are the same. Replace the file names in these examples with the file you downloaded.

`SHA256SUMS` is published with the release files and is not signed itself. A match shows that the file arrived complete and unchanged from the release page; it does not prove who published the release.

## Run from source {#run-from-source}

To build brandy yourself, install [Go](https://go.dev/dl/) 1.27.4 or later, [Bun](https://bun.sh/) 1.4.5, and [pi](https://pi.dev) `>= 1.6 < 2`. The same WebKitGTK and WebView2 requirements apply.

From the project directory:

```sh
bun install
bun run dev
```

This opens the desktop app. `bun run dev:web` is a browser preview with mock data; it does not run pi.

## Select pi

In Settings, find **pi executable**. Automatic discovery checks environment-supplied candidates, `PATH` (with the login shell's path on supported platforms), and common install locations. Check that Settings shows a compatible version.

To choose a specific installation, enter its absolute path and select **Use path**. If that executable cannot run or has an unsupported version, brandy will not choose another one. It refuses to start new sessions or sign-in until you fix the path or select automatic discovery. Already open sessions keep using the process they started with.

## Open and trust a project

Open a project folder from the sidebar, or press `⌘O` on macOS or `Ctrl+O` on Windows and Linux. Select the project root rather than an individual file.

If a trust prompt lists settings, extensions, or skills in the project, read the list before allowing them. Trust lets pi load project-local resources and lets brandy run Git commands in that project. Extensions can execute code with pi's operating-system permissions. For an unfamiliar project, decline and inspect it first. brandy saves its own decision and does not write to pi's trust file.

## Review configuration and sign in

Open **Settings → Pi configuration** to see the default model, custom providers, skills, extensions, packages, and MCP servers pi is configured to load. When brandy asks you to confirm a changed configuration, review it before starting the session.

brandy starts with its own profile at `~/.brandy-agent/`. It does not bring over credentials, settings, or sessions from another installation. If you do not have an available model, select **Connect a provider**, or open **Settings → Pi configuration → Models and providers → Sign in**. The terminal in the app runs `pi auth login`. pi saves the sign-in to the new profile; brandy does not write `auth.json` or log the terminal output. If Windows cannot start in-app sign-in, [sign in from a terminal](/guide/models#sign-in-from-a-terminal) using the new profile, then refresh the model list.

## Start a conversation

Try a task you can check without changing files, such as “Explain this project's entry points.” A working desktop session streams pi's response into the conversation and shows any tool calls as cards. Settings shows the pi version in use. Browser preview cannot verify either.

Next: [Projects](/guide/projects), [Sessions](/guide/sessions), and [Models and sign-in](/guide/models).
