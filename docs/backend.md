# Await Arcade backend plan

The scaffold ships an in-memory verifier API in `packages/server`. This is the
plan for the real, cheap GCP backend.

## Recommendation

A **separate GCP project** (never a production project that holds other user data):

- **Firestore Native** for players, providers, sessions, runs, boards, and bests.
- **Cloud Run** (TypeScript + Hono/Fastify) for the API, replay verification, and
  session validation.
- **GitHub Device Flow** for ranked play; local guest mode for no-account play.
- **Server-issued sessions**: a short-lived access token in host memory and a
  180-day rotating refresh token, hashed in Firestore and persisted by the host.
- **The shared game core on the server** to verify scores.

No Firebase Auth. The host server halves already proxy every API call, GitHub is
the only provider for beta-1, and a custom `playerId` avoids anonymous-UID
lifecycle problems. Keep the auth surface small.

**Firestore does not require a Firebase project.** It is a normal GCP service,
created with `gcloud firestore databases create`. This backend talks to it with
the Admin SDK from Cloud Run, so the project intentionally stays a plain GCP
project and does not appear in the Firebase console. Adding Firebase
(`firebase projects:addfirebase`) is only needed for Firebase client SDKs, the
Firebase emulator, or deploying `firestore.rules` with the Firebase CLI. None of
those are required while every read and write goes through the API.

At hobby scale this is **$0/month**. At a few thousand daily players it is
roughly **$5–20/month**. Set a $5 budget alert.

Do not reuse another production project's service account. Await Arcade gets its
own least-privilege service account.

## Data model

| Collection | Key | Purpose |
|---|---|---|
| `players/{playerId}` | random UUID | durable identity, display name, provider link, XP, status |
| `providers/github:{numericId}` | provider ID | maps a GitHub account to a `playerId` |
| `sessions/{sessionId}` | random id | player, host, rotating refresh hash, previous-hash grace, expiry |
| `accessTokens/{tokenHash}` | token hash | short-lived access token, player, session, expiry |
| `challenges/{challengeId}` | derived from the date | not stored; the schedule and HMAC seed reproduce it |
| `challengeAttempts/{challengeId}__{playerId}` | composite | attempts used and update time |
| `games/{gameId}` | gameId | catalog, modes, score type, version |
| `runs/{runId}` | runId | issued seed/anchor, gameVersion, seedKey, ranked flag, target snapshot, challenge, attempt, verification, TTL |
| `ghosts/{ghostId}` | runId | target/previous-run descriptor (seed/mode/anchor, gameVersion, display name, score, rank key); retained until the player is deleted |
| `seedAttempts/{seedKey}__{playerId}` | composite | same-seed ranked try usage (`attempts`, `hasEntry`, first-started/updated timestamps) |
| `seedBoards/{seedKey}/entries/{playerId}` | seedKey | public per-seed leaderboard entry (top plays) |
| `xpDaily/{playerId}__{gameId}__{day}` | composite | best arcade XP per game per UTC day |
| `boards/{boardId}/entries/{playerId}` | boardId | all-time and daily public leaderboard entry |
| `players/{playerId}/bests/{boardId}` | boardId | personal best |
| `seasons/{seasonId}` | seasonId | optional season metadata |

Board ids:

```
mineflag:expert:all
mineflag:expert:daily:2026-11-07
mineflag:expert:1.2.0:seed:123456789
mineflag:beginner:1.2.0:seed:123456789
await-arcade:xp:all
await-arcade:xp:season:2026-11
```

Same-seed keys are `${gameId}:${modeId}:${gameVersion}:seed:${seed}` with no
anchor suffix. They are disjoint from `:all` and daily board ids, and live in
their own `seedBoards` and `seedAttempts` collections. For games whose meta
declares `dailyAnchor` (Mineflag), every server-issued seed run is
automatically anchored with the server-derived centre-reveal anchor, so one
canonical seed has one board and one ranked try. A game-version bump yields a
fresh key and board; older boards stay readable with `?version=<semver>`.

