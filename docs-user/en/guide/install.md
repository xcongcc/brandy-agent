# Install and first run

## Run from source

The project does not have a published installer yet. Install [Go](https://go.dev/dl/) 1.27.4 or later, [Bun](https://bun.sh/) 1.4.5, and [pi](https://pi.dev) `>= 1.6 < 2`. brandy uses your installed copy of pi without reusing terminal pi's sign-in. Linux needs WebKitGTK at runtime. Windows uses WebView2.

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
