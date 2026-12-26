# Await Arcade for OpenCode Desktop

The OpenCode host is a **Psychoscript GUI plugin** for OpenCode Desktop 2.6.4+:
a pinned **Await Arcade** side-panel tab, a command, and a titlebar pill. It
embeds the same framework-free shell, cartridges, shared boards, daily
challenge, and same-seed challenges as the Antigravity sidecar.

## Install

### npm package (OpenCode only)

The plugin is published as `await-arcade-opencode` for OpenCode Desktop 2.6.4+
and discovers through the `opencode-plugin` keyword. From a recent OpenCode CLI:

```sh
opencode plugin add await-arcade-opencode@0.3.3
opencode plugin list
```

Run `opencode service restart` after installing or removing the package (on
macOS, Cmd-Q does not stop OpenCode's background service), then approve the
plugin under **Settings > Extensions > Plugins** (it requests `embeds` and
`server-rpc`) and use **Reload** there. The npm package installs only OpenCode
and defaults to `https://api.awaitarcade.com` when no local `config.json` exists;
use the release installer below for Antigravity or to install both hosts.

Remove the npm package with the same specifier you added:

```sh
opencode plugin remove await-arcade-opencode@0.3.3
```

If you previously installed the OpenCode plugin via the tarball installer,
remove `~/.config/opencode/plugins/await-arcade` first so OpenCode does not see
two copies of the same plugin id.

### Release installer (OpenCode + Antigravity)

```sh
tar -xzf await-arcade-*.tar.gz
node await-arcade-*/install.mjs --opencode-only --verify
```

Omit `--opencode-only` to install both hosts. The installer copies the plugin
into `~/.config/opencode/plugins/await-arcade`, preserves existing auth/state,
and points the host at `https://api.awaitarcade.com`. The same `opencode`
folder inside the release tarball is the published npm package. Run
`opencode service restart` after installing so the background service picks up
the plugin; on macOS, Cmd-Q does not stop that service.

From a source checkout:

```sh
npm run build:hosts
AWAIT_ARCADE_API_URL=https://api.awaitarcade.com ./scripts/install-hosts.sh
```

The source installer symlinks the package into the plugin directory. The
release installer copies a self-contained directory instead.

Run this after installing, rebuilding, or uninstalling (on macOS, Cmd-Q does not
stop the background service):

```sh
opencode service restart
```

On OpenCode Desktop 2.6.4 or newer, approve the plugin under **Settings >
Extensions > Plugins**. It requests only the `embeds` and `server-rpc`
capabilities. Approval is tied to the SHA-256 hash of the plugin files, so a
rebuild prompts again; **Reload** in the same settings page picks up a rebuilt
plugin.

## Troubleshooting

- **`RPC call failed` / `ECONNREFUSED` on a fresh npm-only install:** npm installs
  have no installer-written `config.json`; 0.3.2 fell back to
  `http://127.0.0.1:8787`. Version 0.3.3 defaults production builds to
  `https://api.awaitarcade.com` (dev stays localhost); update to
  `await-arcade-opencode@0.3.3` or write `config.json` with the prod URL.
- **`RPC is unavailable: await-arcade.api` after leaving a game open:** OpenCode
  evicts idle location services after 60 minutes and lazily re-registers plugins on
  the next request. Version 0.3.0 could lose that first RPC before the handler was
  registered; 0.3.1+ retries briefly. Update to `await-arcade-opencode@0.3.3` (or
  rebuild/reload a source install) and retry the action.
- **`Browser Engine failed to start` / the panel keeps reloading on OpenCode
  2.6.6:** OpenCode 2.6.6 changed `Embeds.Message` draining to a 60-second
  `Runtime.evaluate` `awaitPromise` CDP call, while the browser-engine transport
  still requires an answer within 5 seconds. Every plugin with an active
  `Embeds.Message` listener (including Await Arcade) gets its engine marked
  hung on a 60-second cycle. The plugin now posts a lightweight
  `embed:heartbeat` every 2 seconds to resolve the drain before the 5-second
  deadline. Rebuild/approve/reload the plugin; if the panel still shows the
  error, check `~/Library/Application Support/co.anomaly.opencode/browser-profile-*/engine-host.log`.
  Resetting the browser profile is not required. This is an upstream OpenCode
  embed-drain issue, not an Await Arcade plugin error.

## Build

```sh
npm run build --workspace @await-arcade/host-opencode
```

This writes the generated plugin folder (`gui/plugin.toml`, `gui/init.js`,
`gui/embed-html.js`) and the bundled server half at `dist/server.js`. The GUI
folder is a build output and is gitignored. The package version in `plugin.toml`
comes from the root `package.json` (the same version shown in the shell footer
and used by `npm run package:release`).

- `gui/plugin.toml` declares the plugin (`contract = "1.22"`), capabilities
  `["embeds", "server-rpc"]`, and the global `storage` store.
- `gui/init.js` is the Psychoscript window half: it registers the panel,
  command, and titlebar item, creates one lazy embed, bridges RPC calls to the
  local server via `Server.RpcAsync`, persists shell storage through
  `Store.Value("storage")`, and pushes agent-attention events from `Sessions`.
- `gui/embed-html.js` exports the single-file arcade document (the same shell
  bundle the Antigravity host ships) for `Embeds.CreateAsync({ html })`.

Sources live under `src/gui/` (window half, attention tracker, bridge router),
`src/embed/` (embed host adapter and entry), and `src/protocol.ts` (shared
bridge contract and validators). The scaffold pins `@opencode/plugin` to
`2.6.4`; the legacy Solid `.cjs` bundle is no longer used and is removed on
build.

## What is wired

- Pinned **Await Arcade** side-panel tab in every session, toggled with
  `HidePanel`/`OpenPanel`, plus an unavailable/error fallback with **Reload
  Arcade**.
- `Await Arcade` command in the palette and a titlebar pill.
- Launcher, ten cartridges, local bests, pause, restart.
- GitHub Device Flow sign-in, per-host session, account panel, and deletion
  (external links and clipboard copy are bridged to the host's system browser
  and clipboard).
- Shared boards, daily challenge, same-seed challenge & seed boards,
  XP/medals/rank.
- Auto-pause on agent replies and permission/question prompts.

## Uninstall

```sh
node await-arcade-*/install.mjs --uninstall --yes --opencode-only
```

Use `--keep-data` to preserve auth/settings, or omit `--opencode-only` to remove
both hosts. The uninstaller removes the plugin, Antigravity config/project, local
auth, queue, and sidecar data; it never touches the GitHub account or this repo.
If you installed via npm instead, remove it with
`opencode plugin remove await-arcade-opencode@0.3.3` (matching the specifier you
added). Run `opencode service restart` after either removal so the background
service unloads the plugin.