## API

```
POST /v1/auth/github/start        -> { flowId, userCode, verificationUri, interval, expiresAt }
POST /v1/auth/github/poll         { flowId } -> { status, accessToken?, refreshToken?, player? }
POST /v1/auth/refresh             { refreshToken } -> { accessToken, refreshToken, player }
POST /v1/auth/signout             revoke the current session
GET  /v1/games                    catalog
GET  /v1/challenges/today         featured daily descriptor + attempts left
POST /v1/challenges/:id/runs      issue a run token (consumes an attempt)
GET  /v1/challenges/:id/board     daily board
GET  /v1/runs/:id/ghost           target/previous-run descriptor (allowlist; versionMatch)
POST /v1/runs                     { gameId, modeId, playerId?, seed?, ghostId? }
                                  -> { runId, gameId, modeId, gameVersion, seed, seedKey?, playerId, expiresAt, ranked?, attemptsUsed?, attemptsLeft?, anchor? }
POST /v1/runs/:id/submit          { replay } -> { ok, score, best?, rank?, xp?, challengeId?, ranked?, seedKey?, targetComparison? }
GET  /v1/boards/:gameId/:modeId         -> { entries, period }
GET  /v1/boards/:gameId/:modeId/player/:playerId -> { entry? (includes xpLevel, xpRank), rank? }
GET  /v1/boards/:gameId/:modeId/seeds/:seed                 (?version=<semver>)
                                  -> { gameId, modeId, gameVersion, seed, seedKey, period: "seed", entries }
GET  /v1/boards/:gameId/:modeId/seeds/:seed/player/:playerId (?version=<semver>)
                                  -> owner: { ..., attemptsUsed, attemptsLeft, nextRunRanked, entry?, rank? }
                                  -> third party: { ..., playerId, entry?, rank? }
GET  /v1/me                       identity
GET  /v1/me/profile               arcade XP, level, medals, arcade rank
PATCH /v1/me                      display name
DELETE /v1/me                     delete the player and all player-linked data
```

Board GETs (all-time, daily, and per-seed) send
`Cache-Control: public, max-age=30, s-maxage=30`; the player-best and
third-party seed-status GETs send `private, max-age=15`, while `/player/me`
and owner seed-status GETs are `no-store`. Everything else is `no-store`.
Seed-board and seed-status reads are rate-limited per IP (default 60/min each).
Seed starts are rate-limited per player (default 30 per 10 min).
Board entries include `xpLevel` and `xpRank`: the player's arcade XP level and
global competition rank by total XP, enriched on read from a projection of the
`players` collection. Rows show `LVL n · Rn`; players with no XP have no
enrichment and no pill. The projection is cached in-process for 30 seconds; the
board response is separately cacheable for 30s.

On submit, one Firestore transaction: check the run is issued and owned, verify
the replay, retain the best XP for that game and UTC day, compare against the
personal best, update if better, and delete the run. Idempotent on `runId`; a
lost response retried after success returns 404 instead of double-awarding.
Stale runs fail with `409` before verification when the game version changed
since issue. Unranked same-seed runs delete the run without writing a board,
descriptor, or XP. Ranked same-seed runs write only `seedBoards` and `ghosts`,
never the all-time or daily boards.

## Identity

### Guest vs ranked

- **Guest (default):** play immediately, local bests only, no server player, no
  account. This is the zero-friction path.
- **Ranked:** sign in with GitHub. The same GitHub account maps to the same
  `playerId` on every host and machine. Sign in once per host.

Guest local bests are not claimed/merged in beta-1; ranked runs start after
sign-in. A future “claim a local replay” flow can be added later.

### GitHub Device Flow

1. The host server calls `POST /v1/auth/github/start`; Cloud Run uses the OAuth
   app **client ID** (the device flow does not need the client secret) and
   requests a device code from GitHub.
