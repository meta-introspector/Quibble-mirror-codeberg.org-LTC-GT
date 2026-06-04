# Installing Quibble

## Prerequisites

- [Node.js](https://nodejs.org) >= 22
- [pnpm](https://pnpm.io) - `npm install -g pnpm`
- [Rust](https://rustup.rs) toolchain (desktop app only)

### Linux (desktop app only)

```bash
sudo apt install libwebkit2gtk-4.1-dev libappindicator3-dev librsvg2-dev patchelf
```

### macOS (desktop app only)

Xcode Command Line Tools:

```bash
xcode-select --install
```

### Windows (desktop app only)

- [WebView2](https://developer.microsoft.com/en-us/microsoft-edge/webview2/) - pre-installed on Windows 10/11; install manually if missing
- [Visual Studio Build Tools](https://visualstudio.microsoft.com/visual-cpp-build-tools/) with **Desktop development with C++** workload

**Build on Windows (PowerShell):**

```powershell
cd application
.\build.ps1
.\build.ps1 -Target windows
```

---

## Development Setup

For a general-purpose live test enviornment, launch the `dev` server via PNPM. You'll need to download all the node dependencies and build the CSS first:

### Initial setup
```bash
pnpm install
pnpm run build:css
```

### Launch Web UI (dev server)

```bash
pnpm dev
```

Opens Quibble at `http://localhost:3000`.

---

## Development Tips

**Test two local clients simultaneously:**

```bash
pnpm run dev:dual
# client-a → http://127.0.0.1:3000
# client-b → http://127.0.0.1:3001
```

Use separate browser profiles or one normal + one incognito window.

**Live CSS rebuild during development:**

```bash
pnpm run watch:css
```

Notes:

- If you see `File descriptor could not be locked`, another process is likely still using the same Corestore path. The Web UI now retries briefly, then exits with a clear error instead of switching to temporary storage (to prevent rooms from appearing to disappear across restarts).
- You can set your own UI storage path with `QUIBBLE_UI_STORAGE=/path/to/storage pnpm dev`.
- WebRTC video calls use a LAN-friendly STUN baseline by default. For stricter NAT/firewall environments, provide your own TURN/STUN via `QUIBBLE_ICE_SERVERS_JSON`, e.g. `QUIBBLE_ICE_SERVERS_JSON='[{"urls":["stun:stun.l.google.com:19302"]},{"urls":["turn:turn.example.com:3478"],"username":"user","credential":"pass"}]' pnpm dev`.
- Prefer Node LTS (18/20/22). Very new Node versions may be unstable with native storage dependencies.
- Tailwind is built locally with **Tailwind v4 CLI** (`@tailwindcss/cli`), not via CDN.

---

## CLI

> [!TIP]
> Along with the web and desktop apps, Quibble also provides 
> a CLI for quick testing and debugging.

See below for example commands:

```bash
# Set display name
pnpm quibble name alice

# Create a room
pnpm quibble create

# Join a room
pnpm quibble join pear://quibble/<key>
```

---

## Desktop App

First, you'll need to install the Tauri CLI once:

```bash
cargo install tauri-cli --version "^2"
```

Afterwards, you're free to begin developing and building the desktop - as seen below:

**Dev mode:**

```bash
pnpm run desktop:dev
```

**Build for current platform:**

```bash
pnpm run desktop:build
```

**Build for specific platforms:**

```bash
pnpm run desktop:build:macos    # DMG (amd64 + arm64)
pnpm run desktop:build:linux    # AppImage (amd64 + arm64)
pnpm run desktop:build:windows  # NSIS installer (amd64)
pnpm run desktop:build:all      # All of the above
```
> [!NOTE]
> Artifacts output to `application/src-tauri/target/<target>/release/bundle/`.

---

## Environment Variables

Set these in your shell before running.

| Variable | Default | Description |
|---|---|---|
| `QUIBBLE_UI_STORAGE` | `~/.quibble-ui/` | UI storage path |
| `QUIBBLE_IDENTITY_DIR` | `~/.quibble/` | Identity keypair path |
| `QUIBBLE_ICE_SERVERS_JSON` | Cloudflare STUN + relay.metered.ca TURN | Override WebRTC ICE servers |

> [!IMPORTANT]
> No `.env` file support - variables must be exported or prefixed inline.