# Roadmap

## beta-1 — Hosted Arcade

**Goal:** turn the local scaffold into a real cross-host arcade: GitHub identity,
replay-verified leaderboards, a daily challenge, and both OpenCode and Antigravity
talking to the backend.

**In scope**

- **Host integration:** the shell submits and reads leaderboards through each host's
  server half. Local mode still works with no backend.
- **Identity:** local guest mode, GitHub Device Flow for ranked play, per-host
  persistent sessions (short-lived access token, 180-day rotating refresh token),
  and account deletion. Tokens stay in the host server halves, never the renderer.
- **Backend:** Firestore + Cloud Run, run issuance, replay verification, top boards,
  personal bests, rate limits, and a $5 budget alert.
- **Featured daily challenge (done):** one featured game per day, a fixed
  seed/anchor, three attempts consumed on start, best-of-three scoring, a separate
  daily board, and a launcher daily tile with attempts and a reset countdown.
- **Arcade XP/medals (done):** a cross-game XP/medal board that rewards breadth.
- **Ghost practice (done):** play a verified high-score run on the same seed/anchor
  as unranked practice; no board entry and no daily attempt consumed.
- **Visual system:** cartridge/cartridge shell, per-game accents, Auto/Light/Dark
  modes, and light/dark smoke tests on both hosts.
- **Release gate:** both hosts smoke-tested, CI green, security review done, docs
  updated, and `beta-1` tagged on `main`.

**Out of scope**

- Real-time PvP, async Missile Defense, or any multiplayer.
- Runtime third-party game loading; the registry stays build-time.
- A third cartridge; the two reference games are enough for beta-1.
- Mobile-specific polish beyond the responsive shell.
- Ranked ghost boards or per-player daily seeds.

**Acceptance criteria**

- A player can play locally without an account, sign in with GitHub once per host,
  and keep the same `playerId` across hosts.
- A host update or reinstall, or an Antigravity port change, does not require
  re-authentication.
- OpenCode and Antigravity submit a verified run and read the same top-50 board.
- A forged replay or a client-reported score cannot enter a board.
- The featured daily game rotates, uses one seed/anchor per day, allows three
  starts consumed on start, and scores the best of three on a separate board.
- A player can open a high-score run as unranked practice on the same board; it
  writes no board entry and consumes no daily attempt.
- The arcade reads correctly in light and dark modes for DOM cartridges
  (Mineflag, Mergegrid) and canvas cartridges (Neon Cycles, Brickstorm).
- Arcade XP aggregates across games without one game dominating.
- Tokens never enter the renderer or webview.
- `DELETE /v1/me` removes the player, sessions, and board entries.
- Firestore rules deny client writes; rate limits and a budget alert are configured.

## beta-3 — Auto-Pause & Turn-Based Lineup

**Goal:** make *Await Arcade* respond cleanly to agent turns and expand the library with turn-friendly cartridges designed around 30–90 second interruptions.

**In scope**

- **Auto-pause on agent attention (done on `development`):** user-togglable `Auto-pause: On / Off` setting in the shell, backed by native `running -> idle` / `permission.asked` listeners in OpenCode and a `Stop` lifecycle hook + long-poll bridge in Antigravity.
- **Turn-based cartridges:**
  1. **Telegraphed Micro-Tactics (`lockstep`, done on `development`)** — 5×5 / 6×6 grid survival with telegraphed enemy attacks and tactical moves/pushes/abilities.
  2. **Nonogram / Picross (`nonogram`, done on `development`)** — deterministic, solvable logic-grid puzzles with row/column clues. Easy 6×6 (5 checks), Hard 10×10 (10), and Expert 12×12 (12) gated so the line solver needs at least seven passes: Expert is a deeper puzzle class, not a bigger Hard board.
  3. **Tile Chain Drop (`tilechain`, done on `development`)** — Drop7-style numbered column drops triggering deterministic chain cascades.
  4. **Circuit / Signal Router (`router`, done on `development`)** — tile-rotation power routing puzzle (`Netwalk`-style) with unlimited turns and par-scaled scoring.
  5. **Symbolic Codebreaker (`codebreaker`, done on `development`)** — compact symbol deduction (`Mastermind`-style, zero dictionary bloat).
  6. **Crate Pusher (`crates`, done on `development`)** — Sokoban-style multi-room push puzzle (`Easy` 3 rooms 6×6, `Hard` 3 rooms 7×7, `Endless` rising rooms) with reverse-pull generation and BFS-optimal `par`.

**Status (2026-12-21):** beta-3 shipped — `beta-3` tagged and released, prod API `00004-g64` serving all ten cartridges with the Secret Manager daily secret, both-host prod smoke and daily confirmed, site deployed, and `await-arcade-opencode@0.3.0` live on npm. Post-beta-3 work is #14 hardening plus policy/French sign-off.

**Patch 1 (2026-12-25):** beta-3 patch 1 (`0.3.1`, `await-arcade-beta-3-patch-1`) is a host-only OpenCode fix — the window bridge retries the first RPC while OpenCode re-registers a location after 60-minute idle eviction, preventing a lost submit/start. No API, Firestore, or Antigravity changes.

**Patch 2 (2026-12-25):** beta-3 patch 2 (`0.3.2`, `await-arcade-beta-3-patch-2`) makes root `package.json` the single app-version source — the shell footer shows `v0.3.2`, host `plugin.toml`/dev manifests and `package-release` read the same field, and the workflow derives the artifact name.