2. The UI shows `userCode` and opens `https://github.com/login/device`.
3. The host server polls `POST /v1/auth/github/poll`; Cloud Run polls GitHub.
4. On success, Cloud Run reads the numeric GitHub `id`, `login`, and display
   name, upserts `players` and `providers/github:{id}`, issues session tokens,
   and discards the GitHub access token. We never store or reuse it.
5. The host server stores the refresh token and keeps the access token in memory.

The OAuth app must have Device Flow enabled. GitHub still requires a callback
URL in the registration form even though the device flow never redirects; any
valid HTTPS URL works (the repository URL is fine).

Use GitHub's numeric `id`, not the login; logins can change. The public board
shows only `playerId` and display name, never the GitHub ID or email.

### Session persistence

Auth lives in the host **server half**, never the renderer or webview. Use a
native per-user state directory:

| Platform | Default |
|---|---|
| macOS | `~/Library/Application Support/await-arcade/` |
| Linux | `${XDG_STATE_HOME:-~/.local/state}/await-arcade/` |
| Windows | `%LOCALAPPDATA%\await-arcade\` |
| Override | `AWAIT_ARCADE_STATE_DIR` |

Per-host files (`auth.opencode.json`, `auth.antigravity.json`), directory `0700`,
file `0600`, atomic writes. Each file holds `playerId`, `displayName`,
`refreshToken`, `host`, `createdAt`, and `lastUsedAt`.

- **Access token:** short-lived (about 15 minutes), memory only. Opaque; only
  its SHA-256 hash is stored, in `accessTokens`. Refreshing does not revoke
  access tokens already handed out, so two hosts cannot invalidate each other.
- **Refresh token:** 180 days, sliding, rotated on every use; only its hash is
  stored in `sessions`. Rotation is a Firestore transaction, and the previous
  hash stays valid for five minutes so concurrent refreshes (two windows, or a
  host retry) do not destroy the session.
- **Per-host sessions:** OpenCode and Antigravity each have their own refresh
  token, so they cannot rotate each other out. Both GitHub sign-ins map to the
  same `playerId`.
- **No re-auth on updates:** the state directory is outside the plugin bundle,
  the GUI, and the Antigravity sidecar data. A GUI update, plugin reinstall,
  host restart, or changed Antigravity port reads the same file and refreshes
  silently. Re-auth only when the file is deleted, the refresh token is
  revoked/expired, or the user signs out.
- **Sign-out:** revoke the session and its access tokens, then delete that
  host's auth file. If revocation fails, the host does not report success; the
  local file stays so the user can retry.

### Account deletion (GDPR)

`DELETE /v1/me` requires a valid access token and deletes:

- the `players/{playerId}` document,
- the `providers/github:{numericId}` mapping,
- every `sessions` entry and `accessTokens` entry for the player (all hosts),
- pending `runs` for the player,
- the player's `ghosts`, `seedAttempts`, and `xpDaily` records,
- every all-time, daily, and seed board entry for the player.

Board parent documents are written on submit, so deletion can enumerate every
board without a collection-group index. Deletion uses Firestore's `BulkWriter`,
so it is not limited to a 500-write batch. Then the host clears its local auth
file and returns to guest mode. The GitHub account is untouched.

### Rejected alternatives

- **Anonymous ranked play + recovery code:** more surface (device secrets,
  recovery UX, orphan cleanup) for a feature we do not need. Local guest mode
  covers the no-account case.
- **Firebase Auth anonymous + link:** anonymous UID lifecycle/reinstall issues,
  MAU/quota, and a browser SDK, while every write already goes through the API.
- **A shared auth file across hosts:** refresh-token rotation races. Per-host
  sessions are simpler.
- **Storing auth in `.config`:** a refresh token is state, not configuration;
  the per-OS state directory is the right home.

## Arcade-wide leaderboard

Don't sum raw scores across games. Normalize:

- each verified run earns `base(difficulty) × performance`, clamped;
- only the best run per game per UTC day counts;
- arcade board = sum of best points per game + medals;
- medals are derived from retained records (First Credit, Spark, Silver, Gold,
  House Legend, Daily Devotee, Polymath).

That rewards breadth, not grinding one cartridge.

## Daily challenge

One **featured game per day**. A server-side schedule picks the game/mode; a
deterministic rotation is the fallback. The rotation walks every installed ranked
game/mode pair sorted by id (unranked modes such as local duel are excluded);
`AWAIT_ARCADE_DAILY_FEATURED=game:mode` overrides it for a manual pick.

`seed = HMAC(secret, gameId + ":" + YYYY-MM-DD)`. Mineflag also gets a fixed
**anchor** (the first-click cell) so the same seed produces the same board for
everyone; the first replay input must be that anchor. The server derives the
anchor from the core's board dimensions (board centre instead of a hardcoded
mode table). Logic variants generate boards until the no-guess solver clears
them, including from the daily anchor.

- **Secret:** `AWAIT_ARCADE_DAILY_SECRET` sets the HMAC key. The built-in fallback
  is public and dev-only; set a real value for production. The seed is not a
  credential (players receive it), but the key keeps the schedule opaque.
- **3 attempts per player.** The attempt is consumed atomically when the run
  token is issued (`POST /v1/challenges/:id/runs`), not on submit. Abandoned or
  expired runs still count; a fourth start is rejected with 429. This avoids the
  infinite cancel/restart loophole.
- **Active date only.** Run tokens are issued only for the current UTC date;
  submissions after the date rolls over return 410. Boards for past dates stay
  readable at `/v1/challenges/:id/board`.
- **Best of 3** is the player's daily board entry. A worse later attempt never
  lowers it.
- **Mineflag daily score:** a shared board makes the optimal move count
  identical, so the daily board is sorted by **moves, then server elapsed**
  (ascending). Attempts are shown as `try N` but do not affect the rank; the
  best of three can improve on a later attempt. Server elapsed is measured from
  run issuance to submit, so the replay cannot forge it. The board entry stores
  moves as `score.value` and a hidden `rankKey` (`moves|time`, fixed-width) for
  ordering; the UI shows `moves · time · try N`. All-time Mineflag also ranks
  moves.
- **Ranked only.** A run that the core marks unranked (for example, an
  unfinished Mineflag board) no longer writes a board entry, so a fast loss
  cannot beat a completed time.
- **Separate board:** `game:mode:daily:YYYY-MM-DD`. All-time boards keep using a
  fresh random seed per run.
- **Unranked play is possible once the seed is known.** Three attempts limit
  ranked submissions, not unranked play; for a casual arcade this is acceptable.
  If it ever becomes a problem, per-player seeds are the alternative, but they
  remove the shared daily board.

## Same-seed challenge & seed boards

Playing a known seed is a real **same-seed challenge**:

- `POST /v1/runs` accepts an optional uint32 `seed` bound to
  `gameId + modeId + gameVersion + seed`. The first start by a player on that
  canonical key consumes one ranked try atomically in a transaction and issues
  a ranked run; every later start on that key is unranked. Unranked play before
  the ranked try is impossible server-side; client `ranked`/`practice` flags are
  ignored.
- Games declaring `meta.dailyAnchor` (Mineflag) automatically derive the
  centre-reveal anchor on the server for every seed run; clients cannot choose
  anchored versus unanchored seed play. Every run with an anchor enforces it as
  the first submitted input (`422`). Non-dailyAnchor games stay unanchored.
- Optional `ghostId` refers to a previous verified run. The server validates
  game/mode/seed, rejects an explicit older-version run with `409`, snapshots
  the target (`ghostId`, score, rank key — no display name) on the run for
  comparison when the layout is compatible, and never trusts client
  coordinates. For dailyAnchor games, a ghost whose anchor is absent or
  differs from the server-derived anchor is a different board layout: the run
  still issues on the canonical seed, but no target is snapshotted and the UI
  pre-start card shows a notice instead of a target. Daily-row ghosts carry the
  matching centre-reveal anchor and remain valid targets.
  The descriptor route `GET /v1/runs/:id/ghost` exposes only an allowlist
  (identity, seed/mode/anchor, version, display name, score/rank key,
  `versionMatch`) — never input logs, tokens, or account data.
- The board row exposes **Play seed**; the leaderboard hub also accepts a manual
  `Seed #`. Both open a pre-start card (with a visible legend and warning copy)
  before any run is issued. Starting consumes the ranked try even if the run is
  abandoned. The card shows `1 ranked try` or `Unranked`, target summary, top
  plays, and `Copy seed`.
