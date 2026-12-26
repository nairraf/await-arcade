# Await Arcade

A tiny arcade that lives inside **OpenCode Desktop** and **Antigravity**.

Ten deterministic cartridges ship today:

**Turn-based**
- **Lockstep** — telegraphed micro-tactics on a 5×5 grid: shove enemies into
  pillars, clear five sectors, or survive Endless.
- **Nonogram** — row-and-column clue logic puzzles in Easy (6×6), Hard (10×10),
  and Expert (12×12) modes.
- **Tile Chain Drop** — Drop7-style column drops with cascades and cracked
  blockers in Skirmish and Endless modes.
- **Circuit Router** — rotate circuit tiles to power every terminal with zero
  open ends; Easy 5×5 and Hard 6×6.
- **Codebreaker** — compact symbol deduction with exact/near feedback in
  Classic (4 slots) and Expert (5 slots).
- **Crate Pusher** — multi-room Sokoban-style push puzzles in Easy, Hard, and
  Endless.
- **Mineflag** — minesweeper with safe first click, flood reveal, chording,
  keyboard play, and random or no-guess logic boards.
- **Mergegrid** — seeded 2048-style tile merging with keyboard, swipe, and
  on-screen pad.

**Action**
- **Neon Cycles** — endless grid light cycles against a sharper AI each level,
  plus local duel.
- **Brickstorm** — endless brick levels with varied layouts and rising speed.

The same shell, boards, daily challenge, XP, medals, ghost practice, and
auto-pause on agent attention work in both hosts. Guest play is local.
Signed-in play is replay-verified on the hosted boards.

## Install

### OpenCode npm package

OpenCode Desktop 2.6.4+ can install the plugin from npm (OpenCode only):

```sh
opencode plugin add await-arcade-opencode@0.3.3
```