**Patch 3 (2026-12-25):** beta-3 patch 3 (`0.3.3`, `await-arcade-beta-3-patch-3`) fixes fresh npm-only installs by defaulting production OpenCode/Antigravity hosts to `https://api.awaitarcade.com` when no installer `config.json` exists (dev builds stay localhost). Includes patches 1-2; no API/Cloud Run/Firestore changes; production Antigravity sidecar also defaults to the prod URL when no installer config exists; beta-4 remains reserved for larger work.

## beta-4 — Leaderboards & Distribution (scope complete, 2026-12-26)

**Goal:** make the leaderboard experience social and competitive, and make installation and updates low-friction. Cartridge content moves to beta-5.

**Scope (complete)**

- **Same-seed challenge & seed boards:** turn `Play seed` into a real same-seed challenge: the first run on a canonical seed (`gameId + modeId + gameVersion + seed`) is ranked and consumes one server-issued attempt on start; all later runs on that seed are unranked. Do not allow unranked practice before the ranked try. Add per-seed boards / top plays, target-score comparison using the board ranking policy, attempt tracking, replay-verification/version guards, and clear pre-start warning copy. Keep daily boards on their existing 3-attempt model. UI uses `Play seed` + `Unranked`/`1 ranked try` badges and a visible legend explaining the same board; tooltips are not reliable in OpenCode. Save “replay” for a future actual move-by-move rewatch. Keep internal `ghost` API naming, but use natural player-facing terms like “same seed”, “that player’s run”, or “previous run” in UI/docs.
- **Active boards leaderboard hub:** split the All-time leaderboard page into “Active boards” (top 2 boards by rolling 7-day accepted ranked submissions, ideally distinct players with recency tiebreak; top 5 plays each; `View full board` selects/focuses the full board below) and the full filterable board explorer. Add a cached `GET /v1/boards/active?limit=2` backend endpoint, server-tracked rolling activity counters updated in the submit transaction and bootstrapped from existing `achievedAt` values. Keep the Daily tab as the single daily board; hide Active boards on `LocalHost`; seed boards stay secondary and are discovered from board rows/results rather than featured.
- **Installer/docs alignment:** make OpenCode's recommended install the npm package (`opencode plugin add await-arcade-opencode`) and make the release tarball installer default to **Antigravity only**, with explicit `--opencode-only` / `--both` opt-ins, duplicate-plugin guards, and matching uninstall flags. Keep the source installer dev-oriented.
- **Docs split:** keep `README.md` player/integrator-focused and client-side (install, play, uninstall); keep `CONTRIBUTING.md` focused on cartridge/contributor development; move release packaging, npm/GitHub publishing, site deploy, Cloud Run, Terraform, secrets, and prod smoke/rollback runbook into `docs/maintainers.md`, linking existing backend/infra docs instead of duplicating them. Consolidate cartridge instructions so `CONTRIBUTING` owns the workflow and `skills/await-arcade-game/SKILL.md` owns the detailed contract.
- **Client delivery & auto-updates:** package Await Arcade as an Antigravity Marketplace plugin (`plugin.json` + `sidecars/await-arcade/`, `agy plugin validate --strict`, partner intake) so the Antigravity App handles install/update lifecycle; keep OpenCode on its npm/plugin-manager update path. Evaluate tarball fallback update messaging only if Marketplace coverage is not enough; avoid a custom updater.
- **Carry-over hardening:** remaining #14 post-beta-2 hardening items (Firestore emulator conformance, second-account deletion, two-player top-50, hosting CORS/rate limits, monitoring, hard-cap decision).

**Out of scope for beta-4**

- New cartridges and Circuit Router Expert (8×8) — moved to beta-5 after the new leaderboard flows are playtested and solid.
- Async attacker/defender Missile Defense (still a Later idea).
- Actual move-by-move replay/rewatch (“replay” is reserved for that future feature).
- A custom auto-updater (OpenCode uses npm/plugin manager; Antigravity uses Marketplace).
- Public game registry / runtime third-party cartridge loading unless a sandbox exists.

## beta-5 — New Cartridges & Expert Content (planned; scope not locked)

- **Circuit Router Expert (8×8):** add an Expert tier above Hard (6×6) with a calibrated `minPar` gate, separate scoring/par-ceiling tuning so perfect solves do not saturate `MAX_SCORE`, a verified `fixtures/expert.json`, QA-policy coverage, daily-rotation handling, and a server registry deploy.
- **New cartridge(s):** evaluate a Missile Command-style single-player defense cartridge (original name/art; realtime fixed-timestep core; seeded waves; replay-verified) and other cartridge candidates after beta-4 leaderboards are solid.

## Later

- Async **Missile Defense**: attacker builds a wave, defender plays it.
- Real-time **Neon Cycles** and **Pong**.
- More cartridges: Space Invaders-like, Pong.
- **Antigravity shared state across chat sidecars:** Antigravity starts a separate sidecar and aux-pane view per agent chat, so guest identity, local bests, theme/sound/auto-pause settings, and the offline submit queue diverge between chats. Share host/player state through the native state directory (or a single shared sidecar/bridge) so every chat sees the same Await Arcade instance.
- A public game registry / marketplace only if a sandbox exists.

## How we work

- `main` is stable; `development` integrates unstable work.
- Feature branches start from `development`; PRs target `development`.
- `development` merges into `main` at a milestone, then the merge is tagged.

See `CONTRIBUTING.md` and `GOVERNANCE.md`.