- Ranked seed submissions write only the per-seed board
  `seedBoards/{seedKey}/entries/{playerId}` (top 50, ranking policy, XP-enriched
  on read) and award daily-capped XP. Unranked seed submissions write no board
  entry, no descriptor, and no XP. Target comparison uses the same ranking
  policy (primary value, then server-time rank key when timed).
- Personal-best all-time runs seed their origin canonical seed attempt in the
  same transaction only when no origin `seedAttempts` record exists yet. Any
  existing origin attempt (`hasEntry: true` or `hasEntry: false`) is final:
  later all-time PBs on that seed never rewrite the attempt, never upgrade a
  `hasEntry: false` attempt, and never overwrite or create a `seedBoards`
  entry. When the attempt is absent and the PB is layout-compatible (for
  dailyAnchor games, the replay's first input is the exact server-derived
  anchor reveal), the attempt is written with `hasEntry: true` and the origin
  `seedBoards` entry is written too. When the attempt is absent and the first
  input does not match the anchor (for example a neighbouring click or a
  harmless flag first), the `seedBoards` entry is skipped as
  layout-incompatible, but the origin `seedAttempts` record is still written
  with `hasEntry: false` so `nextRunRanked` is false and the next seed start is
  unranked.
  **Accepted residual:** random all-time runs that are abandoned or do not set
  an all-time PB do not record a ranked try on that random seed; this follows
  the PB-only origin-seeding model and is accepted because random seeds are not
  publicly advertised. All-time PB rows are covered when they are the first
  origin record for that seed (with or without a seed-board entry); existing
  origin attempts stay final.