Run `opencode service restart` after installing or removing the package (on
macOS, Cmd-Q does not stop OpenCode's background service), then approve **Await
Arcade** under **Settings > Extensions > Plugins** (`embeds`, `server-rpc`) and
click **Reload**. Use the release installer below for Antigravity or to install
both hosts. If you previously installed the OpenCode plugin via the tarball
installer, remove `~/.config/opencode/plugins/await-arcade` first so OpenCode
does not see two copies of the plugin. Remove the npm package with `opencode
plugin remove await-arcade-opencode@0.3.3` (match the specifier you added).

### Release installer

Download and extract the beta-3 patch 3 tarball and checksum from the
[GitHub Releases page](https://github.com/nairraf/await-arcade/releases), then run
the installer:

```sh
shasum -a 256 -c await-arcade-beta-3-patch-3.tar.gz.sha256
tar -xzf await-arcade-beta-3-patch-3.tar.gz
node await-arcade-beta-3-patch-3/install.mjs --verify
```

It installs both hosts, merges the Antigravity config, preserves existing auth
and local data, and points both hosts at `https://api.awaitarcade.com`. After
installing, run `opencode service restart` so the background OpenCode service
loads the plugin (quitting the app with Cmd-Q on macOS does not stop that
service).

Requirements: Node.js 22 or newer, plus OpenCode Desktop and/or Antigravity.
Antigravity's sidecar SDK is currently macOS-first.

Useful flags:

```sh
node await-arcade-beta-3-patch-3/install.mjs --opencode-only
node await-arcade-beta-3-patch-3/install.mjs --antigravity-only
node await-arcade-beta-3-patch-3/install.mjs --home /tmp/arcade-test
node await-arcade-beta-3-patch-3/install.mjs --dry-run
```

### From source

```sh
npm ci
npm run build:hosts
AWAIT_ARCADE_API_URL=https://api.awaitarcade.com ./scripts/install-hosts.sh
```

The source installer symlinks the host packages into place. The release
installer copies self-contained files instead.

### Clean uninstall

Close the Antigravity pane first. From the extracted release:

```sh
node await-arcade-beta-3-patch-3/install.mjs --uninstall --yes
```

This removes the OpenCode plugin, Antigravity sidecar, Antigravity config entry
and project, local auth, queue, and sidecar data. It does not delete your GitHub
account, host apps, or the repository. Add `--keep-data` to preserve local
auth/settings for a reinstall, or `--opencode-only` / `--antigravity-only` to
remove one host. Run `opencode service restart` so the background service
unloads the plugin.

If the release folder is gone, remove
`~/.config/opencode/plugins/await-arcade` and
`~/.gemini/config/sidecars/await-arcade`, then remove the
`sidecars.await-arcade` entry from `~/.gemini/config/config.json`, and run
`opencode service restart`.

## Play

### OpenCode Desktop

The installer links the plugin as `await-arcade` under
`~/.config/opencode/plugins/`. It adds an **Await Arcade** side panel, a command,
and a titlebar pill. Run this after installing, rebuilding, or uninstalling; on
macOS, quitting the app with Cmd-Q does not stop the background service:

```sh
opencode service restart
```

On OpenCode Desktop 2.6.4 or newer, approve the plugin under **Settings >
Extensions > Plugins** (it requests `embeds` and `server-rpc`) and use
**Reload** there after rebuilding.

Sign in from the account panel. Each host keeps its own session, but both map to
the same player.

### Antigravity

The installer creates
`~/.gemini/config/sidecars/await-arcade`, writes a local `sidecar.json`, and
adds this to `~/.gemini/config/config.json`:

```json
{
  "sidecars": {
    "await-arcade": {
      "enabled": true,
      "projectId": "…",
      "schemaVersion": 1
    }
  }
}
```

Open the **await-arcade** project and the **Await Arcade** aux-pane view. Close
and reopen the pane after a rebuild.

### Sign-in

Ranked play uses GitHub Device Flow. Enter the short code at
`github.com/login/device`. Guest play works without an account and keeps local
bests only.

## Add a cartridge

Adding a game should be one folder and one sync:

```sh
npm run aa -- new-game my-game
```

That copies the template from `skills/await-arcade-game/templates/game`,
replaces the id/title, and regenerates the shell and server registries. Then
read `skills/await-arcade-game/SKILL.md`.

A cartridge looks roughly like:

```text
games/my-game/
  arcade.config.ts     game metadata and modes
  src/
    core.ts            pure state machine and scoring
    view.ts            DOM or canvas rendering and input
    meta.ts            generated/exported GameMeta
    core.test.ts       determinism and scoring tests
  qa/
    bot.ts             deterministic QA policies (required for ranked modes)
  fixtures/
    <mode>.json        verified replay per ranked mode, checked by `aa check`
```

The rule that matters: **`core.ts` is pure and deterministic**. It uses the
seeded RNG and injected time; no `Math.random`, `Date.now`, DOM, network,
storage, or host services. `view.ts` owns rendering and input. The server
imports only the core, replays the input log, and derives the score.

Useful commands:

```sh
npm run aa -- new-game my-game
npm run aa -- check                 # core scan + per-mode replay fixtures
npm run aa -- verify my-game path/to/downloaded-replay.json
npm run aa -- sync                  # regenerate shell, server, and QA registries
npm test
npm run typecheck
npm run qa:web                       # real-browser smoke across every cartridge and mode
```

## Develop

```sh
npm ci
npm run dev        # browser demo at http://localhost:5199
npm run check      # typecheck, host typecheck, tests, core scan, fixtures
npm run qa         # check + real-browser registry smoke (Playwright/Chrome)
npm run build      # browser demo
npm run build:hosts
```

`npm run build:hosts` builds:

- `packages/host-opencode/gui/` (`plugin.toml`, `init.js`, `embed-html.js`) and
  `dist/server.js`
- `packages/host-antigravity/index.html` and `dist-server/server.mjs`

Build the hosts after changing the shell, framework, or games.

### Automated QA

`npm run check` runs the fast gate: typecheck, unit tests, the registry-driven
contract suite (metadata, determinism, per-ranked-mode fixtures, seeded fuzz
walks, deterministic QA policies), and `aa check`. `npm run qa:web` adds the
Playwright smoke over the real shell, every cartridge, and every mode; it uses
the locally installed Chrome channel and CI installs Playwright Chromium.
`npm run qa` runs both. The server HTTP tests (`packages/server/src/*.test.ts`)
cover run issuance, replay submission, rejection paths, daily/XP/ranking, auth,
CORS, and rate limits against an in-memory store.

### Dev hosts, side by side

`npm run build:hosts` overwrites the bundles the installed release points at. To
keep the release working and run a dev build next to it:

```sh
npm run build:hosts:dev            # writes packages/host-opencode/.dev/
./scripts/install-hosts.sh --dev
```

`--dev` installs as `await-arcade-dev` / **Await Arcade (Dev)**, with its own
Antigravity sidecar and project, so the released `await-arcade` is untouched.
`ARCADE_DEV=1` (set by `build:hosts:dev`) drives both halves of that: the three
`packages/host-opencode` vite configs write to `.dev/`, and they inject the
`__ARCADE_DEV__` define that `src/profile.js` reads for the dev plugin id,
display name, `open-dev` command, and API id. Never drop either one — without
the define the dev bundle silently identifies as production.

### Release and site

To produce a release tarball:

```sh
npm run package:release
```

This writes `dist-release/await-arcade-beta-3-patch-3.tar.gz`, its checksum, and the
unpacked release directory containing `install.mjs`. The version comes from the
root `package.json` (currently `0.3.3`, which maps to the
`await-arcade-beta-3-patch-3` release name); the shell footer and built
`plugin.toml` read the same field. Bump that field with `npm version x.y.z
--no-git-tag-version` for a release (which also updates `package-lock.json`);
override with `RELEASE_VERSION` (and `RELEASE_NAME` when the artifact should not
follow the version). `0.3.0` still maps to `await-arcade-beta-3`.

Patch 3 defaults fresh npm-only installs to `https://api.awaitarcade.com` when
no installer-written `config.json` exists (prod hosts; dev stays localhost) and
includes patch 2's version source and patch 1's OpenCode RPC retry; no
API/Cloud Run/Firestore changes; production Antigravity sidecar also defaults
to the prod URL when no installer config exists.

To publish `site/` to Firebase Hosting:

```sh
FIREBASE_ACCESS_TOKEN=<oauth token> npm run deploy:hosting
```

The script talks to the Hosting REST API directly — no Firebase CLI needed.
`FIREBASE_SITE` picks the site (default `await-arcade`), `HOSTING_DRY_RUN=1`
prints the plan without uploading, and a successful run prints the release URL.

## How it fits together

```text
contract ── framework ── shell ── host-opencode
                    \             host-antigravity
                     \── games (core + view)
```

- **contract** — the `GameCore` / `GameView` boundary and shared types.
- **framework** — fixed-timestep runner, seeded RNG, surfaces, replay verifier,
  testkit, and deterministic QA policy runner.
- **shell** — launcher, HUD, leaderboard hub, daily tile, XP/medals, ghost
  practice, local host.
- **games** — pure deterministic cores plus host-agnostic views.
- **hosts** — thin OpenCode and Antigravity adapters. They own identity,
  sessions, and submission; games never see tokens or raw network access.

The shell is the product; games are content. One generated registry loads every
cartridge in both hosts.

## Hosted play (short version)

The hosted verifier issues seeds, verifies replay input logs, and serves the
shared boards, daily challenge, XP, medals, and ghost descriptors. The API is
`https://api.awaitarcade.com`; the public site is
`https://awaitarcade.com`.

Guest play needs no backend. Ranked play needs GitHub sign-in. Backend design,
storage, rate limits, and deployment live in `docs/backend.md`.

## Docs and skill

- `docs/architecture.md` — layers, contract, determinism, replay verification.
- `docs/hosts.md` — the two host models and their constraints.
- `docs/backend.md` — hosted verifier, storage, identity, costs.
- `docs/roadmap.md` — beta scope and later milestones.
- `skills/await-arcade-game/` — the executable game-authoring guide.
- `site/` — landing page and policy drafts.
- `CONTRIBUTING.md` — contribution and review expectations.

## License

MIT. Game assets must be original or CC0/CC-BY; see
`skills/await-arcade-game/reference/assets.md`.
