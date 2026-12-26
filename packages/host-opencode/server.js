import { randomUUID } from "node:crypto"
import { apiUrl, createHostSession, LOCAL_API_URL, PROD_API_URL, stateDir } from "@await-arcade/api-client"
import { isDev, pluginId } from "./src/profile.js"
import { Api } from "./src/rpc.js"

/**
 * OpenCode server part.
 *
 * The renderer calls this over RPC. This half owns the API client, the player
 * identity, and the GitHub session; the renderer never sees a token.
 */
const QUEUE_KEY = "submit.queue"
const HOST = "opencode"
const STATE_DIR = stateDir(pluginId)
// npm installs have no installer-written config.json; default prod builds to the
// hosted API instead of localhost. Dev builds keep the local-verifier default.
const DEFAULT_API_URL = isDev ? LOCAL_API_URL : PROD_API_URL
const BASE_URL = apiUrl(STATE_DIR, DEFAULT_API_URL)

// OpenCode 2.6.4 validates RPC outputs as strict JSON values. The session layer
// represents "no best yet" as `{ best: undefined }`, which is not a valid JSON
// property value and makes the RPC fail with `rpc.invalid_output`. Normalise
// every handler's result the way JSON.stringify does, returning `{}` when a
// handler resolves to undefined.
function jsonOutput(value) {
  if (value === undefined) return {}
  const serialized = JSON.stringify(value)
  return serialized === undefined ? {} : JSON.parse(serialized)
}

function output(run) {
  return async (input) => jsonOutput(await run(input))
}

export default {
  id: pluginId,
  async setup(ctx) {
    let playerId = await ctx.storage.get("playerId")
    if (typeof playerId !== "string" || !playerId) {
      playerId = randomUUID()
      await ctx.storage.set("playerId", playerId)
    }

    const session = createHostSession({
      host: HOST,
      playerId,
      stateDir: STATE_DIR,
      baseUrl: BASE_URL,
      readQueue: async () => (await ctx.storage.get(QUEUE_KEY)) ?? [],
      writeQueue: async (items) => {
        await ctx.storage.set(QUEUE_KEY, items)
      },
    })

    await ctx.rpc.register(Api, {
      start: output((input) =>
        session.start(input.gameId, input.modeId, {
          ...(input.seed !== undefined ? { seed: input.seed } : {}),
          ...(input.ghostId !== undefined ? { ghostId: input.ghostId } : {}),
          ...(input.anchored !== undefined ? { anchored: input.anchored } : {}),
        }),
      ),
      submit: output((input) => session.submit(input.runId, input.replay)),
      best: output((input) => session.best(input.gameId, input.modeId)),
      board: output((input) => session.board(input.gameId, input.modeId)),
      playerBest: output((input) => session.playerBest(input.gameId, input.modeId)),
      daily: output(() => session.daily()),
      dailyStart: output(async (input) => {
        try {
          return await session.dailyStart(input.challengeId)
        } catch (error) {
          if (String(error?.message ?? "").includes("sign-in")) {
            return { ok: false, error: "Sign in again to play the daily." }
          }
          throw error
        }
      }),
      dailyBoard: output((input) => session.dailyBoard(input.challengeId)),
      ghost: output((input) => session.ghost(input.ghostId)),
      seedBoard: output((input) =>
        session.seedBoard(input.gameId, input.modeId, input.seed, {
          ...(input.version !== undefined ? { version: input.version } : {}),
          ...(input.anchored !== undefined ? { anchored: input.anchored } : {}),
        }),
      ),
      seedStatus: output((input) =>
        session.seedStatus(input.gameId, input.modeId, input.seed, {
          ...(input.version !== undefined ? { version: input.version } : {}),
          ...(input.anchored !== undefined ? { anchored: input.anchored } : {}),
        }),
      ),
      profile: output(() => session.profile()),
      status: output(() => session.status()),
      authStatus: output(() => session.status()),
      authStart: output(() => session.authStart()),
      authPoll: output((input) => session.authPoll(input.flowId)),
      authSignOut: output(() => session.authSignOut()),
      deleteAccount: output(() => session.deleteAccount()),
      updateName: output((input) => session.updateName(input.displayName)),
      nameAvailable: output((input) => session.nameAvailable(input.displayName)),
    })
  },
}