- Superseded all-time descriptors are retained until account deletion so
  seed-board references never dangle. Renames page through seed attempts,
  boards, and descriptors with bounded read concurrency; account deletion
  removes all seed attempts and seed-board entries alongside descriptors.
- Daily challenges keep their separate three-attempt model; seed attempts and
  seed boards never interact with daily attempts or the daily board.

## Arcade XP, medals, and rank

- A ranked submit awards `base(difficulty) x performance`, clamped to 1–300:
  difficulty 1–5 gives a 20–100 base, a win multiplies by 3, and the daily
  carries a 1.5x bonus.
- Only the best XP for each game and UTC day is retained; improving that day's
  run adds the difference. Grinding the same cartridge does not farm XP.
- `GET /v1/me/profile` returns the total, level and title, the next level
  threshold, competition rank by total XP, per-cartridge totals, and medals.
- Levels: Rookie 0, Regular 250, Contender 750, Veteran 1,500, Champion 3,000,
  Legend 6,000, Arcade Immortal 10,000.
- Medals are derived from the retained records: First Credit, Spark (100),
  Silver (500), Gold (1,500), House Legend (3,000), Daily Devotee (seven UTC
  days), and Polymath (all cartridges). Unranked same-seed runs never award XP.

## Cost

| Component | Free tier | Hobby | Notes |
|---|---|---|---|
| Firestore | 50k reads, 20k writes/day | ~5–20k reads/day | cache top boards 30s |
| Cloud Run | 2M requests, 180k vCPU-s, 360k GB-s/mo | far below | `min-instances=0`, `max-instances=2` |
| Egress | ~1 GB/month | well under | small JSON |

