## Download

Download one file from the table below. Use `SHA256SUMS` to check your download; see "Check a download" in the [install guide](https://github.com/__REPO__/blob/v__VERSION__/docs-user/en/guide/install.md). `update-*.json`, any `.delta` files, and the macOS/Windows `.tar.gz` files are for the in-app updater; you do not need them.

| System                     | File                                                                                                                                                  |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| macOS, Apple Silicon       | [brandy-agent-APP_VERSION-arm64.dmg](https://github.com/__REPO__/releases/download/v__VERSION__/brandy-agent-__VERSION__-arm64.dmg)                   |
| macOS, Intel               | [brandy-agent-APP_VERSION-amd64.dmg](https://github.com/__REPO__/releases/download/v__VERSION__/brandy-agent-__VERSION__-amd64.dmg)                   |
| Windows, x64               | [brandy-agent-setup-APP_VERSION-amd64.exe](https://github.com/__REPO__/releases/download/v__VERSION__/brandy-agent-setup-__VERSION__-amd64.exe)       |
| Windows, ARM64             | [brandy-agent-setup-APP_VERSION-arm64.exe](https://github.com/__REPO__/releases/download/v__VERSION__/brandy-agent-setup-__VERSION__-arm64.exe)       |
| Linux, Debian/Ubuntu x64   | [brandy-agent___VERSION___amd64.deb](https://github.com/__REPO__/releases/download/v__VERSION__/brandy-agent___VERSION___amd64.deb)                   |
| Linux, Debian/Ubuntu ARM64 | [brandy-agent___VERSION___arm64.deb](https://github.com/__REPO__/releases/download/v__VERSION__/brandy-agent___VERSION___arm64.deb)                   |
| Linux, Fedora/RHEL x64     | [brandy-agent-APP_VERSION-1.x86_64.rpm](https://github.com/__REPO__/releases/download/v__VERSION__/brandy-agent-__VERSION__-1.x86_64.rpm)             |
| Linux, Fedora/RHEL ARM64   | [brandy-agent-APP_VERSION-1.aarch64.rpm](https://github.com/__REPO__/releases/download/v__VERSION__/brandy-agent-__VERSION__-1.aarch64.rpm)           |
| Linux, portable x64        | [brandy-agent-APP_VERSION-linux-amd64.tar.gz](https://github.com/__REPO__/releases/download/v__VERSION__/brandy-agent-__VERSION__-linux-amd64.tar.gz) |
| Linux, portable ARM64      | [brandy-agent-APP_VERSION-linux-arm64.tar.gz](https://github.com/__REPO__/releases/download/v__VERSION__/brandy-agent-__VERSION__-linux-arm64.tar.gz) |

Or install the latest release from a terminal:

```sh
# macOS and Linux
curl -fsSL https://github.com/__REPO__/releases/latest/download/install.sh | sh
```

```powershell
# Windows
irm https://github.com/__REPO__/releases/latest/download/install.ps1 | iex
```

If brandy is already installed, use its update prompt; do not download the installer again.

brandy needs `pi >= 1.6 < 2`. It uses a fresh private profile and does not migrate another installation. See the [first-run guide](https://github.com/__REPO__/blob/v__VERSION__/docs-user/en/guide/install.md) for setup and sign-in.

## What's changed
