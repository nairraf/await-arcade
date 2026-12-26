# Hosts

## OpenCode Desktop

Model: a plugin package with a **server part** and a **Psychoscript GUI part**.

- `server.js` exports `{ id, setup }`; the id is `await-arcade`. The source
  package maps `"."` to `./dist/server.js` and `"./gui-experimental"` to
  `./gui/plugin.toml`; the release build's self-contained `opencode/` folder
  (published as `await-arcade-opencode`) maps `"."` to `./server.js` with the
  same GUI export. Put `plugin.toml` only in `gui/`, never at the package root,
  so OpenCode does not load the same plugin twice.
- The GUI plugin is a folder (`gui/`) containing `plugin.toml`, the bundled
  window-half entry `init.js`, and the generated `embed-html.js` helper. It
  targets contract `1.22` and pins `@opencode/plugin` `2.6.4`. OpenCode 2.6.4+
  ignores legacy Electron `.cjs` GUI bundles; the build deletes any stale
  `gui-experimental.cjs`.
- Capabilities are `["embeds", "server-rpc"]`. The window half uses
  `Embeds.CreateAsync({ html })` to mount the shared shell inside an isolated
  private embed, `Server.RpcAsync(apiId, method, input, { server: "local" })`
  to call the local background server, `Store.Value("storage", {})` for shell
  persistence (declared as a `[[stores]]` global `storage` store), `Sessions`
  for agent-attention tracking, `System.OpenExternal`/`System.CopyText` for
  browser and clipboard actions, and `Layout` `PanelState`/`OpenPanel`/
  `HidePanel` for the pinned tab and titlebar toggle.
- `Embeds.CreateAsync` injects inline HTML into an isolated `about:blank`
  document, so `localStorage` is unavailable and opaque. The window half sends a
  `host:init` bridge message with the persisted storage snapshot immediately
  after creating the embed (and again on `ready` / `embed:hello`); the embed
  buffers outbound messages until `window.opencode.postMessage` exists, hydrates
  storage before mounting the shell, and mirrors writes back over the bridge.
  Only RPC calls, storage writes, attention pushes, and external-link/clipboard
  actions cross the bridge; gameplay runs entirely in the embed. The embed also
  posts an ignored `embed:heartbeat` every 2 seconds to keep OpenCode 2.6.6's
  `awaitPromise` message-drain CDP wait under the browser engine's 5-second
  answer deadline (upstream `anomalyco/opencode#74727`).
- Attention uses `Sessions.Changed` + `Sessions.RoutedChanged` (`session.status`
  and `session.busy`) rather than raw server events, so permission prompts,
  question prompts, subagents, and both local and remote sessions are covered
  while tab switches reset the baseline silently.
- **Registry item ids are global, so namespace them per build.** A release and a
  dev build installed side by side must not share a `TitlebarItem` id; register
  the pill under the plugin id (`await-arcade` / `await-arcade-dev`) so each
  build owns its element. The panel tab is keyed per plugin already.
- **`__ARCADE_DEV__` carries the dev identity.** `src/profile.js` reads it at
  compile time for the plugin id, display name, `open-dev` command and API id;
  all three `packages/host-opencode` vite configs inject it from `ARCADE_DEV=1`.
  Dropping the define makes `build:hosts:dev` produce a bundle that calls itself
  production, which is why the identifier must never be treated as dead.
- Generated outputs are gitignored: `packages/host-opencode/gui/` (prod) and
  `packages/host-opencode/.dev/` (dev, with its own `package.json`, `server.js`,
  and `gui/`). Symlinks inside `gui/` are forbidden because OpenCode drops
  symlinks that escape the plugin root. Every generated file must stay under
  the 2 MiB plugin file limit; `embed-html.js` holds the inline document under a
  1.8 MiB build assertion.
- Approval is tied to the SHA-256 hash of the plugin files. On OpenCode Desktop
  2.6.4+, approve the plugin under **Settings > Extensions > Plugins** and use
  **Reload** after rebuilding. `opencode-desktop --plugin-dir <folder>` skips
  approval for rapid local iteration.

Mounting the shell (in `src/embed/main.ts`):

```ts
host.onInit((storage) => {
  host.hydrateStorage(storage)
  createArcade({
    root,
    games,
    host,
    title: displayName,
    injectStyles: true,
  })
})
```

The embed document owns its own `<head>`, so `injectStyles: true` lets the
shell inject its stylesheet. The embed entry also intercepts `target="_blank"`
GitHub links and wraps `navigator.clipboard.writeText` so Device Flow works in
the isolated context.