Set `Cache-Control` on GETs, cache the XP projection in-process for 30s (and
invalidate it when XP is awarded), use `count()` for a single player's XP rank,
and TTL `runs`.

## Deployment sketch

The repo ships a `Dockerfile`, `packages/server/vite.server.config.ts`, the
Firestore store in `packages/server/src/firestore.ts`, and
`scripts/deploy-cloud-run.sh`. `npm run dev --workspace @await-arcade/server`
keeps using the in-memory store; the Cloud Run entry uses Firestore.

```sh
# Dev: inject the current secret via kpin (or the caller's environment).
PROJECT_ID=await-arcade-dev \
AWAIT_ARCADE_GITHUB_CLIENT_ID=<client-id> \
AWAIT_ARCADE_DAILY_SECRET=<random-string> \
  ./scripts/deploy-cloud-run.sh

# Prod: mount the Secret Manager secret (literal daily secrets are rejected).
PROJECT_ID=await-arcade \
AWAIT_ARCADE_GITHUB_CLIENT_ID=<client-id> \
AWAIT_ARCADE_DAILY_SECRET_NAME=await-arcade-daily-secret \
  ./scripts/deploy-cloud-run.sh
```

The script passes `--service-account`, so the revision runs as `arcade-api` with
`roles/datastore.user`, not the default Compute Engine account. An optional
local `.env.deploy` supplies literal `KEY=VALUE` defaults only: caller-provided
variables win, matching quotes/CRLF/trailing comments are tolerated, no shell
expansion is performed, and only the deploy-default allowlist
(`PROJECT_ID`, `REGION`, `SERVICE`, `SERVICE_ACCOUNT`,
`AWAIT_ARCADE_GITHUB_CLIENT_ID`, `AWAIT_ARCADE_REQUIRE_AUTH`,
`AWAIT_ARCADE_DAILY_FEATURED`) is read; the daily-secret selectors
(`AWAIT_ARCADE_DAILY_SECRET`, `AWAIT_ARCADE_DAILY_SECRET_NAME`) are ignored
from that file.

- Set `AWAIT_ARCADE_GITHUB_CLIENT_ID` to the OAuth app's client ID to enable
  sign-in. Without it the auth endpoints return 503; guest play still works.
- `AWAIT_ARCADE_DAILY_SECRET` / `AWAIT_ARCADE_DAILY_SECRET_NAME` set the HMAC
  key for daily seeds. One selector is required when `NODE_ENV=production`
  (Cloud Run); the built-in fallback is dev-only. Dev normally uses the literal
  (injected by kpin) and may instead name a Secret Manager secret. Prod requires
  `AWAIT_ARCADE_DAILY_SECRET_NAME=await-arcade-daily-secret` (name only, no
  version), which deploys
  `--set-secrets AWAIT_ARCADE_DAILY_SECRET=await-arcade-daily-secret:latest`
  and rejects a literal `AWAIT_ARCADE_DAILY_SECRET`. Setting either both
  selectors or neither is rejected on both projects.
  `AWAIT_ARCADE_DAILY_FEATURED=game:mode` pins one challenge and is optional.
- Ranked run issuance and submission require a session whenever the client ID is
  configured. `AWAIT_ARCADE_REQUIRE_AUTH=0` opts back into guest-ranked writes
  for local testing; don't use it in production.
- Firestore in `northamerica-northeast1` (Montreal), matching the existing
  Selos database. The region is permanent.
- Terraform owns the base resources: `infra/terraform/` for dev and
  `infra/terraform-prod/` for production. They use separate state; keep the
  shared `.tf` files in sync.
- The GitHub OAuth client secret container exists in Secret Manager, but the
  device flow does not use it. It is reserved for a future web flow.
- Firestore rules in `firestore.rules` deny all client access; everything goes
  through the API. Terraform deploys the ruleset and release.
