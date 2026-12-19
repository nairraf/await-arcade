# Await Arcade for OpenCode Desktop

The OpenCode host is a **Psychoscript GUI plugin** for OpenCode Desktop 2.6.4+:
a pinned **Await Arcade** side-panel tab, a command, and a titlebar pill. It
embeds the same framework-free shell, cartridges, shared boards, daily
challenge, and ghost practice as the Antigravity sidecar.

## Install

The release installer is the normal path:

```sh
tar -xzf await-arcade-*.tar.gz
node await-arcade-*/install.mjs --opencode-only --verify
```

Omit `--opencode-only` to install both hosts. The installer copies the plugin
into `~/.config/opencode/plugins/await-arcade`, preserves existing auth/state,
and points the host at `https://api.awaitarcade.com`.

From a source checkout:

```sh
npm run build:hosts
AWAIT_ARCADE_API_URL=https://api.awaitarcade.com ./scripts/install-hosts.sh
```

The source installer symlinks the package into the plugin directory. The
release installer copies a self-contained directory instead.

Restart OpenCode after installing or rebuilding:

```sh
opencode service restart
```

On OpenCode Desktop 2.6.4 or newer, approve the plugin under **Settings >
Extensions > Plugins**. It requests only the `embeds` and `server-rpc`
capabilities. Approval is tied to the SHA-256 hash of the plugin files, so a
rebuild prompts again; **Reload** in the same settings page picks up a rebuilt
plugin.

## Build

```sh
npm run build --workspace @await-arcade/host-opencode
```

This writes the generated plugin folder (`gui/plugin.toml`, `gui/init.js`,
`gui/embed-html.js`) and the bundled server half at `dist/server.js`. The GUI
folder is a build output and is gitignored.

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
- Shared boards, daily challenge, XP/medals/rank, and ghost practice.
- Auto-pause on agent replies and permission/question prompts.

## Uninstall

```sh
node await-arcade-*/install.mjs --uninstall --yes --opencode-only
```

Use `--keep-data` to preserve auth/settings, or omit `--opencode-only` to remove
both hosts. The uninstaller removes the plugin, Antigravity config/project, local
auth, queue, and sidecar data; it never touches the GitHub account or this repo.