Remote bests and the leaderboard are wired: `GameHost.loadBest` refreshes the
cached best, `GameHost.board` feeds both the cartridge's Board overlay and the
top-bar Boards hub, and `GameHost.playerBest` supplies the player's rank and
entry for the hub. The daily ladder uses `GameHost.daily`,
`GameHost.startDaily`, and `GameHost.dailyBoard`; RPC methods `daily`,
`dailyStart`, and `dailyBoard` mirror them. Same-seed play uses
`GameHost.start` with optional `seed`/`ghostId`, `GameHost.seedBoard`, and
`GameHost.seedStatus`; RPC methods `seedBoard` and `seedStatus` mirror the read
paths. Auth is wired too: the server part owns
`auth.opencode.json` in the native state directory, exposes
`authStatus`/`authStart`/`authPoll`/`authSignOut`, and the shell renders the
GitHub device-code panel. Use the RPC methods for account actions.

## Antigravity

Model: a **sidecar** process plus a **web UI extension**.

- `sidecar.json` declares the command, restart policy, and a `ui_config` view
  with `entrypoint: SIDECAR_UI_ENTRYPOINT_AUX_PANE`.
- `server.mjs` uses `sidecar_sdk`'s `SidecarApp` to serve registered paths on
  loopback. It serves `/`, `/app.js`, `/app.css`.
- The page runs in an aux pane. `window.sidecar` provides `fetch` (with the
  sidecar token) and `agent.sendMessage`.
- The sidecar only serves exact registered paths. Vite emits `app.js` and
  `app.css` at the package root so the server can serve them without a static
  directory handler.
- The host assigns `ANTIGRAVITY_SIDECAR_WEB_PORT`; the UI origin can change
  between runs. Do not rely on `localStorage` for a session token. Store auth in
  the native per-OS state directory (`auth.antigravity.json`, `0600`); use
  `ANTIGRAVITY_EXECUTABLE_DATA_DIR` for non-secret sidecar cache and queue state.

Remote bests and the leaderboard are wired through `/api/best`,
`/api/board`, `/api/player-best`, `/api/daily`, `/api/daily-start`,
`/api/daily-board`, `/api/seed-board`, and `/api/seed-status`; `/api/start`
forwards optional `seed`/`ghostId`. Auth is wired through
`/api/auth/status|start|poll|signout|delete`; the sidecar owns
`auth.antigravity.json` and the shell shows the device code. Next: use
`window.sidecar.agent.sendMessage` for "brief me on my run" style actions.

## Verifier API

Both host server halves use `@await-arcade/api-client`.

- **Ranked runs:** the shell calls `GameHost.start`, which asks the host server
  to `POST /v1/runs` for a server seed and run id. The runner carries the run id;
  submit sends the replay with it.
- **Local runs:** if the API is unavailable, or the host has no start hook, the
  shell uses a local random seed and stores a local best. That replay is not
  submitted as ranked.
- **Offline queue:** a submit that fails with a network or 5xx error is stored in
  the host server state and retried on the next start/submit. 4xx rejections are
  not queued.
- **Best and board:** `GameHost.loadBest` asks the host half for the player's
  best and merges it with the local cache (the better score wins).
  `GameHost.board` returns the top 50 for the cartridge's Board overlay and the
  Boards hub, and `GameHost.playerBest` returns the player's own entry and rank
  for the hub. All are optional; a local host omits them and the shell stays
  local-only.
- **Same-seed challenge:** `GameHost.start` accepts optional `seed` and
  `ghostId`, and forwards all `StartRunResult` fields (including `gameVersion`,
  `seedKey`, `ranked`, and attempt counts). Games with `dailyAnchor` are
  auto-anchored on the server; clients send no anchor flag. `GameHost.seedBoard`
  and `GameHost.seedStatus` power the visible same-seed legend, pre-start card,
  and top plays; local hosts omit them and hide seed play. Hosts keep seed bests
  out of the all-time local cache (`!result.challengeId && !result.seedKey`).
- **Boundary:** the renderer never calls the API and never holds a credential.
  The host server half owns the API client, the player identity, and (later) the
  auth token.

## Shared shell

The shell is framework-free DOM and canvas. It mounts into any element. Both
hosts mount the same shell and `games` registry: OpenCode bundles it into the
inline embed document, and Antigravity inlines it into its page. Each supplies
its own `GameHost` proxy, with `LocalHost` as the fallback.