- Budget alert at $5 (CAD). Per-player and per-IP limits are implemented; a
  cost soak and a budget-alert test remain.

## Automated verification

- `packages/server/src/server.test.ts` starts a real local HTTP server over the
  in-memory store and fetches `/v1/runs`, `/v1/runs/:id/submit`, boards, daily
  challenges, seed boards/status, auth, CORS, and rate-limit paths. It covers
  replay verification, score/rank derivation, malformed or oversized replays,
  wrong game/mode/seed, expiry, daily anchors, same-seed ranked/unranked
  issuance, version bumps, target comparison, and unranked losses.
- `packages/api-client/src/client.test.ts` drives the generated client against
  an in-process server; `session.test.ts` covers the offline submit queue,
  structured 409/422 failures, and retry/no-double-submit behavior.
- The cartridge QA policies and registry smoke live in `npm run qa`; the
  server HTTP tests stay in `npm run check`.
- Not yet automated here: a FirestoreStore conformance run against the emulator,
  an all-cartridge × all-ranked-mode submit matrix, a host-adapter-to-local-server
  end-to-end test, and a deployed Cloud Run smoke check.

## Current state and next steps

- Dev and prod Cloud Run + Firestore are live; both serve all ten cartridges.
  Prod runs revision `await-arcade-api-00004-g64` since the beta-3 release
  (2026-12-21), keeping the `await-arcade-daily-secret:latest` Secret Manager
  reference. Ranked submission, replay verification, boards, GitHub Device
  Flow, daily challenge, XP/medals/rank, same-seed challenge & seed boards, and
  account deletion are implemented and covered by the local HTTP tests below.
- Beta-3 is released: `beta-3` tag/GitHub release, site deploy, both-host
  signed-in prod smoke + daily smoke, and npm `await-arcade-opencode@0.3.0`
  are complete; #17 and the beta-3 milestone are closed.
- **Beta-3 patch 1 (`0.3.1`, 2026-12-25):** host-only OpenCode fix; the window
  bridge retries `RPC is unavailable: await-arcade.api` briefly while OpenCode
  re-registers a plugin after idle location eviction (60-minute TTL). No Cloud
  Run, Firestore, or Antigravity change; prod API remains `00004-g64`. Release
  artifact `await-arcade-beta-3-patch-1`, tag `beta-3-patch-1`, npm
  `await-arcade-opencode@0.3.1`.
- **Beta-3 patch 2 (`0.3.2`, 2026-12-25):** root `package.json` is the single
  app-version source for the shell footer (`v0.3.2`), built `plugin.toml`/dev
  manifest, `package-release` defaults, and workflow artifact name. Includes
  patch 1's OpenCode RPC retry; no Cloud Run/Firestore/Antigravity change; prod
  API remains `00004-g64`. Release artifact
  `await-arcade-beta-3-patch-2`, tag `beta-3-patch-2`, npm
  `await-arcade-opencode@0.3.2`.
- **Beta-3 patch 3 (`0.3.3`, 2026-12-25):** fresh npm-only OpenCode installs had
  no installer `config.json` and fell back to `http://127.0.0.1:8787`
  (`ECONNREFUSED` on sign-in/best/daily). `apiUrl()` now accepts a caller
  fallback; production OpenCode/Antigravity default to
  `https://api.awaitarcade.com` (dev stays localhost). Includes patches 1-2; no
  Cloud Run/Firestore change; prod API remains `00004-g64` (Antigravity sidecar default URL is also fixed).
  Release artifact `await-arcade-beta-3-patch-3`, tag `beta-3-patch-3`, npm
  `await-arcade-opencode@0.3.3`.
- Post-beta-2 hardening (#14) remains: Firestore emulator store conformance,
  live second-account deletion, two-player top-50 verification, CORS/rate-limit
  behavior through Firebase Hosting, uptime/error monitoring, and a hard-cap
  decision.
