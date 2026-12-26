import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"
import { playRealtime, playTurn } from "@await-arcade/framework"
import { greedySolve } from "../../../games/lockstep/solver"
import { failedCheckPenaltyFor } from "../../../games/nonogram/src/core"
import {
  generateBoard as generateRouterBoard,
  periodOf as routerPeriodOf,
  rotateMask as rotateRouterMask,
} from "../../../games/router/src/core"
import type { RouterInput } from "../../../games/router/src/core"
import { COLS, core as tilechainCore } from "../../../games/tilechain/src/core"
import type { TilechainInput } from "../../../games/tilechain/src/core"
import { meta as tilechainMeta } from "../../../games/tilechain/src/meta"
import {
  EASY_ROOMS,
  generateBoard as generateCratesBoard,
  roomCeiling as cratesRoomCeiling,
  roomSeed as cratesRoomSeed,
} from "../../../games/crates/src/core"
import { createArcadeServer, type ArcadeServer } from "./index"
import type { GitHubClient, GitHubUser } from "./github"
import { MemoryStore } from "./store"
import { verifiers } from "./registry.generated"

let server: ArcadeServer
let base = ""

beforeAll(async () => {
  server = createArcadeServer()
  const port = await server.listen(0)
  base = `http://127.0.0.1:${port}`
})

afterAll(async () => {
  await server.close()
})

async function startRun(gameId: string, modeId: string, playerId: string) {
  const response = await fetch(`${base}/v1/runs`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ gameId, modeId, playerId }),
  })
  expect(response.status).toBe(201)
  return (await response.json()) as { runId: string; seed: number }
}

describe("verifier server", () => {
  it("verifies a seeded replay and ranks it", async () => {
    const run = await startRun("light-cycles", "solo", "tester")
    const entry = verifiers["light-cycles"]!
    const result = playRealtime(entry.core, entry.meta, {
      seed: run.seed,
      mode: entry.meta.modes[0]!,
      ticks: 4000,
      inputs: [],
    })

    const submit = await fetch(`${base}/v1/runs/${run.runId}/submit`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ replay: result.replay }),
    })

    expect(submit.status).toBe(200)
    const body = (await submit.json()) as {
      ok: boolean
      rank: number
      score: { value: number }
      xp: number
    }

    expect(body.ok).toBe(true)
    expect(body.rank).toBe(1)
    expect(body.score.value).toBe(result.score.value)
    expect(body.xp).toBeGreaterThan(0)

    const boardResponse = await fetch(`${base}/v1/boards/light-cycles/solo`)
    expect(boardResponse.headers.get("cache-control")).toContain("max-age=30")
    const board = (await boardResponse.json()) as {
      entries: Array<{ playerId: string; xpRank?: number; xpLevel?: number }>
    }

    expect(board.entries[0]?.playerId).toBe("tester")
    expect(board.entries[0]?.xpRank).toBeGreaterThan(0)
    expect(board.entries[0]?.xpLevel).toBe(1)
  })

  it("returns a player's best and rank", async () => {
    const run = await startRun("light-cycles", "solo", "solo-player")
    const entry = verifiers["light-cycles"]!
    const result = playRealtime(entry.core, entry.meta, {
      seed: run.seed,
      mode: entry.meta.modes[0]!,
      ticks: 4000,
      inputs: [],
    })

    await fetch(`${base}/v1/runs/${run.runId}/submit`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ replay: result.replay }),
    })

    const mine = (await fetch(`${base}/v1/boards/light-cycles/solo/player/solo-player`).then(
      (response) => response.json(),
    )) as {
      entry?: { playerId: string; score: { value: number }; xpRank?: number; xpLevel?: number }
      rank?: number
    }

    expect(mine.entry?.playerId).toBe("solo-player")
    expect(mine.entry?.score.value).toBe(result.score.value)
    expect(mine.entry?.xpRank).toBeGreaterThan(0)
    expect(mine.entry?.xpLevel).toBe(1)
    expect(mine.rank).toBeGreaterThan(0)

    const missing = (await fetch(`${base}/v1/boards/light-cycles/solo/player/nobody`).then(
      (response) => response.json(),
    )) as { entry?: unknown; rank?: number }

    expect(missing.entry).toBeUndefined()
    expect(missing.rank).toBeUndefined()
  })

  it("keeps rank consistent when a later run scores worse", async () => {
    const entry = verifiers["light-cycles"]!
    const played: Array<{ runId: string; value: number; replay: unknown }> = []

    for (let index = 0; index < 2; index += 1) {
      const run = await startRun("light-cycles", "solo", "rank-consistency")
      const result = playRealtime(entry.core, entry.meta, {
        seed: run.seed,
        mode: entry.meta.modes[0]!,
        ticks: 4000,
        inputs: [],
      })
      played.push({ runId: run.runId, value: result.score.value, replay: result.replay })
    }

    played.sort((left, right) => right.value - left.value)
    const ranks: number[] = []

    for (const item of played) {
      const body = (await fetch(`${base}/v1/runs/${item.runId}/submit`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ replay: item.replay }),
      }).then((response) => response.json())) as { rank: number }
      ranks.push(body.rank)
    }

    const mine = (await fetch(`${base}/v1/boards/light-cycles/solo/player/rank-consistency`).then(
      (response) => response.json(),
    )) as { entry: { score: { value: number } }; rank: number }

    expect(mine.entry.score.value).toBe(played[0]!.value)
    expect(ranks[0]).toBe(mine.rank)
    expect(ranks[1]).toBe(mine.rank)
  })

  it("rejects malformed board paths", async () => {
    const slash = await fetch(`${base}/v1/boards/light-cycles/solo/player/a%2Fb`)
    expect(slash.status).toBe(400)

    const escape = await fetch(`${base}/v1/boards/light-cycles/solo/player/%E0%A4%A`)
    expect(escape.status).toBe(400)

    const noId = await fetch(`${base}/v1/boards/light-cycles/solo/player`)
    expect(noId.status).toBe(404)

    const unknownMode = await fetch(`${base}/v1/boards/light-cycles/nope`)
    expect(unknownMode.status).toBe(404)
  })

  it("rejects a replay from a different seeded run", async () => {
    const run = await startRun("light-cycles", "solo", "other")
    const entry = verifiers["light-cycles"]!
    const result = playRealtime(entry.core, entry.meta, {
      seed: run.seed + 1,
      mode: entry.meta.modes[0]!,
      ticks: 4000,
      inputs: [],
    })

    const submit = await fetch(`${base}/v1/runs/${run.runId}/submit`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ replay: result.replay }),
    })

    expect(submit.status).toBe(422)
  })
})

const FIXED_NOW = Date.UTC(2026, 10, 8, 12)
const FIXED_DATE = "2026-11-08"

async function dailyServer(featured: string): Promise<{ server: ArcadeServer; base: string }> {
  const server = createArcadeServer({
    daily: { secret: "test-secret", featured, now: () => FIXED_NOW },
  })
  const port = await server.listen(0)
  return { server, base: `http://127.0.0.1:${port}` }
}

async function dailyInfo(base: string, playerId?: string) {
  const response = await fetch(
    `${base}/v1/challenges/today`,
    playerId ? { headers: { "x-arcade-player": playerId } } : undefined,
  )
  expect(response.status).toBe(200)
  return (await response.json()) as {
    challengeId: string
    gameId: string
    modeId: string
    seed: number
    attemptsLeft: number
    anchor?: { type: string; x: number; y: number }
  }
}

async function dailyStart(base: string, challengeId: string, playerId: string) {
  return fetch(`${base}/v1/challenges/${encodeURIComponent(challengeId)}/runs`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ playerId }),
  })
}

async function submitReplay(base: string, runId: string, replay: unknown) {
  return fetch(`${base}/v1/runs/${runId}/submit`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ replay }),
  })
}

const SEED_RATE_LIMITS = {
  runsPerMin: 1_000,
  submitsPerMin: 1_000,
  seedStartsPer10Min: 1_000,
  seedStatusPerMin: 1_000,
}

async function withServer<T>(
  options: Parameters<typeof createArcadeServer>[0],
  run: (root: string, server: ArcadeServer) => Promise<T>,
): Promise<T> {
  const local = createArcadeServer(options)
  const port = await local.listen(0)
  const root = `http://127.0.0.1:${port}`
  try {
    return await run(root, local)
  } finally {
    await local.close()
  }
}

function postRun(root: string, body: Record<string, unknown>) {
  return fetch(`${root}/v1/runs`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  })
}

interface MineflagWinInput {
  readonly type: "reveal" | "flag"
  readonly x: number
  readonly y: number
}

function mineflagWinInputs(
  seed: number,
  modeId: string,
  first: { readonly x: number; readonly y: number } = { x: 0, y: 0 },
  flagPairs = 0,
): MineflagWinInput[] {
  const entry = verifiers["mineflag"]!
  const mode = entry.meta.modes.find((candidate) => candidate.id === modeId)!
  type Probe = {
    width: number
    height: number
    cells: Array<{ mine: boolean; revealed: boolean }>
  }
  const firstInput: MineflagWinInput = { type: "reveal", x: first.x, y: first.y }
  let probe = entry.core.step(entry.core.create(seed, mode), [firstInput], 0) as Probe
  const extra: MineflagWinInput[] = []
  if (flagPairs > 0) {
    const mineIndex = probe.cells.findIndex((cell) => cell.mine)
    expect(mineIndex).toBeGreaterThanOrEqual(0)
    const mineInput: MineflagWinInput = {
      type: "flag",
      x: mineIndex % probe.width,
      y: Math.floor(mineIndex / probe.width),
    }
    for (let pair = 0; pair < flagPairs; pair += 1) extra.push(mineInput, mineInput)
  }
  const inputs: MineflagWinInput[] = [firstInput, ...extra]
  for (let index = 0; index < probe.width * probe.height; index += 1) {
    if (entry.core.phase(probe) !== "playing") break
    const cell = probe.cells[index]
    if (!cell || cell.mine || cell.revealed) continue
    const input: MineflagWinInput = {
      type: "reveal",
      x: index % probe.width,
      y: Math.floor(index / probe.width),
    }
    inputs.push(input)
    probe = entry.core.step(probe, [input], 0) as Probe
  }
  return inputs
}

/**
 * Deterministic greedy endless line: take the drop with the largest immediate
 * chain payout until the stack eventually overflows. The same seed therefore
 * produces the same value on every replay, which is what lets the daily test
 * isolate elapsed time as the sole tiebreak.
 */
function tilechainEndlessInputs(seed: number): TilechainInput[] {
  const mode = tilechainMeta.modes.find((candidate) => candidate.id === "endless")!
  let state = tilechainCore.create(seed, mode)
  const inputs: TilechainInput[] = []

  while (tilechainCore.phase(state) === "playing" && inputs.length < 200) {
    let bestCol = -1
    let bestGain = Number.NEGATIVE_INFINITY

    for (let col = 0; col < COLS; col += 1) {
      if (state.board[0]![col] !== null) continue
      const next = tilechainCore.step(state, [{ type: "drop", col }], 0)
      const gain = next.chainPoints - state.chainPoints
      if (gain > bestGain) {
        bestGain = gain
        bestCol = col
      }
    }

    if (bestCol < 0) break
    const input: TilechainInput = { type: "drop", col: bestCol }
    inputs.push(input)
    state = tilechainCore.step(state, [input], 0)
  }

  return inputs
}

describe("daily challenge", () => {
  it("uses one fixed seed and rejects a fourth attempt", async () => {
    const info = await dailyInfo(base, "daily-attempts")
    expect(info.attemptsLeft).toBe(3)

    const seeds: number[] = []
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      const response = await dailyStart(base, info.challengeId, "daily-attempts")
      expect(response.status).toBe(201)
      const body = (await response.json()) as { seed: number; attemptsLeft: number }
      seeds.push(body.seed)
      expect(body.attemptsLeft).toBe(3 - attempt)
    }

    expect(new Set(seeds)).toEqual(new Set([info.seed]))

    const fourth = await dailyStart(base, info.challengeId, "daily-attempts")
    expect(fourth.status).toBe(429)
    const after = await dailyInfo(base, "daily-attempts")
    expect(after.attemptsLeft).toBe(0)
  })

  it("keeps the best of three on a separate daily board", async () => {
    const { server: local, base: root } = await dailyServer("light-cycles:solo")
    try {
      const info = await dailyInfo(root, "daily-best")
      expect(info.gameId).toBe("light-cycles")
      expect(info.modeId).toBe("solo")

      const entry = verifiers["light-cycles"]!
      const mode = entry.meta.modes.find((candidate) => candidate.id === "solo")!
      const played: Array<{ runId: string; value: number; replay: unknown }> = []

      for (const inputs of [
        [],
        [{ tick: 5, input: { player: 0 as const, turn: 1 as const } }],
      ]) {
        const response = await dailyStart(root, info.challengeId, "daily-best")
        expect(response.status).toBe(201)
        const started = (await response.json()) as { runId: string; seed: number }
        const result = playRealtime(entry.core, entry.meta, {
          seed: started.seed,
          mode,
          ticks: 4000,
          inputs,
        })
        played.push({ runId: started.runId, value: result.score.value, replay: result.replay })
      }

      played.sort((left, right) => right.value - left.value)
      for (const item of played) {
        const submitted = await submitReplay(root, item.runId, item.replay)
        expect(submitted.status).toBe(200)
        const body = (await submitted.json()) as { challengeId?: string }
        expect(body.challengeId).toBe(info.challengeId)
      }

      const board = (await fetch(
        `${root}/v1/challenges/${encodeURIComponent(info.challengeId)}/board`,
      ).then((response) => response.json())) as {
        entries: Array<{ playerId: string; score: { value: number } }>
      }

      expect(board.entries).toHaveLength(1)
      expect(board.entries[0]?.playerId).toBe("daily-best")
      expect(board.entries[0]?.score.value).toBe(played[0]!.value)

      const allTime = (await fetch(`${root}/v1/boards/light-cycles/solo`).then((response) =>
        response.json(),
      )) as { entries: unknown[] }
      expect(allTime.entries).toHaveLength(0)

      const after = await dailyInfo(root, "daily-best")
      expect(after.attemptsLeft).toBe(1)
    } finally {
      await local.close()
    }
  })

  it("requires the daily Minesweeper anchor as the first input", async () => {    const { server: local, base: root } = await dailyServer("mineflag:beginner")
    try {
      const info = await dailyInfo(root, "daily-anchor")
      expect(info.challengeId).toBe(`mineflag:beginner:daily:${FIXED_DATE}`)
      expect(info.anchor).toEqual({ type: "reveal", x: 4, y: 4 })

      const entry = verifiers["mineflag"]!
      const mode = entry.meta.modes.find((candidate) => candidate.id === "beginner")!
      const response = await dailyStart(root, info.challengeId, "daily-anchor")
      expect(response.status).toBe(201)
      const started = (await response.json()) as { runId: string; seed: number }

      const offAnchor = playTurn(entry.core, entry.meta, {
        seed: started.seed,
        mode,
        inputs: [{ type: "reveal", x: 0, y: 0 }],
      })
      const rejected = await submitReplay(root, started.runId, offAnchor.replay)
      expect(rejected.status).toBe(422)
      expect(((await rejected.json()) as { reason: string }).reason).toContain("anchor")

      // Reveal every safe cell from the anchor so the replay is a complete win.
      const anchor = info.anchor as { type: "reveal"; x: number; y: number }
      let probe = entry.core.step(
        entry.core.create(started.seed, mode),
        [anchor],
        0,
      ) as {
        width: number
        height: number
        cells: Array<{ mine: boolean; revealed: boolean }>
      }
      const inputs: Array<{ type: "reveal"; x: number; y: number }> = [anchor]
      for (let index = 0; index < probe.width * probe.height; index += 1) {
        if (entry.core.phase(probe) !== "playing") break
        const cell = probe.cells[index]
        if (!cell || cell.mine || cell.revealed) continue
        const input: { type: "reveal"; x: number; y: number } = {
          type: "reveal",
          x: index % probe.width,
          y: Math.floor(index / probe.width),
        }
        inputs.push(input)
        probe = entry.core.step(probe, [input], 0) as typeof probe
      }

      const onAnchor = playTurn(entry.core, entry.meta, {
        seed: started.seed,
        mode,
        inputs,
      })
      const accepted = await submitReplay(root, started.runId, onAnchor.replay)
      expect(accepted.status).toBe(200)
      const acceptedBody = (await accepted.json()) as {
        ok: boolean
        score: {
          ranked: boolean
          won: boolean
          value: number
          detail?: Record<string, number | string | boolean>
        }
      }
      expect(acceptedBody.ok).toBe(true)
      expect(acceptedBody.score.won).toBe(true)
      expect(acceptedBody.score.ranked).toBe(true)

      const moves = onAnchor.replay.inputs.length
      const detail = acceptedBody.score.detail ?? {}
      expect(detail.moves).toBe(moves)
      expect(detail.attempt).toBe(1)
      expect(typeof detail.elapsedMs).toBe("number")
      const expectedRankKey = [
        String(moves).padStart(6, "0"),
        String(detail.elapsedMs).padStart(10, "0"),
      ].join("|")
      expect(detail.rankKey).toBe(expectedRankKey)
      expect(acceptedBody.score.value).toBe(moves)

      const board = (await fetch(
        `${root}/v1/challenges/${encodeURIComponent(info.challengeId)}/board`,
      ).then((response) => response.json())) as {
        entries: Array<{ playerId: string; score: { value: number }; rankKey?: string }>
      }
      expect(board.entries).toHaveLength(1)
      expect(board.entries[0]?.playerId).toBe("daily-anchor")
      expect(board.entries[0]?.score.value).toBe(moves)
      expect(board.entries[0]?.rankKey).toBe(expectedRankKey)
    } finally {
      await local.close()
    }
  })

  it("rejects an unranked Mineflag loss and leaves the board empty", async () => {
    const run = await startRun("mineflag", "beginner", "unranked-loss")
    const entry = verifiers["mineflag"]!
    const mode = entry.meta.modes.find((candidate) => candidate.id === "beginner")!
    const first = { type: "reveal", x: 0, y: 0 }
    const state = entry.core.step(entry.core.create(run.seed, mode), [first], 0) as {
      width: number
      cells: Array<{ mine: boolean }>
    }
    const mine = state.cells.findIndex((cell) => cell.mine)
    expect(mine).toBeGreaterThanOrEqual(0)
    const second = {
      type: "reveal",
      x: mine % state.width,
      y: Math.floor(mine / state.width),
    }
    const result = playTurn(entry.core, entry.meta, {
      seed: run.seed,
      mode,
      inputs: [first, second],
    })
    expect(result.state.phase).toBe("lost")

    const response = await submitReplay(base, run.runId, result.replay)
    expect(response.status).toBe(422)
    const body = (await response.json()) as {
      ok: boolean
      score: { ranked: boolean }
    }
    expect(body.ok).toBe(false)
    expect(body.score.ranked).toBe(false)

    const mineBest = (await fetch(
      `${base}/v1/boards/mineflag/beginner/player/unranked-loss`,
    ).then((response) => response.json())) as { entry?: unknown }
    expect(mineBest.entry).toBeUndefined()
  })

  it("keeps all-time Mineflag on moves with no server-time rank key", async () => {
    const run = await startRun("mineflag", "beginner", "mineflag-all-time")
    const entry = verifiers["mineflag"]!
    const mode = entry.meta.modes.find((candidate) => candidate.id === "beginner")!

    const first = { type: "reveal" as const, x: 0, y: 0 }
    let probe = entry.core.step(entry.core.create(run.seed, mode), [first], 0) as {
      width: number
      height: number
      cells: Array<{ mine: boolean; revealed: boolean }>
    }
    const inputs: Array<{ type: "reveal"; x: number; y: number }> = [first]
    for (let index = 0; index < probe.width * probe.height; index += 1) {
      if (entry.core.phase(probe) !== "playing") break
      const cell = probe.cells[index]
      if (!cell || cell.mine || cell.revealed) continue
      const input: { type: "reveal"; x: number; y: number } = {
        type: "reveal",
        x: index % probe.width,
        y: Math.floor(index / probe.width),
      }
      inputs.push(input)
      probe = entry.core.step(probe, [input], 0) as typeof probe
    }

    const played = playTurn(entry.core, entry.meta, { seed: run.seed, mode, inputs })
    expect(played.state.phase).toBe("won")

    const submitted = await submitReplay(base, run.runId, played.replay)
    expect(submitted.status).toBe(200)
    const body = (await submitted.json()) as {
      ok: boolean
      score: {
        value: number
        type: string
        won: boolean
        ranked: boolean
        detail?: Record<string, number | string | boolean>
      }
    }
    expect(body.ok).toBe(true)
    expect(body.score.won).toBe(true)
    expect(body.score.ranked).toBe(true)
    expect(body.score.type).toBe("lower")
    expect(body.score.value).toBe(played.replay.inputs.length)

    const detail = body.score.detail ?? {}
    expect(detail.moves).toBe(played.replay.inputs.length)
    expect(detail.rankKey).toBeUndefined()
    expect(detail.elapsedMs).toBeUndefined()

    const board = (await fetch(`${base}/v1/boards/mineflag/beginner`).then((response) =>
      response.json(),
    )) as {
      entries: Array<{ playerId: string; score: { value: number }; rankKey?: string }>
    }
    const row = board.entries.find((item) => item.playerId === "mineflag-all-time")
    expect(row?.score.value).toBe(played.replay.inputs.length)
    expect(row?.rankKey).toBeUndefined()
  })

  it("rejects a daily submission after the UTC date rolls over", async () => {
    let now = FIXED_NOW
    const local = createArcadeServer({
      daily: { secret: "test-secret", featured: "light-cycles:solo", now: () => now },
    })
    const port = await local.listen(0)
    const root = `http://127.0.0.1:${port}`
    try {
      const info = await dailyInfo(root, "rollover")
      const response = await dailyStart(root, info.challengeId, "rollover")
      expect(response.status).toBe(201)
      const started = (await response.json()) as { runId: string; seed: number }

      const entry = verifiers["light-cycles"]!
      const result = playRealtime(entry.core, entry.meta, {
        seed: started.seed,
        mode: entry.meta.modes[0]!,
        ticks: 4000,
        inputs: [],
      })

      now += 24 * 60 * 60 * 1000
      const submit = await submitReplay(root, started.runId, result.replay)
      expect(submit.status).toBe(410)
    } finally {
      await local.close()
    }
  })

  it("rejects run creation for unranked modes (duel)", async () => {
    const response = await fetch(`${base}/v1/runs`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ gameId: "light-cycles", modeId: "duel", playerId: "tester-duel" }),
    })
    expect(response.status).toBe(400)
    const body = (await response.json()) as { error: string }
    expect(body.error).toContain("mode is not eligible for ranked runs")
  })

  it("rejects oversized input arrays and malformed input shapes with 422", async () => {
    const run = await startRun("light-cycles", "solo", "malformed-tester")
    const entry = verifiers["light-cycles"]!
    const validResult = playRealtime(entry.core, entry.meta, {
      seed: run.seed,
      mode: entry.meta.modes[0]!,
      ticks: 4000,
      inputs: [],
    })

    // Oversized inputs array (> 10,000 inputs) within body limit
    const oversizedReplay = {
      ...validResult.replay,
      inputs: Array.from({ length: 10_001 }, () => ({
        tick: 0,
        input: 0,
      })),
    }
    const oversizedRes = await submitReplay(base, run.runId, oversizedReplay)
    expect(oversizedRes.status).toBe(422)

    // Tick batch with more than 8 inputs in realtime game
    const excessiveTickReplay = {
      ...validResult.replay,
      inputs: Array.from({ length: 9 }, () => ({
        tick: 0,
        input: { player: 0, turn: 0 },
      })),
    }
    const excessiveTickRes = await submitReplay(base, run.runId, excessiveTickReplay)
    expect(excessiveTickRes.status).toBe(422)

    // Malformed input payloads (e.g. input is null or non-integer coordinates in mineflag)
    // assert 422, never 500
    const mineRun = await startRun("mineflag", "beginner", "malformed-mine-tester")
    const malformedMineRes = await submitReplay(base, mineRun.runId, {
      version: 1,
      gameId: "mineflag",
      gameVersion: "1.1.0",
      frameworkVersion: "0.1.0",
      kind: "turn",
      modeId: "beginner",
      seed: mineRun.seed,
      durationMs: 1000,
      inputs: [{ tick: 0, input: null }],
    })
    expect(malformedMineRes.status).toBe(422)
    expect(malformedMineRes.status).not.toBe(500)

    const nonIntegerMineRes = await submitReplay(base, mineRun.runId, {
      version: 1,
      gameId: "mineflag",
      gameVersion: "1.1.0",
      frameworkVersion: "0.1.0",
      kind: "turn",
      modeId: "beginner",
      seed: mineRun.seed,
      durationMs: 1000,
      inputs: [{ tick: 0, input: { type: "reveal", x: 1.5, y: 1.5 } }],
    })
    expect(nonIntegerMineRes.status).toBe(422)
    expect(nonIntegerMineRes.status).not.toBe(500)

    // In light-cycles, malformed turn 0.5 previously crashed nextCell with 500
    const cyclesMalformedRes = await submitReplay(base, run.runId, {
      ...validResult.replay,
      inputs: [{ tick: 0, input: { player: 0, turn: 0.5 } }],
    })
    // Either fails verification (state hash mismatch -> 422) or verifies (422/200), but never crashes with 500
    expect(cyclesMalformedRes.status).not.toBe(500)
  })

  it("omits wildcard CORS on mutating routes but keeps it on public GET", async () => {
    const getGames = await fetch(`${base}/v1/games`)
    expect(getGames.headers.get("access-control-allow-origin")).toBe("*")

    const postRun = await fetch(`${base}/v1/runs`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ gameId: "light-cycles", modeId: "solo", playerId: "cors-tester" }),
    })
    expect(postRun.headers.get("access-control-allow-origin")).toBeNull()
  })

  it("denormalizes displayName onto BoardEntry", async () => {
    const run = await startRun("light-cycles", "solo", "display-tester")
    const entry = verifiers["light-cycles"]!
    const result = playRealtime(entry.core, entry.meta, {
      seed: run.seed,
      mode: entry.meta.modes[0]!,
      ticks: 4000,
      inputs: [],
    })

    const submit = await submitReplay(base, run.runId, result.replay)
    expect(submit.status).toBe(200)

    const board = (await fetch(`${base}/v1/boards/light-cycles/solo`).then((r) =>
      r.json(),
    )) as { entries: Array<{ playerId: string; displayName?: string }> }

    const userEntry = board.entries.find((e) => e.playerId === "display-tester")
    expect(userEntry).toBeDefined()
    expect(userEntry?.displayName).toBe("display-tester")
  })

  it("rejects unauthenticated requests trying to use an existing registered user's playerId", async () => {
    const store = new MemoryStore()
    const at = Date.now()
    await store.ensurePlayer("github:999", {
      playerId: "registered-uuid",
      providerId: "github:999",
      displayName: "Registered Octocat",
      createdAt: at,
      updatedAt: at,
    })
    const local = createArcadeServer({ store, requireAuth: false })
    const port = await local.listen(0)
    const root = `http://127.0.0.1:${port}`
    try {
      const res = await fetch(`${root}/v1/runs`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ gameId: "light-cycles", modeId: "solo", playerId: "registered-uuid" }),
      })
      expect(res.status).toBe(400)
      const body = (await res.json()) as { error: string }
      expect(body.error).toBe("invalid playerId")
    } finally {
      await local.close()
    }
  })

  it("enforces rate limits on run creation", async () => {
    const local = createArcadeServer({
      rateLimits: { runsPerMin: 2 },
    })
    const port = await local.listen(0)
    const root = `http://127.0.0.1:${port}`
    try {
      const makeRun = (id: string) =>
        fetch(`${root}/v1/runs`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ gameId: "light-cycles", modeId: "solo", playerId: id }),
        })

      const r1 = await makeRun("p1")
      expect(r1.status).toBe(201)
      const r2 = await makeRun("p2")
      expect(r2.status).toBe(201)
      const r3 = await makeRun("p3")
      expect(r3.status).toBe(429)
    } finally {
      await local.close()
    }
  })

  it("enforces submit rate limits by IP before getRun and by player after auth", async () => {
    let getRunCalls = 0
    const store = new MemoryStore()
    const originalGetRun = store.getRun.bind(store)
    store.getRun = async (id: string) => {
      getRunCalls += 1
      return originalGetRun(id)
    }

    const local = createArcadeServer({
      store,
      rateLimits: { submitsPerMin: 2 },
    })
    const port = await local.listen(0)
    const root = `http://127.0.0.1:${port}`
    try {
      // 1. Submit IP rate-limit triggers before store.getRun
      const submitBogus = () =>
        fetch(`${root}/v1/runs/bogus-run-id/submit`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ replay: {} }),
        })

      const res1 = await submitBogus()
      expect(res1.status).toBe(404)
      expect(getRunCalls).toBe(1)

      const res2 = await submitBogus()
      expect(res2.status).toBe(404)
      expect(getRunCalls).toBe(2)

      const res3 = await submitBogus()
      expect(res3.status).toBe(429)
      // getRunCalls must NOT increase because allowSubmitIp rejected the request before store.getRun
      expect(getRunCalls).toBe(2)
    } finally {
      await local.close()
    }
  })

  it("exposes a verified best as an unranked ghost", async () => {
    const run = await startRun("light-cycles", "solo", "ghost-player")
    const entry = verifiers["light-cycles"]!
    const result = playRealtime(entry.core, entry.meta, {
      seed: run.seed,
      mode: entry.meta.modes[0]!,
      ticks: 4000,
      inputs: [],
    })

    await fetch(`${base}/v1/runs/${run.runId}/submit`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ replay: result.replay }),
    })

    const board = (await fetch(`${base}/v1/boards/light-cycles/solo`).then((response) =>
      response.json(),
    )) as { entries: Array<{ playerId: string; ghostId?: string }> }
    const mine = board.entries.find((item) => item.playerId === "ghost-player")
    expect(mine?.ghostId).toBe(run.runId)

    const ghost = (await fetch(`${base}/v1/runs/${run.runId}/ghost`).then((response) =>
      response.json(),
    )) as { ghostId: string; gameId: string; modeId: string; seed: number }
    expect(ghost.ghostId).toBe(run.runId)
    expect(ghost.gameId).toBe("light-cycles")
    expect(ghost.modeId).toBe("solo")
    expect(ghost.seed).toBe(run.seed)

    const missing = await fetch(`${base}/v1/runs/000000000000000000000000/ghost`)
    expect(missing.status).toBe(404)

    const invalid = await fetch(`${base}/v1/runs/not-a-run-id/ghost`)
    expect(invalid.status).toBe(400)
  })

  it("answers OPTIONS preflight with allowed auth/player headers and omits CORS on POST errors", async () => {
    const preflight = await fetch(`${base}/v1/me`, { method: "OPTIONS" })
    expect(preflight.status).toBe(204)
    expect(preflight.headers.get("access-control-allow-origin")).toBe("*")
    expect(preflight.headers.get("access-control-allow-methods")).toBe("GET, OPTIONS")
    const allowHeaders = preflight.headers.get("access-control-allow-headers") ?? ""
    expect(allowHeaders).toContain("content-type")
    expect(allowHeaders).toContain("x-arcade-player")
    expect(allowHeaders).toContain("authorization")

    const unauthPatch = await fetch(`${base}/v1/me`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ displayName: "tester" }),
    })
    expect(unauthPatch.status).toBe(401)
    expect(unauthPatch.headers.get("access-control-allow-origin")).toBeNull()
    expect(unauthPatch.headers.get("access-control-allow-headers")).toBeNull()
    expect(unauthPatch.headers.get("access-control-allow-methods")).toBeNull()
  })

  it("returns 400 invalid JSON body for malformed JSON without wildcard CORS", async () => {
    const res = await fetch(`${base}/v1/runs`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{not valid json",
    })
    expect(res.status).toBe(400)
    expect(res.headers.get("access-control-allow-origin")).toBeNull()
    const body = (await res.json()) as { error: string }
    expect(body).toEqual({ error: "invalid JSON body" })
  })

  it("sanitizes unhandled 500 errors instead of leaking internal error messages", async () => {
    const failingStore = new MemoryStore()
    failingStore.top = async () => {
      throw new Error("secret firestore connection string leaked")
    }
    const failingServer = createArcadeServer({ store: failingStore })
    const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => undefined)
    try {
      const port = await failingServer.listen(0)
      const res = await fetch(`http://127.0.0.1:${port}/v1/boards/light-cycles/solo`)
      expect(res.status).toBe(500)
      expect(res.headers.get("access-control-allow-origin")).toBeNull()
      const body = (await res.json()) as { error: string }
      expect(body).toEqual({ error: "internal server error" })
      expect(consoleSpy).toHaveBeenCalled()
    } finally {
      consoleSpy.mockRestore()
      await failingServer.close()
    }
  })

  it("ranks nonogram runs by complexity, precision, and server elapsed time", async () => {
    let now = Date.UTC(2026, 10, 19, 12, 0, 0)
    const nowSpy = vi.spyOn(Date, "now").mockImplementation(() => now)
    const local = createArcadeServer({
      daily: { secret: "test-secret", featured: "nonogram:easy", now: () => now },
    })
    const port = await local.listen(0)
    const root = `http://127.0.0.1:${port}`

    const start = async (playerId: string) => {
      const res = await fetch(`${root}/v1/runs`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ gameId: "nonogram", modeId: "easy", playerId }),
      })
      expect(res.status).toBe(201)
      return (await res.json()) as { runId: string; seed: number }
    }

    const entry = verifiers["nonogram"]!
    const easyMode = entry.meta.modes.find((candidate) => candidate.id === "easy")!

    const buildInputs = (seed: number, failFirstCheck: boolean) => {
      const state = entry.core.create(seed, easyMode) as {
        width: number
        solution: readonly number[]
      }
      const inputs: Array<
        { type: "set"; x: number; y: number; mark: 1 } | { type: "check" }
      > = []
      if (failFirstCheck) inputs.push({ type: "check" })
      for (let index = 0; index < state.solution.length; index += 1) {
        if (state.solution[index] !== 1) continue
        inputs.push({
          type: "set",
          x: index % state.width,
          y: Math.floor(index / state.width),
          mark: 1,
        })
      }
      inputs.push({ type: "check" })
      return inputs
    }

    const expectedFor = (seed: number, failFirstCheck: boolean, elapsedMs: number) => {
      const state = entry.core.create(seed, easyMode) as { complexity: number }
      const baseScore =
        state.complexity - (failFirstCheck ? failedCheckPenaltyFor("easy") : 0)
      // The value is replay-derived only; elapsed time is a rank-key tiebreak.
      const value = Math.min(entry.meta.score.max, baseScore)
      const penalty = Math.max(0, entry.meta.score.max - value)
      const rankKey = `${String(penalty).padStart(6, "0")}|${String(elapsedMs).padStart(10, "0")}`
      return { baseScore, value, rankKey }
    }

    try {
      // All-time board: ignores spoofed client durationMs (0ms) and computes from server time.
      const r1 = await start("all-one")
      const r2 = await start("all-two")
      now += 15_000
      const s1 = await submitReplay(
        root,
        r1.runId,
        playTurn(entry.core, entry.meta, {
          seed: r1.seed,
          mode: easyMode,
          inputs: buildInputs(r1.seed, false),
          durationMs: 0,
        }).replay,
      )
      expect(s1.status).toBe(200)
      const b1 = (await s1.json()) as {
        score: { value: number; detail?: Record<string, unknown> }
      }
      const exp1 = expectedFor(r1.seed, false, 15_000)
      expect(b1.score.value).toBe(exp1.value)
      expect(b1.score.detail?.baseScore).toBe(exp1.baseScore)
      expect(b1.score.detail?.elapsedMs).toBe(15_000)
      expect(b1.score.detail?.rankKey).toBe(exp1.rankKey)

      now += 25_000
      const s2 = await submitReplay(
        root,
        r2.runId,
        playTurn(entry.core, entry.meta, {
          seed: r2.seed,
          mode: easyMode,
          inputs: buildInputs(r2.seed, true),
          durationMs: 0,
        }).replay,
      )
      expect(s2.status).toBe(200)
      const b2 = (await s2.json()) as {
        score: { value: number; detail?: Record<string, unknown> }
      }
      const exp2 = expectedFor(r2.seed, true, 40_000)
      expect(b2.score.value).toBe(exp2.value)
      expect(b2.score.detail?.rankKey).toBe(exp2.rankKey)

      const allBoard = (await fetch(`${root}/v1/boards/nonogram/easy`).then((res) =>
        res.json(),
      )) as {
        entries: Array<{ playerId: string; score: { value: number }; rankKey?: string }>
      }
      expect(allBoard.entries).toHaveLength(2)
      const sorted = [...allBoard.entries].sort((a, b) =>
        (a.rankKey ?? "").localeCompare(b.rankKey ?? ""),
      )
      expect(allBoard.entries.map((item) => item.playerId)).toEqual(
        sorted.map((item) => item.playerId),
      )

      const topId = allBoard.entries[0]!.playerId
      const topRank = (await fetch(
        `${root}/v1/boards/nonogram/easy/player/${topId}`,
      ).then((res) => res.json())) as { rank?: number }
      expect(topRank.rank).toBe(1)

      // Daily board: shared seed guarantees deterministic ordering across runs.
      const info = await dailyInfo(root)
      const fastMissRun = await dailyStart(root, info.challengeId, "fast-miss").then((r) =>
        r.json(),
      ) as { runId: string; seed: number }
      const slowCleanRun = await dailyStart(root, info.challengeId, "slow-clean").then((r) =>
        r.json(),
      ) as { runId: string; seed: number }
      const fastCleanRun = await dailyStart(root, info.challengeId, "fast-clean").then((r) =>
        r.json(),
      ) as { runId: string; seed: number }

      now += 5_000
      await submitReplay(
        root,
        fastMissRun.runId,
        playTurn(entry.core, entry.meta, {
          seed: fastMissRun.seed,
          mode: easyMode,
          inputs: buildInputs(fastMissRun.seed, true),
        }).replay,
      )

      now += 5_000
      await submitReplay(
        root,
        fastCleanRun.runId,
        playTurn(entry.core, entry.meta, {
          seed: fastCleanRun.seed,
          mode: easyMode,
          inputs: buildInputs(fastCleanRun.seed, false),
        }).replay,
      )

      now += 60_000
      await submitReplay(
        root,
        slowCleanRun.runId,
        playTurn(entry.core, entry.meta, {
          seed: slowCleanRun.seed,
          mode: easyMode,
          inputs: buildInputs(slowCleanRun.seed, false),
        }).replay,
      )

      const dailyBoard = (await fetch(
        `${root}/v1/challenges/${encodeURIComponent(info.challengeId)}/board`,
      ).then((res) => res.json())) as {
        entries: Array<{ playerId: string; score: { value: number } }>
      }
      expect(dailyBoard.entries.map((item) => item.playerId)).toEqual([
        "fast-clean",
        "slow-clean",
        "fast-miss",
      ])

      // A faster clean attempt replaces slow-clean's daily best and moves to #1.
      const rematch = (await dailyStart(root, info.challengeId, "slow-clean").then((r) =>
        r.json(),
      )) as { runId: string; seed: number }
      now += 4_000
      const rematchRes = await submitReplay(
        root,
        rematch.runId,
        playTurn(entry.core, entry.meta, {
          seed: rematch.seed,
          mode: easyMode,
          inputs: buildInputs(rematch.seed, false),
        }).replay,
      )
      const rematchBody = (await rematchRes.json()) as {
        rank: number
        best?: { detail?: Record<string, unknown> }
      }
      expect(rematchBody.rank).toBe(1)
      expect(rematchBody.best?.detail?.elapsedMs).toBe(4_000)

      // A slower attempt does not overwrite slow-clean's 4s personal best.
      const slowerRun = (await dailyStart(root, info.challengeId, "slow-clean").then((r) =>
        r.json(),
      )) as { runId: string; seed: number }
      now += 20_000
      const slowerRes = await submitReplay(
        root,
        slowerRun.runId,
        playTurn(entry.core, entry.meta, {
          seed: slowerRun.seed,
          mode: easyMode,
          inputs: buildInputs(slowerRun.seed, false),
        }).replay,
      )
      const slowerBody = (await slowerRes.json()) as {
        rank: number
        best?: { detail?: Record<string, unknown> }
      }
      expect(slowerBody.rank).toBe(1)
      expect(slowerBody.best?.detail?.elapsedMs).toBe(4_000)
    } finally {
      nowSpy.mockRestore()
      await local.close()
    }
  })

  it("ranks tilechain submissions with the elapsed-time tiebreak", async () => {
    let now = Date.UTC(2026, 10, 8, 12, 0, 0)
    const nowSpy = vi.spyOn(Date, "now").mockImplementation(() => now)
    const local = createArcadeServer({
      daily: { secret: "test-secret", featured: "tilechain:endless", now: () => now },
    })
    const port = await local.listen(0)
    const root = `http://127.0.0.1:${port}`

    try {
      const info = await dailyInfo(root)
      expect(info.gameId).toBe("tilechain")
      expect(info.modeId).toBe("endless")

      const entry = verifiers["tilechain"]!
      const mode = entry.meta.modes.find((candidate) => candidate.id === "endless")!
      const inputs = tilechainEndlessInputs(info.seed)
      const played = playTurn(entry.core, entry.meta, {
        seed: info.seed,
        mode,
        inputs,
        durationMs: 0,
      })

      // Endless only ends on a loss, and a scored loss still ranks.
      expect(played.state.phase).toBe("lost")
      expect(played.score.won).toBe(false)
      expect(played.score.ranked).toBe(true)
      expect(played.score.value).toBeGreaterThan(0)

      const fast = (await dailyStart(root, info.challengeId, "tilechain-fast").then((res) =>
        res.json(),
      )) as { runId: string; seed: number }
      const slow = (await dailyStart(root, info.challengeId, "tilechain-slow").then((res) =>
        res.json(),
      )) as { runId: string; seed: number }
      expect(fast.seed).toBe(info.seed)
      expect(slow.seed).toBe(info.seed)

      const penalty = Math.max(0, entry.meta.score.max - played.score.value)
      const keyFor = (elapsedMs: number) =>
        `${String(penalty).padStart(6, "0")}|${String(elapsedMs).padStart(10, "0")}`

      now += 5_000
      const fastRes = await submitReplay(root, fast.runId, played.replay)
      expect(fastRes.status).toBe(200)
      const fastBody = (await fastRes.json()) as {
        ok: boolean
        rank: number
        score: {
          value: number
          won: boolean
          ranked: boolean
          detail?: Record<string, number | string | boolean>
        }
      }
      expect(fastBody.ok).toBe(true)
      expect(fastBody.rank).toBe(1)
      expect(fastBody.score.value).toBe(played.score.value)
      expect(fastBody.score.won).toBe(false)
      expect(fastBody.score.ranked).toBe(true)
      expect(fastBody.score.detail?.elapsedMs).toBe(5_000)
      expect(fastBody.score.detail?.rankKey).toBe(keyFor(5_000))

      now += 10_000
      const slowRes = await submitReplay(root, slow.runId, played.replay)
      expect(slowRes.status).toBe(200)
      const slowBody = (await slowRes.json()) as {
        ok: boolean
        rank: number
        score: {
          value: number
          detail?: Record<string, number | string | boolean>
        }
      }
      expect(slowBody.ok).toBe(true)
      expect(slowBody.rank).toBe(2)
      expect(slowBody.score.value).toBe(played.score.value)
      expect(slowBody.score.detail?.elapsedMs).toBe(15_000)
      expect(slowBody.score.detail?.rankKey).toBe(keyFor(15_000))

      // Equal replay-derived value, so the smaller elapsed time wins the board.
      const board = (await fetch(
        `${root}/v1/challenges/${encodeURIComponent(info.challengeId)}/board`,
      ).then((res) => res.json())) as {
        entries: Array<{ playerId: string; score: { value: number }; rankKey?: string }>
      }
      expect(board.entries.map((item) => item.playerId)).toEqual([
        "tilechain-fast",
        "tilechain-slow",
      ])
      expect(board.entries.map((item) => item.rankKey)).toEqual([
        keyFor(5_000),
        keyFor(15_000),
      ])
      expect(board.entries.every((item) => item.score.value === played.score.value)).toBe(true)
    } finally {
      nowSpy.mockRestore()
      await local.close()
    }
  })

  it("ranks router submissions by score with the elapsed-time tiebreak", async () => {
    let now = Date.UTC(2026, 10, 20, 12, 0, 0)
    const nowSpy = vi.spyOn(Date, "now").mockImplementation(() => now)
    const local = createArcadeServer({
      daily: { secret: "test-secret", featured: "router:easy", now: () => now },
    })
    const port = await local.listen(0)
    const root = `http://127.0.0.1:${port}`

    try {
      const entry = verifiers["router"]!
      const mode = entry.meta.modes.find((candidate) => candidate.id === "easy")!
      const info = await dailyInfo(root)

      const routerInputs = (seed: number): RouterInput[] => {
        const generated = generateRouterBoard(seed, mode)
        const inputs: RouterInput[] = []
        for (let index = 0; index < generated.initialMasks.length; index += 1) {
          const solved = generated.solvedMasks[index]!
          const initial = generated.initialMasks[index]!
          const period = routerPeriodOf(solved)
          if (period === 1) continue
          const offset = [0, 1, 2, 3].find(
            (steps) => rotateRouterMask(solved, steps) === initial,
          )!
          const dirs: ReadonlyArray<1 | -1> =
            offset === 0 ? [] : offset === 1 ? [-1] : offset === 2 ? [1, 1] : [1]
          for (const dir of dirs) {
            inputs.push({
              type: "rotate",
              x: index % generated.width,
              y: Math.floor(index / generated.width),
              dir,
            })
          }
        }
        return inputs
      }

      const fastRun = (await dailyStart(root, info.challengeId, "router-fast").then((res) =>
        res.json(),
      )) as { runId: string; seed: number }
      const slowRun = (await dailyStart(root, info.challengeId, "router-slow").then((res) =>
        res.json(),
      )) as { runId: string; seed: number }
      const played = playTurn(entry.core, entry.meta, {
        seed: info.seed,
        mode,
        inputs: routerInputs(info.seed),
        durationMs: 0,
      })

      expect(played.state.phase).toBe("won")
      const expectedScore = 1500 + played.state.par * 100
      expect(played.score.value).toBe(expectedScore)

      const penalty = Math.max(0, entry.meta.score.max - played.score.value)
      const keyFor = (elapsedMs: number) =>
        `${String(penalty).padStart(6, "0")}|${String(elapsedMs).padStart(10, "0")}`

      now += 5_000
      const fastRes = await submitReplay(root, fastRun.runId, played.replay)
      expect(fastRes.status).toBe(200)
      const fastBody = (await fastRes.json()) as {
        ok: boolean
        rank: number
        score: { value: number; detail?: Record<string, number | string | boolean> }
      }
      expect(fastBody.ok).toBe(true)
      expect(fastBody.rank).toBe(1)
      expect(fastBody.score.value).toBe(expectedScore)
      expect(fastBody.score.detail?.elapsedMs).toBe(5_000)
      expect(fastBody.score.detail?.rankKey).toBe(keyFor(5_000))

      now += 10_000
      const slowRes = await submitReplay(root, slowRun.runId, played.replay)
      expect(slowRes.status).toBe(200)
      const slowBody = (await slowRes.json()) as {
        ok: boolean
        rank: number
        score: { value: number; detail?: Record<string, number | string | boolean> }
      }
      expect(slowBody.ok).toBe(true)
      expect(slowBody.rank).toBe(2)
      expect(slowBody.score.value).toBe(expectedScore)
      expect(slowBody.score.detail?.elapsedMs).toBe(15_000)
      expect(slowBody.score.detail?.rankKey).toBe(keyFor(15_000))

      const board = (await fetch(
        `${root}/v1/challenges/${encodeURIComponent(info.challengeId)}/board`,
      ).then((res) => res.json())) as {
        entries: Array<{ playerId: string; score: { value: number }; rankKey?: string }>
      }
      expect(board.entries.map((item) => item.playerId)).toEqual(["router-fast", "router-slow"])
      expect(board.entries.map((item) => item.rankKey)).toEqual([
        keyFor(5_000),
        keyFor(15_000),
      ])
      expect(board.entries.every((item) => item.score.value === expectedScore)).toBe(true)
    } finally {
      nowSpy.mockRestore()
      await local.close()
    }
  })

  it("ranks crates submissions with the elapsed-time tiebreak", async () => {
    let now = Date.UTC(2026, 10, 8, 12, 0, 0)
    const nowSpy = vi.spyOn(Date, "now").mockImplementation(() => now)
    const local = createArcadeServer({
      daily: { secret: "test-secret", featured: "crates:easy", now: () => now },
    })
    const port = await local.listen(0)
    const root = `http://127.0.0.1:${port}`

    try {
      const info = await dailyInfo(root)
      expect(info.gameId).toBe("crates")
      expect(info.modeId).toBe("easy")

      const entry = verifiers["crates"]!
      const mode = entry.meta.modes.find((candidate) => candidate.id === "easy")!
      const rooms = Array.from({ length: EASY_ROOMS }, (_, idx) =>
        generateCratesBoard(cratesRoomSeed(info.seed, idx + 1), "easy"),
      )
      const totalPar = rooms.reduce((sum, room) => sum + room.par, 0)
      const played = playTurn(entry.core, entry.meta, {
        seed: info.seed,
        mode,
        inputs: rooms.flatMap((room) => room.optimalSolution),
        durationMs: 0,
      })

      expect(played.state.phase).toBe("won")
      expect(played.state.movesUsed).toBe(totalPar)
      expect(played.score.won).toBe(true)
      expect(played.score.ranked).toBe(true)
      const expectedScore = rooms.reduce(
        (sum, room, idx) => sum + cratesRoomCeiling("easy", idx + 1, room.par),
        0,
      )
      expect(played.score.value).toBe(expectedScore)

      const fast = (await dailyStart(root, info.challengeId, "crates-fast").then((res) =>
        res.json(),
      )) as { runId: string; seed: number }
      const slow = (await dailyStart(root, info.challengeId, "crates-slow").then((res) =>
        res.json(),
      )) as { runId: string; seed: number }
      expect(fast.seed).toBe(info.seed)
      expect(slow.seed).toBe(info.seed)

      const penalty = Math.max(0, entry.meta.score.max - played.score.value)
      const keyFor = (elapsedMs: number) =>
        `${String(penalty).padStart(6, "0")}|${String(elapsedMs).padStart(10, "0")}`

      now += 5_000
      const fastRes = await submitReplay(root, fast.runId, played.replay)
      expect(fastRes.status).toBe(200)
      const fastBody = (await fastRes.json()) as {
        ok: boolean
        rank: number
        score: { value: number; won: boolean; ranked: boolean; detail?: Record<string, unknown> }
      }
      expect(fastBody.ok).toBe(true)
      expect(fastBody.rank).toBe(1)
      expect(fastBody.score.value).toBe(played.score.value)
      expect(fastBody.score.won).toBe(true)
      expect(fastBody.score.ranked).toBe(true)
      expect(fastBody.score.detail?.elapsedMs).toBe(5_000)
      expect(fastBody.score.detail?.rankKey).toBe(keyFor(5_000))

      now += 10_000
      const slowRes = await submitReplay(root, slow.runId, played.replay)
      expect(slowRes.status).toBe(200)
      const slowBody = (await slowRes.json()) as {
        ok: boolean
        rank: number
        score: { value: number; detail?: Record<string, unknown> }
      }
      expect(slowBody.ok).toBe(true)
      expect(slowBody.rank).toBe(2)
      expect(slowBody.score.value).toBe(played.score.value)
      expect(slowBody.score.detail?.elapsedMs).toBe(15_000)
      expect(slowBody.score.detail?.rankKey).toBe(keyFor(15_000))

      // Equal replay-derived value, so the smaller elapsed time wins the board.
      const boardResult = (await fetch(
        `${root}/v1/challenges/${encodeURIComponent(info.challengeId)}/board`,
      ).then((res) => res.json())) as {
        entries: Array<{ playerId: string; score: { value: number }; rankKey?: string }>
      }
      expect(boardResult.entries.map((item) => item.playerId)).toEqual([
        "crates-fast",
        "crates-slow",
      ])
      expect(boardResult.entries.map((item) => item.rankKey)).toEqual([
        keyFor(5_000),
        keyFor(15_000),
      ])
      expect(boardResult.entries.every((item) => item.score.value === played.score.value)).toBe(true)
    } finally {
      nowSpy.mockRestore()
      await local.close()
    }
  })

  it("ranks lockstep daily boards by score instead of rankKey", async () => {
    const store = new MemoryStore()
    const topSpy = vi.spyOn(store, "top")
    const rankSpy = vi.spyOn(store, "rank")
    const local = createArcadeServer({
      store,
      daily: { secret: "test-secret", featured: "lockstep:skirmish", now: () => FIXED_NOW },
    })
    const port = await local.listen(0)
    const root = `http://127.0.0.1:${port}`

    try {
      const info = await dailyInfo(root)
      expect(info.gameId).toBe("lockstep")
      const entry = verifiers["lockstep"]!
      const mode = entry.meta.modes.find((candidate) => candidate.id === "skirmish")!

      const started = (await dailyStart(root, info.challengeId, "lockstep-daily").then((r) =>
        r.json(),
      )) as { runId: string; seed: number }
      const inputs = [
        ...greedySolve(started.seed, mode, 120),
        ...Array.from({ length: 60 }, () => ({ action: "wait" as const })),
      ]
      const result = playTurn(entry.core, entry.meta, {
        seed: started.seed,
        mode,
        inputs,
        durationMs: 20_000,
      })
      expect(result.score.ranked).toBe(true)

      const submitRes = await submitReplay(root, started.runId, result.replay)
      expect(submitRes.status).toBe(200)
      const submitBody = (await submitRes.json()) as { ok: boolean; rank?: number }
      expect(submitBody.ok).toBe(true)
      expect(submitBody.rank).toBe(1)

      const boardRes = await fetch(
        `${root}/v1/challenges/${encodeURIComponent(info.challengeId)}/board`,
      )
      expect(boardRes.status).toBe(200)
      const board = (await boardRes.json()) as {
        entries: Array<{ playerId: string; score: { value: number }; rankKey?: string }>
      }
      expect(board.entries).toHaveLength(1)
      expect(board.entries[0]?.playerId).toBe("lockstep-daily")
      expect(board.entries[0]?.score.value).toBe(result.score.value)
      expect(board.entries[0]?.rankKey).toBeUndefined()

      expect(rankSpy).toHaveBeenLastCalledWith(
        info.challengeId,
        "lockstep-daily",
        "higher",
        undefined,
        "score",
      )
      expect(topSpy).toHaveBeenLastCalledWith(info.challengeId, 50, "higher", "score")
    } finally {
      await local.close()
    }
  })

  it("seed runs on the daily seed do not affect daily attempts or daily board", async () => {
    const { server: local, base: root } = await dailyServer("light-cycles:solo")
    try {
      const info = await dailyInfo(root, "daily-isolated")
      expect(info.attemptsLeft).toBe(3)
      const entry = verifiers["light-cycles"]!
      const mode = entry.meta.modes.find((candidate) => candidate.id === "solo")!

      const dailyRes = await dailyStart(root, info.challengeId, "daily-isolated")
      expect(dailyRes.status).toBe(201)
      const dailyRun = (await dailyRes.json()) as { runId: string; seed: number; attemptsLeft: number }
      expect(dailyRun.attemptsLeft).toBe(2)
      const dailyResult = playRealtime(entry.core, entry.meta, {
        seed: dailyRun.seed,
        mode,
        ticks: 4000,
        inputs: [],
      })
      expect((await submitReplay(root, dailyRun.runId, dailyResult.replay)).status).toBe(200)

      const seedStart = await postRun(root, {
        gameId: "light-cycles",
        modeId: "solo",
        playerId: "daily-isolated",
        seed: info.seed,
      })
      expect(seedStart.status).toBe(201)
      const seedRun = (await seedStart.json()) as {
        runId: string
        seed: number
        seedKey: string
        ranked: boolean
      }
      expect(seedRun.ranked).toBe(true)
      expect(seedRun.seedKey).toBe(
        `light-cycles:solo:${entry.meta.version}:seed:${info.seed}`,
      )
      const seedResult = playRealtime(entry.core, entry.meta, {
        seed: seedRun.seed,
        mode,
        ticks: 4000,
        inputs: [{ tick: 5, input: { player: 0 as const, turn: 1 as const } }],
      })
      const seedSubmit = await submitReplay(root, seedRun.runId, seedResult.replay)
      expect(seedSubmit.status).toBe(200)
      expect(((await seedSubmit.json()) as { ranked: boolean }).ranked).toBe(true)

      const afterInfo = await dailyInfo(root, "daily-isolated")
      expect(afterInfo.attemptsLeft).toBe(2)
      const dailyBoard = (await fetch(
        `${root}/v1/challenges/${encodeURIComponent(info.challengeId)}/board`,
      ).then((response) => response.json())) as {
        entries: Array<{ playerId: string; ghostId?: string }>
      }
      expect(dailyBoard.entries).toHaveLength(1)
      expect(dailyBoard.entries[0]?.ghostId).toBe(dailyRun.runId)
      const seedBoard = (await fetch(
        `${root}/v1/boards/light-cycles/solo/seeds/${info.seed}`,
      ).then((response) => response.json())) as {
        entries: Array<{ playerId: string; ghostId?: string }>
      }
      expect(seedBoard.entries).toHaveLength(1)
      expect(seedBoard.entries[0]?.ghostId).toBe(seedRun.runId)

      const secondDaily = await dailyStart(root, info.challengeId, "daily-isolated")
      expect(secondDaily.status).toBe(201)
      expect(((await secondDaily.json()) as { attemptsLeft: number }).attemptsLeft).toBe(1)

      const info2 = await dailyInfo(root, "seed-only-daily")
      expect(info2.attemptsLeft).toBe(3)
      const seedOnlyStart = await postRun(root, {
        gameId: "light-cycles",
        modeId: "solo",
        playerId: "seed-only-daily",
        seed: info.seed,
      })
      expect(seedOnlyStart.status).toBe(201)
      expect(((await seedOnlyStart.json()) as { ranked: boolean }).ranked).toBe(true)
      expect((await dailyInfo(root, "seed-only-daily")).attemptsLeft).toBe(3)
      const dailyBoardAfter = (await fetch(
        `${root}/v1/challenges/${encodeURIComponent(info.challengeId)}/board`,
      ).then((response) => response.json())) as {
        entries: Array<{ playerId: string }>
      }
      expect(
        dailyBoardAfter.entries.find((item) => item.playerId === "seed-only-daily"),
      ).toBeUndefined()
    } finally {
      await local.close()
    }
  })
})

describe("seed challenge", () => {
  it("validates seed/mode/version, scopes seedKey, and enforces anchor on submit", async () => {
    await withServer({ rateLimits: SEED_RATE_LIMITS }, async (root) => {
      const entry = verifiers["light-cycles"]!
      for (const seed of [-1, 1.5, 4294967296, "42", null]) {
        const res = await postRun(root, {
          gameId: "light-cycles",
          modeId: "solo",
          playerId: "seed-invalid",
          seed,
        })
        expect(res.status).toBe(400)
        expect(await res.json()).toEqual({ error: "invalid seed" })
      }

      const missingSeed = await postRun(root, {
        gameId: "light-cycles",
        modeId: "solo",
        playerId: "seed-missing",
        ghostId: "aaaaaaaaaaaaaaaaaaaaaaaa",
      })
      expect(missingSeed.status).toBe(400)
      expect(await missingSeed.json()).toEqual({
        error: "seed is required when ghostId is provided",
      })

      expect(
        (
          await postRun(root, {
            gameId: "light-cycles",
            modeId: "solo",
            playerId: "seed-bad-ghost",
            seed: 42,
            ghostId: "nope",
          })
        ).status,
      ).toBe(400)
      expect(
        (
          await postRun(root, {
            gameId: "light-cycles",
            modeId: "solo",
            playerId: "seed-missing-ghost",
            seed: 42,
            ghostId: "a".repeat(24),
          })
        ).status,
      ).toBe(404)
      expect(
        (
          await postRun(root, {
            gameId: "light-cycles",
            modeId: "duel",
            playerId: "seed-duel",
            seed: 42,
          })
        ).status,
      ).toBe(400)
      expect(
        (await postRun(root, { gameId: "nope", modeId: "solo", playerId: "seed-nope", seed: 42 }))
          .status,
      ).toBe(404)
      expect(
        (
          await postRun(root, {
            gameId: "light-cycles",
            modeId: "nope",
            playerId: "seed-nope-mode",
            seed: 42,
          })
        ).status,
      ).toBe(404)

      const lightRes = await postRun(root, {
        gameId: "light-cycles",
        modeId: "solo",
        playerId: "seed-key-a",
        seed: 42,
      })
      expect(lightRes.status).toBe(201)
      const light = (await lightRes.json()) as Record<string, unknown>
      expect(light.gameVersion).toBe(entry.meta.version)
      expect(light.seedKey).toBe(`light-cycles:solo:${entry.meta.version}:seed:42`)
      expect(light.ranked).toBe(true)
      expect(light.attemptsUsed).toBe(1)
      expect(light.attemptsLeft).toBe(0)
      expect(light.anchor).toBeUndefined()

      // The removed client `anchored` field is ignored: non-anchored games stay unanchored.
      const lightIgnored = await postRun(root, {
        gameId: "light-cycles",
        modeId: "solo",
        playerId: "seed-key-ignored-anchor",
        seed: 42,
        anchored: true,
      })
      expect(lightIgnored.status).toBe(201)
      const lightIgnoredBody = (await lightIgnored.json()) as Record<string, unknown>
      expect(lightIgnoredBody.seedKey).toBe(light.seedKey)
      expect(lightIgnoredBody.anchor).toBeUndefined()

      const mineMeta = verifiers["mineflag"]!.meta
      const mineBeginner = (await (
        await postRun(root, {
          gameId: "mineflag",
          modeId: "beginner",
          playerId: "seed-key-b",
          seed: 42,
        })
      ).json()) as Record<string, unknown>
      expect(mineBeginner.seedKey).toBe(`mineflag:beginner:${mineMeta.version}:seed:42`)
      expect(mineBeginner.seedKey).not.toBe(light.seedKey)
      const mineIntermediate = (await (
        await postRun(root, {
          gameId: "mineflag",
          modeId: "intermediate",
          playerId: "seed-key-c",
          seed: 42,
        })
      ).json()) as Record<string, unknown>
      expect(mineIntermediate.seedKey).toBe(
        `mineflag:intermediate:${mineMeta.version}:seed:42`,
      )
      expect(mineIntermediate.seedKey).not.toBe(mineBeginner.seedKey)

      // Every Mineflag server-issued seed run is auto-anchored on the canonical key.
      const autoAnchoredRes = await postRun(root, {
        gameId: "mineflag",
        modeId: "beginner",
        playerId: "seed-anchor",
        seed: 42,
      })
      expect(autoAnchoredRes.status).toBe(201)
      const anchored = (await autoAnchoredRes.json()) as {
        runId: string
        seedKey: string
        anchor?: { type: string; x: number; y: number }
      }
      expect(anchored.anchor).toEqual({ type: "reveal", x: 4, y: 4 })
      expect(anchored.seedKey).toBe(`mineflag:beginner:${mineMeta.version}:seed:42`)

      const mineEntry = verifiers["mineflag"]!
      const mineMode = mineEntry.meta.modes.find((candidate) => candidate.id === "beginner")!
      const offAnchor = playTurn(mineEntry.core, mineEntry.meta, {
        seed: 42,
        mode: mineMode,
        inputs: mineflagWinInputs(42, "beginner", { x: 0, y: 0 }),
      })
      const rejected = await submitReplay(root, anchored.runId, offAnchor.replay)
      expect(rejected.status).toBe(422)
      expect(((await rejected.json()) as { reason: string }).reason).toBe(
        "replay must start at the anchor",
      )

      const onAnchor = playTurn(mineEntry.core, mineEntry.meta, {
        seed: 42,
        mode: mineMode,
        inputs: mineflagWinInputs(42, "beginner", { x: 4, y: 4 }),
      })
      expect(onAnchor.state.phase).toBe("won")
      expect((await submitReplay(root, anchored.runId, onAnchor.replay)).status).toBe(200)

      const badVersion = await fetch(`${root}/v1/boards/light-cycles/solo/seeds/42?version=1.2`)
      expect(badVersion.status).toBe(400)
      expect(await badVersion.json()).toEqual({ error: "invalid version" })
      const longVersion = await fetch(
        `${root}/v1/boards/light-cycles/solo/seeds/42?version=${"1".repeat(33)}.0.0`,
      )
      expect(longVersion.status).toBe(400)
      expect(await longVersion.json()).toEqual({ error: "invalid version" })
      // Removed `?anchored` query values are ignored; the canonical key is unchanged.
      const anchoredQuery = await fetch(
        `${root}/v1/boards/mineflag/beginner/seeds/42?anchored=1`,
      )
      expect(anchoredQuery.status).toBe(200)
      const anchoredQueryBody = (await anchoredQuery.json()) as Record<string, unknown>
      expect(anchoredQueryBody.seedKey).toBe(`mineflag:beginner:${mineMeta.version}:seed:42`)
      expect(anchoredQueryBody).not.toHaveProperty("anchored")
      const lightAnchoredQuery = await fetch(
        `${root}/v1/boards/light-cycles/solo/seeds/42?anchored=1`,
      )
      expect(lightAnchoredQuery.status).toBe(200)
      expect(((await lightAnchoredQuery.json()) as Record<string, unknown>).seedKey).toBe(
        light.seedKey,
      )
      expect((await fetch(`${root}/v1/boards/light-cycles/solo/seeds/01`)).status).toBe(400)
      expect(
        (await fetch(`${root}/v1/boards/light-cycles/solo/seeds/4294967296`)).status,
      ).toBe(400)
      expect(
        (await fetch(`${root}/v1/boards/light-cycles/solo/seeds/4294967295`)).status,
      ).toBe(200)
    })
  })

  it("atomically grants one ranked try under concurrent starts", async () => {
    const store = new MemoryStore()
    const runTransaction = store.transaction.bind(store)
    store.transaction = ((fn: Parameters<typeof store.transaction>[0]) =>
      runTransaction(async (tx) => {
        const delayedTx = {
          ...tx,
          async getSeedAttempt(seedKey: string, playerId: string) {
            const result = await tx.getSeedAttempt(seedKey, playerId)
            // Widen the read/write window so an unserialized transaction interleaves.
            await new Promise((resolve) => setTimeout(resolve, 10))
            return result
          },
        }
        return fn(delayedTx)
      })) as typeof store.transaction
    await withServer({ store, rateLimits: SEED_RATE_LIMITS }, async (root) => {
      const responses = await Promise.all(
        Array.from({ length: 5 }, () =>
          postRun(root, {
            gameId: "light-cycles",
            modeId: "solo",
            playerId: "seed-race",
            seed: 777,
          }),
        ),
      )
      const bodies = await Promise.all(
        responses.map(async (response) => {
          expect(response.status).toBe(201)
          return (await response.json()) as {
            ranked: boolean
            seedKey: string
            attemptsUsed: number
            attemptsLeft: number
          }
        }),
      )
      expect(bodies.filter((body) => body.ranked === true)).toHaveLength(1)
      expect(bodies.filter((body) => body.ranked === false)).toHaveLength(4)
      expect(new Set(bodies.map((body) => body.seedKey)).size).toBe(1)
      expect(bodies.every((body) => body.attemptsUsed === 1 && body.attemptsLeft === 0)).toBe(
        true,
      )
    })
  })

  it("marks later starts unranked, forbids pre-ranked practice, and rate-limits seed starts", async () => {
    await withServer(
      { rateLimits: { ...SEED_RATE_LIMITS, seedStartsPer10Min: 2 } },
      async (root) => {
        const first = await postRun(root, {
          gameId: "light-cycles",
          modeId: "solo",
          playerId: "seed-later",
          seed: 901,
        })
        expect(first.status).toBe(201)
        const firstBody = (await first.json()) as { ranked: boolean; seedKey: string }
        expect(firstBody.ranked).toBe(true)

        const second = await postRun(root, {
          gameId: "light-cycles",
          modeId: "solo",
          playerId: "seed-later",
          seed: 901,
        })
        expect(second.status).toBe(201)
        const secondBody = (await second.json()) as {
          ranked: boolean
          seedKey: string
          attemptsUsed: number
          attemptsLeft: number
        }
        expect(secondBody.ranked).toBe(false)
        expect(secondBody.seedKey).toBe(firstBody.seedKey)
        expect(secondBody.attemptsUsed).toBe(1)
        expect(secondBody.attemptsLeft).toBe(0)

        const practice = await postRun(root, {
          gameId: "light-cycles",
          modeId: "solo",
          playerId: "seed-practice",
          seed: 902,
          ranked: false,
          practice: true,
        })
        expect(practice.status).toBe(201)
        expect(((await practice.json()) as { ranked: boolean }).ranked).toBe(true)

        const third = await postRun(root, {
          gameId: "light-cycles",
          modeId: "solo",
          playerId: "seed-later",
          seed: 903,
        })
        expect(third.status).toBe(429)

        const randomRun = await postRun(root, {
          gameId: "light-cycles",
          modeId: "solo",
          playerId: "seed-later",
        })
        expect(randomRun.status).toBe(201)
      },
    )
  })

  it("writes ranked seed runs only to seed board and never persists board or XP for unranked runs", async () => {
    const store = new MemoryStore()
    await withServer({ store, rateLimits: SEED_RATE_LIMITS }, async (root) => {
      const entry = verifiers["mineflag"]!
      const mode = entry.meta.modes.find((candidate) => candidate.id === "beginner")!
      const seed = 4242

      const firstRes = await postRun(root, {
        gameId: "mineflag",
        modeId: "beginner",
        playerId: "seed-board-player",
        seed,
      })
      expect(firstRes.status).toBe(201)
      const first = (await firstRes.json()) as {
        runId: string
        seedKey: string
        ranked: boolean
      }
      expect(first.ranked).toBe(true)

      const worse = playTurn(entry.core, entry.meta, {
        seed,
        mode,
        inputs: mineflagWinInputs(seed, "beginner", { x: 4, y: 4 }, 1),
      })
      expect(worse.state.phase).toBe("won")
      const rankedSubmit = await submitReplay(root, first.runId, worse.replay)
      expect(rankedSubmit.status).toBe(200)
      const rankedBody = (await rankedSubmit.json()) as {
        ok: boolean
        ranked: boolean
        seedKey: string
        rank?: number
        xp?: number
        score: { value: number }
      }
      expect(rankedBody).toMatchObject({ ok: true, ranked: true, seedKey: first.seedKey })
      expect(rankedBody.rank).toBe(1)
      expect(rankedBody.xp).toBeGreaterThan(0)
      expect(rankedBody.score.value).toBe(worse.replay.inputs.length)

      const boardRes = await fetch(`${root}/v1/boards/mineflag/beginner/seeds/${seed}`)
      expect(boardRes.status).toBe(200)
      expect(boardRes.headers.get("cache-control")).toBe("public, max-age=30, s-maxage=30")
      expect(boardRes.headers.get("access-control-allow-origin")).toBe("*")
      const board = (await boardRes.json()) as {
        gameId: string
        modeId: string
        gameVersion: string
        seed: number
        seedKey: string
        period: string
        entries: Array<{
          playerId: string
          ghostId?: string
          score: { value: number }
          xpLevel?: number
          xpRank?: number
        }>
      }
      expect(board).toMatchObject({
        gameId: "mineflag",
        modeId: "beginner",
        gameVersion: entry.meta.version,
        seed,
        seedKey: first.seedKey,
        period: "seed",
      })
      expect(board.entries).toHaveLength(1)
      expect(board.entries[0]?.playerId).toBe("seed-board-player")
      expect(board.entries[0]?.ghostId).toBe(first.runId)
      expect(board.entries[0]?.score.value).toBe(worse.replay.inputs.length)
      expect(board.entries[0]?.xpLevel).toBeGreaterThan(0)
      expect(board.entries[0]?.xpRank).toBeGreaterThan(0)

      const allTime = (await fetch(`${root}/v1/boards/mineflag/beginner`).then((response) =>
        response.json(),
      )) as { entries: unknown[] }
      expect(allTime.entries).toHaveLength(0)
      const xpBefore = await store.getXp("seed-board-player")

      const secondRes = await postRun(root, {
        gameId: "mineflag",
        modeId: "beginner",
        playerId: "seed-board-player",
        seed,
      })
      expect(secondRes.status).toBe(201)
      const second = (await secondRes.json()) as { runId: string; seedKey: string; ranked: boolean }
      expect(second.ranked).toBe(false)

      const optimal = playTurn(entry.core, entry.meta, {
        seed,
        mode,
        inputs: mineflagWinInputs(seed, "beginner", { x: 4, y: 4 }),
      })
      expect(optimal.replay.inputs.length).toBeLessThan(worse.replay.inputs.length)
      const unrankedSubmit = await submitReplay(root, second.runId, optimal.replay)
      expect(unrankedSubmit.status).toBe(200)
      const unrankedBody = (await unrankedSubmit.json()) as Record<string, unknown>
      expect(unrankedBody).toEqual({
        ok: true,
        ranked: false,
        score: expect.objectContaining({ value: optimal.replay.inputs.length }),
        seedKey: second.seedKey,
      })

      const boardAfter = (await fetch(
        `${root}/v1/boards/mineflag/beginner/seeds/${seed}`,
      ).then((response) => response.json())) as {
        entries: Array<{ ghostId?: string; score: { value: number } }>
      }
      expect(boardAfter.entries).toHaveLength(1)
      expect(boardAfter.entries[0]?.ghostId).toBe(first.runId)
      expect(boardAfter.entries[0]?.score.value).toBe(worse.replay.inputs.length)
      const allTimeAfter = (await fetch(`${root}/v1/boards/mineflag/beginner`).then((response) =>
        response.json(),
      )) as { entries: unknown[] }
      expect(allTimeAfter.entries).toHaveLength(0)
      expect(await store.getXp("seed-board-player")).toEqual(xpBefore)
      expect(await store.getGhost(second.runId)).toBeUndefined()
      expect((await fetch(`${root}/v1/runs/${second.runId}/ghost`)).status).toBe(404)
    })
  })

  it("isolates seed boards on gameVersion bump and returns 409 on stale-version submit", async () => {
    const store = new MemoryStore()
    const baseMeta = verifiers["light-cycles"]!.meta
    const baseCore = verifiers["light-cycles"]!.core
    const v1Verifiers = {
      ...verifiers,
      "light-cycles": { meta: { ...baseMeta, version: "1.3.0" }, core: baseCore },
    }
    const v2Verifiers = {
      ...verifiers,
      "light-cycles": { meta: { ...baseMeta, version: "1.4.0" }, core: baseCore },
    }
    const v1 = createArcadeServer({ store, verifiers: v1Verifiers, rateLimits: SEED_RATE_LIMITS })
    const v2 = createArcadeServer({ store, verifiers: v2Verifiers, rateLimits: SEED_RATE_LIMITS })
    const root1 = `http://127.0.0.1:${await v1.listen(0)}`
    const root2 = `http://127.0.0.1:${await v2.listen(0)}`
    try {
      const startRes = await postRun(root1, {
        gameId: "light-cycles",
        modeId: "solo",
        playerId: "seed-version",
        seed: 777,
      })
      expect(startRes.status).toBe(201)
      const started = (await startRes.json()) as {
        runId: string
        gameVersion: string
        seedKey: string
      }
      expect(started.gameVersion).toBe("1.3.0")
      expect(started.seedKey).toBe("light-cycles:solo:1.3.0:seed:777")

      const v2Meta = v2Verifiers["light-cycles"]!.meta
      const v2Mode = v2Meta.modes.find((candidate) => candidate.id === "solo")!
      const v2Replay = playRealtime(baseCore, v2Meta, {
        seed: 777,
        mode: v2Mode,
        ticks: 4000,
        inputs: [],
      })
      const stale = await submitReplay(root2, started.runId, v2Replay.replay)
      expect(stale.status).toBe(409)
      expect(await stale.json()).toEqual({
        ok: false,
        reason: "game version changed since this run started",
      })

      const v2StartRes = await postRun(root2, {
        gameId: "light-cycles",
        modeId: "solo",
        playerId: "seed-version",
        seed: 777,
      })
      expect(v2StartRes.status).toBe(201)
      const v2Started = (await v2StartRes.json()) as {
        runId: string
        gameVersion: string
        seedKey: string
        ranked: boolean
      }
      expect(v2Started.gameVersion).toBe("1.4.0")
      expect(v2Started.seedKey).toBe("light-cycles:solo:1.4.0:seed:777")
      expect(v2Started.ranked).toBe(true)
      const v2Submit = await submitReplay(root2, v2Started.runId, v2Replay.replay)
      expect(v2Submit.status).toBe(200)

      const v2Board = (await fetch(`${root2}/v1/boards/light-cycles/solo/seeds/777`).then(
        (response) => response.json(),
      )) as {
        gameVersion: string
        entries: Array<{ playerId: string }>
      }
      expect(v2Board.gameVersion).toBe("1.4.0")
      expect(v2Board.entries).toHaveLength(1)
      expect(v2Board.entries[0]?.playerId).toBe("seed-version")

      const v1Board = (await fetch(
        `${root1}/v1/boards/light-cycles/solo/seeds/777?version=1.3.0`,
      ).then((response) => response.json())) as {
        gameVersion: string
        seedKey: string
        entries: unknown[]
      }
      expect(v1Board.gameVersion).toBe("1.3.0")
      expect(v1Board.seedKey).toBe("light-cycles:solo:1.3.0:seed:777")
      expect(v1Board.entries).toHaveLength(0)
    } finally {
      await v1.close()
      await v2.close()
    }
  })

  it("serves cached seed board with XP, scopes attempt status to owner, and computes targetComparison", async () => {
    const store = new MemoryStore()
    const at = Date.now()
    await store.ensurePlayer("github:500", {
      playerId: "linked-player",
      providerId: "github:500",
      displayName: "Linked Player",
      createdAt: at,
      updatedAt: at,
    })
    await withServer(
      { store, requireAuth: false, rateLimits: SEED_RATE_LIMITS },
      async (root) => {
        const entry = verifiers["mineflag"]!
        const mode = entry.meta.modes.find((candidate) => candidate.id === "beginner")!
        const seed = 321

        const ownerRes = await postRun(root, {
          gameId: "mineflag",
          modeId: "beginner",
          playerId: "seed-owner",
          seed,
        })
        const ownerRun = (await ownerRes.json()) as { runId: string; seedKey: string }
        const ownerWorse = playTurn(entry.core, entry.meta, {
          seed,
          mode,
          inputs: mineflagWinInputs(seed, "beginner", { x: 4, y: 4 }, 2),
        })
        expect((await submitReplay(root, ownerRun.runId, ownerWorse.replay)).status).toBe(200)

        const boardRes = await fetch(`${root}/v1/boards/mineflag/beginner/seeds/${seed}`)
        expect(boardRes.status).toBe(200)
        expect(boardRes.headers.get("cache-control")).toBe("public, max-age=30, s-maxage=30")
        expect(boardRes.headers.get("access-control-allow-origin")).toBe("*")
        const board = (await boardRes.json()) as {
          gameId: string
          modeId: string
          seed: number
          seedKey: string
          period: string
          entries: Array<{
            playerId: string
            ghostId?: string
            xpLevel?: number
            xpRank?: number
          }>
        }
        expect(board).toMatchObject({
          gameId: "mineflag",
          modeId: "beginner",
          seed,
          seedKey: ownerRun.seedKey,
          period: "seed",
        })
        expect(board).not.toHaveProperty("anchored")
        expect(board.entries).toHaveLength(1)
        expect(board.entries[0]).toMatchObject({ playerId: "seed-owner", xpLevel: 1 })
        expect(board.entries[0]?.xpRank).toBeGreaterThan(0)
        const ownerGhostId = board.entries[0]!.ghostId!

        const challengerRes = await postRun(root, {
          gameId: "mineflag",
          modeId: "beginner",
          playerId: "seed-challenger",
          seed,
          ghostId: ownerGhostId,
        })
        expect(challengerRes.status).toBe(201)
        const challengerRun = (await challengerRes.json()) as { runId: string; ranked: boolean }
        expect(challengerRun.ranked).toBe(true)
        const pendingRun = await store.getRun(challengerRun.runId)
        expect(pendingRun?.target).toBeDefined()
        expect(pendingRun?.target).not.toHaveProperty("displayName")
        const better = playTurn(entry.core, entry.meta, {
          seed,
          mode,
          inputs: mineflagWinInputs(seed, "beginner", { x: 4, y: 4 }),
        })
        expect(better.replay.inputs.length).toBe(ownerWorse.replay.inputs.length - 4)
        const challengerSubmit = await submitReplay(root, challengerRun.runId, better.replay)
        expect(challengerSubmit.status).toBe(200)
        const challengerBody = (await challengerSubmit.json()) as {
          ranked: boolean
          targetComparison?: unknown
        }
        expect(challengerBody.ranked).toBe(true)
        expect(challengerBody.targetComparison).toEqual({
          outcome: "beat",
          delta: 4,
          decidedByTiebreak: false,
        })

        const fallbackSeed = 654
        const fallbackOwnerRes = await postRun(root, {
          gameId: "mineflag",
          modeId: "beginner",
          playerId: "seed-fallback-owner",
          seed: fallbackSeed,
        })
        const fallbackOwnerRun = (await fallbackOwnerRes.json()) as { runId: string }
        const fallbackWin = playTurn(entry.core, entry.meta, {
          seed: fallbackSeed,
          mode,
          inputs: mineflagWinInputs(fallbackSeed, "beginner", { x: 4, y: 4 }),
        })
        expect(
          (await submitReplay(root, fallbackOwnerRun.runId, fallbackWin.replay)).status,
        ).toBe(200)
        const fallbackRes = await postRun(root, {
          gameId: "mineflag",
          modeId: "beginner",
          playerId: "seed-fallback-player",
          seed: fallbackSeed,
        })
        const fallbackRun = (await fallbackRes.json()) as { runId: string }
        const fallbackSubmit = await submitReplay(root, fallbackRun.runId, fallbackWin.replay)
        expect(fallbackSubmit.status).toBe(200)
        expect(((await fallbackSubmit.json()) as { targetComparison?: unknown }).targetComparison).toEqual(
          { outcome: "tied", delta: 0, decidedByTiebreak: false },
        )

        const guestStatusRes = await fetch(
          `${root}/v1/boards/mineflag/beginner/seeds/${seed}/player/seed-owner`,
        )
        expect(guestStatusRes.status).toBe(200)
        expect(guestStatusRes.headers.get("cache-control")).toBe("no-store")
        expect(guestStatusRes.headers.get("access-control-allow-origin")).toBe("*")
        const guestStatus = (await guestStatusRes.json()) as {
          attemptsUsed?: number
          attemptsLeft?: number
          nextRunRanked?: boolean
          entry?: { playerId: string }
          rank?: number
        }
        expect(guestStatus).toMatchObject({
          attemptsUsed: 1,
          attemptsLeft: 0,
          nextRunRanked: false,
        })
        expect(guestStatus.entry?.playerId).toBe("seed-owner")
        expect(guestStatus.rank).toBeGreaterThan(0)

        const freshStatus = (await fetch(
          `${root}/v1/boards/mineflag/beginner/seeds/${seed}/player/brand-new-guest`,
        ).then((response) => response.json())) as {
          attemptsUsed?: number
          attemptsLeft?: number
          nextRunRanked?: boolean
          entry?: unknown
        }
        expect(freshStatus).toMatchObject({
          attemptsUsed: 0,
          attemptsLeft: 1,
          nextRunRanked: true,
        })
        expect(freshStatus.entry).toBeUndefined()

        const linkedStatusRes = await fetch(
          `${root}/v1/boards/mineflag/beginner/seeds/${seed}/player/linked-player`,
        )
        expect(linkedStatusRes.status).toBe(200)
        expect(linkedStatusRes.headers.get("cache-control")).toBe("private, max-age=15")
        const linkedStatus = (await linkedStatusRes.json()) as Record<string, unknown>
        expect(linkedStatus.playerId).toBe("linked-player")
        expect(linkedStatus).not.toHaveProperty("attemptsUsed")
        expect(linkedStatus).not.toHaveProperty("attemptsLeft")
        expect(linkedStatus).not.toHaveProperty("nextRunRanked")

        expect(
          (
            await fetch(
              `${root}/v1/boards/mineflag/beginner/seeds/${seed}/player/me`,
            )
          ).status,
        ).toBe(401)
      },
    )
  })

  it("rate-limits seed status reads", async () => {
    await withServer(
      { rateLimits: { ...SEED_RATE_LIMITS, seedStatusPerMin: 1 } },
      async (root) => {
        const first = await fetch(
          `${root}/v1/boards/light-cycles/solo/seeds/42/player/someone`,
        )
        expect(first.status).toBe(200)
        const second = await fetch(
          `${root}/v1/boards/light-cycles/solo/seeds/42/player/someone`,
        )
        expect(second.status).toBe(429)
      },
    )
  })

  it("ghost descriptor omits inputs/tokens/playerId and survives all-time PB overwrite", async () => {
    const store = new MemoryStore()
    const at = Date.now()
    await store.ensurePlayer("guest:ghost-pb-player", {
      playerId: "ghost-pb-player",
      providerId: "guest:ghost-pb-player",
      displayName: "Ghost PB Player",
      createdAt: at,
      updatedAt: at,
    })
    await withServer({ store, rateLimits: SEED_RATE_LIMITS }, async (root) => {
      const entry = verifiers["mineflag"]!
      const mode = entry.meta.modes.find((candidate) => candidate.id === "beginner")!

      const firstRes = await postRun(root, {
        gameId: "mineflag",
        modeId: "beginner",
        playerId: "ghost-pb-player",
      })
      const first = (await firstRes.json()) as { runId: string; seed: number }
      const firstWin = playTurn(entry.core, entry.meta, {
        seed: first.seed,
        mode,
        inputs: mineflagWinInputs(first.seed, "beginner", { x: 4, y: 4 }, 40),
      })
      expect((await submitReplay(root, first.runId, firstWin.replay)).status).toBe(200)
      const firstGhostId = first.runId

      const descriptorRes = await fetch(`${root}/v1/runs/${firstGhostId}/ghost`)
      expect(descriptorRes.status).toBe(200)
      expect(descriptorRes.headers.get("cache-control")).toBe("no-store")
      const descriptor = (await descriptorRes.json()) as Record<string, unknown> & {
        score?: { value: number }
      }
      expect(descriptor).toMatchObject({
        ghostId: firstGhostId,
        gameId: "mineflag",
        modeId: "beginner",
        seed: first.seed,
        gameVersion: entry.meta.version,
        displayName: "Ghost PB Player",
        versionMatch: true,
      })
      expect(descriptor.score?.value).toBe(firstWin.replay.inputs.length)
      for (const forbidden of ["inputs", "replay", "playerId", "token", "tokens", "account"]) {
        expect(descriptor).not.toHaveProperty(forbidden)
      }
      expect(JSON.stringify(descriptor)).not.toContain('"inputs"')

      const originBoardBefore = (await fetch(
        `${root}/v1/boards/mineflag/beginner/seeds/${first.seed}`,
      ).then((response) => response.json())) as {
        seedKey: string
        entries: Array<{ ghostId?: string }>
      }
      expect(originBoardBefore.seedKey).toBe(
        `mineflag:beginner:${entry.meta.version}:seed:${first.seed}`,
      )
      expect(originBoardBefore.entries[0]?.ghostId).toBe(firstGhostId)

      const secondRes = await postRun(root, {
        gameId: "mineflag",
        modeId: "beginner",
        playerId: "ghost-pb-player",
      })
      const second = (await secondRes.json()) as { runId: string; seed: number }
      const secondWin = playTurn(entry.core, entry.meta, {
        seed: second.seed,
        mode,
        inputs: mineflagWinInputs(second.seed, "beginner", { x: 4, y: 4 }),
      })
      const secondSubmit = await submitReplay(root, second.runId, secondWin.replay)
      expect(secondSubmit.status).toBe(200)
      const secondBody = (await secondSubmit.json()) as { best: { value: number } }
      expect(secondBody.best.value).toBe(secondWin.replay.inputs.length)

      const allTime = (await fetch(`${root}/v1/boards/mineflag/beginner`).then((response) =>
        response.json(),
      )) as { entries: Array<{ playerId: string; ghostId?: string }> }
      const mine = allTime.entries.find((item) => item.playerId === "ghost-pb-player")
      expect(mine?.ghostId).toBe(second.runId)

      const stillThere = await fetch(`${root}/v1/runs/${firstGhostId}/ghost`)
      expect(stillThere.status).toBe(200)
      expect(((await stillThere.json()) as { versionMatch: boolean }).versionMatch).toBe(true)
      const originBoardAfter = (await fetch(
        `${root}/v1/boards/mineflag/beginner/seeds/${first.seed}`,
      ).then((response) => response.json())) as {
        entries: Array<{ ghostId?: string }>
      }
      expect(originBoardAfter.entries[0]?.ghostId).toBe(firstGhostId)

      await store.transaction(async (tx) => {
        await tx.putGhost({
          ghostId: "bbbbbbbbbbbbbbbbbbbbbbbb",
          playerId: "legacy",
          gameId: "removed-game",
          modeId: "solo",
          seed: 5,
          createdAt: 1,
        })
        await tx.putGhost({
          ghostId: "aaaaaaaaaaaaaaaaaaaaaaaa",
          playerId: "legacy",
          gameId: "mineflag",
          modeId: "beginner",
          seed: 5,
          createdAt: 1,
        })
      })
      expect((await fetch(`${root}/v1/runs/bbbbbbbbbbbbbbbbbbbbbbbb/ghost`)).status).toBe(404)
      const legacy = (await fetch(`${root}/v1/runs/aaaaaaaaaaaaaaaaaaaaaaaa/ghost`).then(
        (response) => response.json(),
      )) as Record<string, unknown>
      expect(legacy.versionMatch).toBe(false)
      expect(legacy).not.toHaveProperty("gameVersion")
    })
  })

  it("shares one ranked try between manual seed starts and daily-row ghost targets in both orders", async () => {
    const store = new MemoryStore()
    const local = createArcadeServer({
      store,
      daily: { secret: "test-secret", featured: "mineflag:beginner", now: () => FIXED_NOW },
      rateLimits: SEED_RATE_LIMITS,
    })
    const root = `http://127.0.0.1:${await local.listen(0)}`
    try {
      const info = await dailyInfo(root, "ghost-maker")
      const entry = verifiers["mineflag"]!
      const mode = entry.meta.modes.find((candidate) => candidate.id === "beginner")!
      const anchor = info.anchor!
      const canonicalKey = `mineflag:beginner:${entry.meta.version}:seed:${info.seed}`

      const dailyRes = await dailyStart(root, info.challengeId, "ghost-maker")
      expect(dailyRes.status).toBe(201)
      const dailyRun = (await dailyRes.json()) as { runId: string; seed: number }
      const dailyWin = playTurn(entry.core, entry.meta, {
        seed: dailyRun.seed,
        mode,
        inputs: mineflagWinInputs(info.seed, "beginner", { x: anchor.x, y: anchor.y }),
      })
      expect(dailyWin.state.phase).toBe("won")
      expect((await submitReplay(root, dailyRun.runId, dailyWin.replay)).status).toBe(200)
      const dailyBoard = (await fetch(
        `${root}/v1/challenges/${encodeURIComponent(info.challengeId)}/board`,
      ).then((response) => response.json())) as {
        entries: Array<{ ghostId?: string }>
      }
      const ghostId = dailyBoard.entries[0]!.ghostId!
      expect(ghostId).toMatch(/^[a-f0-9]{24}$/)

      // Order A: manual seed first, then the daily-row (anchored) ghost target.
      const aManualRes = await postRun(root, {
        gameId: "mineflag",
        modeId: "beginner",
        playerId: "order-a",
        seed: info.seed,
      })
      expect(aManualRes.status).toBe(201)
      const aManual = (await aManualRes.json()) as {
        runId: string
        seedKey: string
        ranked: boolean
        anchor?: { type: string; x: number; y: number }
      }
      expect(aManual).toMatchObject({
        seedKey: canonicalKey,
        ranked: true,
        anchor: { type: "reveal", x: 4, y: 4 },
      })

      const aGhostRes = await postRun(root, {
        gameId: "mineflag",
        modeId: "beginner",
        playerId: "order-a",
        seed: info.seed,
        ghostId,
      })
      expect(aGhostRes.status).toBe(201)
      const aGhost = (await aGhostRes.json()) as {
        runId: string
        seedKey: string
        ranked: boolean
        anchor?: { type: string; x: number; y: number }
      }
      expect(aGhost).toMatchObject({
        seedKey: canonicalKey,
        ranked: false,
        anchor: { type: "reveal", x: 4, y: 4 },
      })
      const aStatus = (await fetch(
        `${root}/v1/boards/mineflag/beginner/seeds/${info.seed}/player/order-a`,
      ).then((response) => response.json())) as Record<string, unknown>
      expect(aStatus).toMatchObject({
        attemptsUsed: 1,
        attemptsLeft: 0,
        nextRunRanked: false,
      })

      const offAnchor = playTurn(entry.core, entry.meta, {
        seed: info.seed,
        mode,
        inputs: mineflagWinInputs(info.seed, "beginner", { x: 0, y: 0 }),
      })
      expect((await submitReplay(root, aManual.runId, offAnchor.replay)).status).toBe(422)
      const aWin = playTurn(entry.core, entry.meta, {
        seed: info.seed,
        mode,
        inputs: mineflagWinInputs(info.seed, "beginner", { x: anchor.x, y: anchor.y }),
      })
      expect((await submitReplay(root, aManual.runId, aWin.replay)).status).toBe(200)

      // Order B: daily-row ghost target first, then the manual seed.
      const bGhostRes = await postRun(root, {
        gameId: "mineflag",
        modeId: "beginner",
        playerId: "order-b",
        seed: info.seed,
        ghostId,
      })
      expect(bGhostRes.status).toBe(201)
      const bGhost = (await bGhostRes.json()) as {
        runId: string
        seedKey: string
        ranked: boolean
        anchor?: { type: string; x: number; y: number }
      }
      expect(bGhost).toMatchObject({
        seedKey: canonicalKey,
        ranked: true,
        anchor: { type: "reveal", x: 4, y: 4 },
      })
      const pendingB = await store.getRun(bGhost.runId)
      expect(pendingB?.target).toMatchObject({
        ghostId,
        score: expect.objectContaining({ value: expect.any(Number) }),
      })
      expect(pendingB?.target).not.toHaveProperty("displayName")

      const bManualRes = await postRun(root, {
        gameId: "mineflag",
        modeId: "beginner",
        playerId: "order-b",
        seed: info.seed,
      })
      expect(bManualRes.status).toBe(201)
      const bManual = (await bManualRes.json()) as {
        runId: string
        seedKey: string
        ranked: boolean
        anchor?: { type: string; x: number; y: number }
      }
      expect(bManual).toMatchObject({
        seedKey: canonicalKey,
        ranked: false,
        anchor: { type: "reveal", x: 4, y: 4 },
      })
      const bStatus = (await fetch(
        `${root}/v1/boards/mineflag/beginner/seeds/${info.seed}/player/order-b`,
      ).then((response) => response.json())) as Record<string, unknown>
      expect(bStatus).toMatchObject({
        attemptsUsed: 1,
        attemptsLeft: 0,
        nextRunRanked: false,
      })

      const bWin = playTurn(entry.core, entry.meta, {
        seed: info.seed,
        mode,
        inputs: mineflagWinInputs(info.seed, "beginner", { x: anchor.x, y: anchor.y }),
      })
      const bSubmit = await submitReplay(root, bGhost.runId, bWin.replay)
      expect(bSubmit.status).toBe(200)
      const bSubmitBody = (await bSubmit.json()) as {
        ranked: boolean
        targetComparison?: unknown
      }
      expect(bSubmitBody.ranked).toBe(true)
      expect(bSubmitBody.targetComparison).toBeDefined()
    } finally {
      await local.close()
    }
  })

  it("drops incompatible-layout ghost targets and only origin-seeds anchor-matched PB runs", async () => {
    const store = new MemoryStore()
    await withServer({ store, rateLimits: SEED_RATE_LIMITS }, async (root) => {
      const entry = verifiers["mineflag"]!
      const meta = entry.meta
      const mode = meta.modes.find((candidate) => candidate.id === "beginner")!
      const seed = 77
      const canonicalKey = `mineflag:beginner:${meta.version}:seed:${seed}`
      const otherScore = { value: 20, type: "lower" as const, won: true, ranked: true }

      await store.transaction(async (tx) => {
        await tx.putGhost({
          ghostId: "cccccccccccccccccccccccc",
          playerId: "other-1",
          gameId: "mineflag",
          modeId: "beginner",
          seed,
          createdAt: 1,
          gameVersion: meta.version,
          displayName: "Other One",
          score: otherScore,
        })
        await tx.putGhost({
          ghostId: "dddddddddddddddddddddddd",
          playerId: "other-2",
          gameId: "mineflag",
          modeId: "beginner",
          seed,
          createdAt: 1,
          gameVersion: meta.version,
          displayName: "Other Two",
          score: otherScore,
          anchor: { type: "reveal", x: 0, y: 0 },
        })
        await tx.putGhost({
          ghostId: "eeeeeeeeeeeeeeeeeeeeeeee",
          playerId: "other-3",
          gameId: "mineflag",
          modeId: "beginner",
          seed,
          createdAt: 1,
          gameVersion: meta.version,
          displayName: "Other Three",
          score: otherScore,
          anchor: { type: "reveal", x: 4, y: 4 },
        })
      })

      for (const [ghostId, playerId] of [
        ["cccccccccccccccccccccccc", "mismatch-no-anchor"],
        ["dddddddddddddddddddddddd", "mismatch-wrong-anchor"],
      ] as const) {
        const res = await postRun(root, {
          gameId: "mineflag",
          modeId: "beginner",
          playerId,
          seed,
          ghostId,
        })
        expect(res.status).toBe(201)
        const body = (await res.json()) as { runId: string; seedKey: string }
        expect(body.seedKey).toBe(canonicalKey)
        const pending = await store.getRun(body.runId)
        expect(pending?.target).toBeUndefined()
      }

      const compatibleRes = await postRun(root, {
        gameId: "mineflag",
        modeId: "beginner",
        playerId: "compatible-target",
        seed,
        ghostId: "eeeeeeeeeeeeeeeeeeeeeeee",
      })
      expect(compatibleRes.status).toBe(201)
      const compatible = (await compatibleRes.json()) as { runId: string }
      const compatibleRun = await store.getRun(compatible.runId)
      expect(compatibleRun?.target).toEqual({
        ghostId: "eeeeeeeeeeeeeeeeeeeeeeee",
        score: otherScore,
      })
      expect(compatibleRun?.target).not.toHaveProperty("displayName")

      const allTimeWin = async (
        playerId: string,
        buildInputs: (seed: number) => MineflagWinInput[],
      ) => {
        const res = await postRun(root, {
          gameId: "mineflag",
          modeId: "beginner",
          playerId,
        })
        const run = (await res.json()) as { runId: string; seed: number }
        const played = playTurn(entry.core, entry.meta, {
          seed: run.seed,
          mode,
          inputs: buildInputs(run.seed),
        })
        expect(played.state.phase).toBe("won")
        const submit = await submitReplay(root, run.runId, played.replay)
        expect(submit.status).toBe(200)
        return {
          runId: run.runId,
          seed: run.seed,
          seedKey: `mineflag:beginner:${meta.version}:seed:${run.seed}`,
        }
      }

      // Off-anchor PB first inputs still consume the origin seed attempt, but write no
      // seed-board entry (layout incompatible). None may reopen a ranked try.
      const offAnchorCases: Array<{
        readonly playerId: string
        readonly buildInputs: (seed: number) => MineflagWinInput[]
      }> = [
        {
          playerId: "origin-corner",
          buildInputs: (seed) => mineflagWinInputs(seed, "beginner", { x: 0, y: 0 }),
        },
        {
          playerId: "origin-neighbour",
          buildInputs: (seed) => mineflagWinInputs(seed, "beginner", { x: 3, y: 4 }),
        },
        {
          playerId: "origin-flag-first",
          buildInputs: (seed) => {
            const anchorWin = mineflagWinInputs(seed, "beginner", { x: 4, y: 4 })
            return [
              { type: "flag", x: 0, y: 0 },
              { type: "flag", x: 0, y: 0 },
              ...anchorWin,
            ]
          },
        },
      ]

      for (const item of offAnchorCases) {
        const offRun = await allTimeWin(item.playerId, item.buildInputs)
        const attempt = await store.getSeedAttempt(offRun.seedKey, item.playerId)
        expect(attempt).toMatchObject({ attempts: 1, hasEntry: false })
        expect(attempt?.firstStartedAt).toBeTypeOf("number")
        expect(await store.getSeedEntry(offRun.seedKey, item.playerId)).toBeUndefined()
        const offGhost = (await fetch(`${root}/v1/runs/${offRun.runId}/ghost`).then(
          (response) => response.json(),
        )) as Record<string, unknown>
        expect(offGhost).not.toHaveProperty("anchor")

        const status = (await fetch(
          `${root}/v1/boards/mineflag/beginner/seeds/${offRun.seed}/player/${item.playerId}`,
        ).then((response) => response.json())) as Record<string, unknown>
        expect(status).toMatchObject({
          attemptsUsed: 1,
          attemptsLeft: 0,
          nextRunRanked: false,
        })
        const nextStartRes = await postRun(root, {
          gameId: "mineflag",
          modeId: "beginner",
          playerId: item.playerId,
          seed: offRun.seed,
        })
        expect(nextStartRes.status).toBe(201)
        expect(await nextStartRes.json()).toMatchObject({
          ranked: false,
          seedKey: offRun.seedKey,
        })
      }

      // All-time PB whose first input matches the derived anchor seeds the canonical board.
      const matchRun = await allTimeWin(
        "origin-match",
        (seed) => mineflagWinInputs(seed, "beginner", { x: 4, y: 4 }),
      )
      const matchAttempt = await store.getSeedAttempt(matchRun.seedKey, "origin-match")
      expect(matchAttempt).toMatchObject({ attempts: 1, hasEntry: true })
      expect((await store.getSeedEntry(matchRun.seedKey, "origin-match"))?.ghostId).toBe(
        matchRun.runId,
      )
      const matchGhost = (await fetch(`${root}/v1/runs/${matchRun.runId}/ghost`).then(
        (response) => response.json(),
      )) as Record<string, unknown>
      expect(matchGhost.anchor).toEqual({ type: "reveal", x: 4, y: 4 })
      const matchNextRes = await postRun(root, {
        gameId: "mineflag",
        modeId: "beginner",
        playerId: "origin-match",
        seed: matchRun.seed,
      })
      expect(matchNextRes.status).toBe(201)
      expect(await matchNextRes.json()).toMatchObject({
        ranked: false,
        seedKey: matchRun.seedKey,
      })
    })
  })

  it("treats existing origin seed attempts as final on all-time PB submit", async () => {
    const store = new MemoryStore()
    await withServer({ store, rateLimits: SEED_RATE_LIMITS }, async (root) => {
      const light = verifiers["light-cycles"]!
      const lightMode = light.meta.modes.find((candidate) => candidate.id === "solo")!
      const lightReplay = (seed: number) =>
        playRealtime(light.core, light.meta, {
          seed,
          mode: lightMode,
          ticks: 4000,
          inputs: [],
        })

      // (a) A completed ranked seed run's board entry and attempt survive a later
      // random all-time PB on the same seed unchanged.
      const completedPlayer = "final-completed"
      const completedRandomRes = await postRun(root, {
        gameId: "light-cycles",
        modeId: "solo",
        playerId: completedPlayer,
      })
      const completedRandom = (await completedRandomRes.json()) as {
        runId: string
        seed: number
      }
      const completedKey = `light-cycles:solo:${light.meta.version}:seed:${completedRandom.seed}`
      const completedSeedRes = await postRun(root, {
        gameId: "light-cycles",
        modeId: "solo",
        playerId: completedPlayer,
        seed: completedRandom.seed,
      })
      expect(completedSeedRes.status).toBe(201)
      const completedSeed = (await completedSeedRes.json()) as {
        runId: string
        ranked: boolean
      }
      expect(completedSeed.ranked).toBe(true)
      const completedSubmit = await submitReplay(
        root,
        completedSeed.runId,
        lightReplay(completedRandom.seed).replay,
      )
      expect(completedSubmit.status).toBe(200)
      const completedEntryBefore = await store.getSeedEntry(completedKey, completedPlayer)
      const completedAttemptBefore = await store.getSeedAttempt(completedKey, completedPlayer)
      expect(completedEntryBefore?.ghostId).toBe(completedSeed.runId)
      expect(completedAttemptBefore).toMatchObject({ attempts: 1, hasEntry: true })

      const completedAllTime = await submitReplay(
        root,
        completedRandom.runId,
        lightReplay(completedRandom.seed).replay,
      )
      expect(completedAllTime.status).toBe(200)
      expect(await store.getSeedEntry(completedKey, completedPlayer)).toEqual(
        completedEntryBefore,
      )
      expect(await store.getSeedAttempt(completedKey, completedPlayer)).toEqual(
        completedAttemptBefore,
      )
      const completedBoard = (await fetch(
        `${root}/v1/boards/light-cycles/solo/seeds/${completedRandom.seed}`,
      ).then((response) => response.json())) as {
        entries: Array<{ playerId: string; ghostId?: string }>
      }
      expect(completedBoard.entries).toHaveLength(1)
      expect(completedBoard.entries[0]).toMatchObject({
        playerId: completedPlayer,
        ghostId: completedSeed.runId,
      })

      // (b) An abandoned ranked try (hasEntry: false) also stays final: a later
      // random all-time PB must not create a seed-board entry or rewrite the attempt.
      const abandonedPlayer = "final-abandoned"
      const abandonedRandomRes = await postRun(root, {
        gameId: "light-cycles",
        modeId: "solo",
        playerId: abandonedPlayer,
      })
      const abandonedRandom = (await abandonedRandomRes.json()) as {
        runId: string
        seed: number
      }
      const abandonedKey = `light-cycles:solo:${light.meta.version}:seed:${abandonedRandom.seed}`
      const abandonedSeedRes = await postRun(root, {
        gameId: "light-cycles",
        modeId: "solo",
        playerId: abandonedPlayer,
        seed: abandonedRandom.seed,
      })
      expect(abandonedSeedRes.status).toBe(201)
      expect(((await abandonedSeedRes.json()) as { ranked: boolean }).ranked).toBe(true)
      for (let practice = 0; practice < 3; practice += 1) {
        const practiceRes = await postRun(root, {
          gameId: "light-cycles",
          modeId: "solo",
          playerId: abandonedPlayer,
          seed: abandonedRandom.seed,
        })
        expect(practiceRes.status).toBe(201)
        expect(((await practiceRes.json()) as { ranked: boolean }).ranked).toBe(false)
      }
      const abandonedAttemptBefore = await store.getSeedAttempt(abandonedKey, abandonedPlayer)
      expect(abandonedAttemptBefore).toMatchObject({ attempts: 1, hasEntry: false })
      expect(await store.getSeedEntry(abandonedKey, abandonedPlayer)).toBeUndefined()

      const abandonedAllTime = await submitReplay(
        root,
        abandonedRandom.runId,
        lightReplay(abandonedRandom.seed).replay,
      )
      expect(abandonedAllTime.status).toBe(200)
      expect(await store.getSeedEntry(abandonedKey, abandonedPlayer)).toBeUndefined()
      expect(await store.getSeedAttempt(abandonedKey, abandonedPlayer)).toEqual(
        abandonedAttemptBefore,
      )
      const abandonedBoard = (await fetch(
        `${root}/v1/boards/light-cycles/solo/seeds/${abandonedRandom.seed}`,
      ).then((response) => response.json())) as { entries: unknown[] }
      expect(abandonedBoard.entries).toHaveLength(0)
      const abandonedStatus = (await fetch(
        `${root}/v1/boards/light-cycles/solo/seeds/${abandonedRandom.seed}/player/${abandonedPlayer}`,
      ).then((response) => response.json())) as Record<string, unknown>
      expect(abandonedStatus).toMatchObject({
        attemptsUsed: 1,
        attemptsLeft: 0,
        nextRunRanked: false,
      })

      // (c) Existing hasEntry: true seed-board entries survive both a worse and a
      // better all-time PB on the same seed.
      const mine = verifiers["mineflag"]!
      const mineMode = mine.meta.modes.find((candidate) => candidate.id === "beginner")!
      const preseededAllTimePb = async (
        playerId: string,
        seedFlagPairs: number,
        allTimeFlagPairs: number,
      ) => {
        const randomRes = await postRun(root, {
          gameId: "mineflag",
          modeId: "beginner",
          playerId,
        })
        const randomRun = (await randomRes.json()) as { runId: string; seed: number }
        const seedKey = `mineflag:beginner:${mine.meta.version}:seed:${randomRun.seed}`
        const seedRes = await postRun(root, {
          gameId: "mineflag",
          modeId: "beginner",
          playerId,
          seed: randomRun.seed,
        })
        expect(seedRes.status).toBe(201)
        const seedRun = (await seedRes.json()) as {
          runId: string
          ranked: boolean
          seedKey: string
        }
        expect(seedRun.ranked).toBe(true)
        expect(seedRun.seedKey).toBe(seedKey)
        const seedWin = playTurn(mine.core, mine.meta, {
          seed: randomRun.seed,
          mode: mineMode,
          inputs: mineflagWinInputs(randomRun.seed, "beginner", { x: 4, y: 4 }, seedFlagPairs),
        })
        expect((await submitReplay(root, seedRun.runId, seedWin.replay)).status).toBe(200)
        const entryBefore = await store.getSeedEntry(seedKey, playerId)
        const attemptBefore = await store.getSeedAttempt(seedKey, playerId)
        expect(entryBefore?.ghostId).toBe(seedRun.runId)
        expect(attemptBefore).toMatchObject({ attempts: 1, hasEntry: true })

        const allTimeWin = playTurn(mine.core, mine.meta, {
          seed: randomRun.seed,
          mode: mineMode,
          inputs: mineflagWinInputs(randomRun.seed, "beginner", { x: 4, y: 4 }, allTimeFlagPairs),
        })
        const allTimeSubmit = await submitReplay(root, randomRun.runId, allTimeWin.replay)
        expect(allTimeSubmit.status).toBe(200)
        expect(await store.getSeedEntry(seedKey, playerId)).toEqual(entryBefore)
        expect(await store.getSeedAttempt(seedKey, playerId)).toEqual(attemptBefore)
      }
      await preseededAllTimePb("final-pb-worse", 0, 2)
      await preseededAllTimePb("final-pb-better", 4, 0)
    })
  })

  it("rejects prototype game ids with 404 instead of 500", async () => {
    await withServer({ rateLimits: SEED_RATE_LIMITS }, async (root) => {
      for (const gameId of ["constructor", "toString", "__proto__"]) {
        const run = await postRun(root, {
          gameId,
          modeId: "solo",
          playerId: "proto-player",
          seed: 42,
        })
        expect(run.status).toBe(404)
        expect((await fetch(`${root}/v1/boards/${gameId}/solo`)).status).toBe(404)
        expect((await fetch(`${root}/v1/boards/${gameId}/solo/seeds/42`)).status).toBe(404)
        expect(
          (await fetch(`${root}/v1/boards/${gameId}/solo/player/proto-player`)).status,
        ).toBe(404)
      }
    })
  })

  it("rate-limits public seed board reads", async () => {
    await withServer(
      { rateLimits: { ...SEED_RATE_LIMITS, seedBoardPerMin: 1 } },
      async (root) => {
        expect((await fetch(`${root}/v1/boards/light-cycles/solo/seeds/42`)).status).toBe(200)
        expect((await fetch(`${root}/v1/boards/light-cycles/solo/seeds/43`)).status).toBe(429)
      },
    )
  })

  it("does not create guest players for invalid seed request shapes", async () => {
    const store = new MemoryStore()
    await withServer(
      { store, requireAuth: false, rateLimits: SEED_RATE_LIMITS },
      async (root) => {
        expect(
          (
            await postRun(root, {
              gameId: "light-cycles",
              modeId: "solo",
              playerId: "orphan-invalid-seed",
              seed: -5,
            })
          ).status,
        ).toBe(400)
        expect(await store.getPlayer("orphan-invalid-seed")).toBeUndefined()
        expect(
          (
            await postRun(root, {
              gameId: "light-cycles",
              modeId: "solo",
              playerId: "orphan-missing-seed",
              ghostId: "a".repeat(24),
            })
          ).status,
        ).toBe(400)
        expect(await store.getPlayer("orphan-missing-seed")).toBeUndefined()
        expect(
          (
            await postRun(root, {
              gameId: "light-cycles",
              modeId: "solo",
              playerId: "orphan-invalid-ghost",
              seed: 42,
              ghostId: "nope",
            })
          ).status,
        ).toBe(400)
        expect(await store.getPlayer("orphan-invalid-ghost")).toBeUndefined()
      },
    )
  })

  it("rejects a seed start if the player was deleted before commit", async () => {
    const store = new MemoryStore()
    let runWrites = 0
    const originalTransaction = store.transaction.bind(store)
    store.transaction = ((fn: Parameters<typeof store.transaction>[0]) =>
      originalTransaction(async (tx) => {
        await store.deletePlayerData("deleted-race", "guest:deleted-race")
        const trackedTx = {
          ...tx,
          async putRun(run: Parameters<typeof tx.putRun>[0]) {
            runWrites += 1
            return tx.putRun(run)
          },
        }
        return fn(trackedTx)
      })) as typeof store.transaction
    await withServer(
      { store, requireAuth: false, rateLimits: SEED_RATE_LIMITS },
      async (root) => {
        const res = await postRun(root, {
          gameId: "light-cycles",
          modeId: "solo",
          playerId: "deleted-race",
          seed: 42,
        })
        expect(res.status).toBe(401)
        expect(runWrites).toBe(0)
        expect(
          await store.getSeedAttempt(
            `light-cycles:solo:${verifiers["light-cycles"]!.meta.version}:seed:42`,
            "deleted-race",
          ),
        ).toBeUndefined()
      },
    )
  })

  it("scopes authenticated seed status to me and treats an authenticated third party as public", async () => {
    let currentToken = "token-a"
    const users: Record<string, GitHubUser> = {
      "token-a": { id: 11, login: "alice", name: "Alice" },
      "token-b": { id: 22, login: "bob", name: "Bob" },
    }
    const github: GitHubClient = {
      async startDeviceFlow() {
        return {
          deviceCode: "device-code",
          userCode: "ABCD-EFGH",
          verificationUri: "https://github.com/login/device",
          interval: 1,
          expiresAt: Date.now() + 900_000,
        }
      },
      async pollDeviceFlow() {
        return { status: "complete", accessToken: currentToken }
      },
      async user(accessToken) {
        const user = users[accessToken]
        if (!user) throw new Error("unknown access token")
        return user
      },
    }
    await withServer(
      { github, rateLimits: SEED_RATE_LIMITS },
      async (root) => {
        const signIn = async (token: string) => {
          currentToken = token
          const started = (await fetch(`${root}/v1/auth/github/start`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ host: "opencode" }),
          }).then((response) => response.json())) as { flowId: string }
          return (await fetch(`${root}/v1/auth/github/poll`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ flowId: started.flowId }),
          }).then((response) => response.json())) as {
            accessToken: string
            player: { playerId: string }
          }
        }
        const alice = await signIn("token-a")
        const bob = await signIn("token-b")
        const seed = 555

        const start = await fetch(`${root}/v1/runs`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${alice.accessToken}`,
          },
          body: JSON.stringify({ gameId: "light-cycles", modeId: "solo", seed }),
        })
        expect(start.status).toBe(201)

        const authGet = (path: string, token: string) =>
          fetch(`${root}${path}`, { headers: { authorization: `Bearer ${token}` } })

        const meRes = await authGet(
          `/v1/boards/light-cycles/solo/seeds/${seed}/player/me`,
          alice.accessToken,
        )
        expect(meRes.status).toBe(200)
        expect(meRes.headers.get("cache-control")).toBe("no-store")
        const meBody = (await meRes.json()) as Record<string, unknown>
        expect(meBody).toMatchObject({
          playerId: alice.player.playerId,
          attemptsUsed: 1,
          attemptsLeft: 0,
          nextRunRanked: false,
        })

        const thirdPartyRes = await authGet(
          `/v1/boards/light-cycles/solo/seeds/${seed}/player/${alice.player.playerId}`,
          bob.accessToken,
        )
        expect(thirdPartyRes.status).toBe(200)
        expect(thirdPartyRes.headers.get("cache-control")).toBe("private, max-age=15")
        const thirdPartyBody = (await thirdPartyRes.json()) as Record<string, unknown>
        expect(thirdPartyBody.playerId).toBe(alice.player.playerId)
        expect(thirdPartyBody).not.toHaveProperty("attemptsUsed")
        expect(thirdPartyBody).not.toHaveProperty("attemptsLeft")
        expect(thirdPartyBody).not.toHaveProperty("nextRunRanked")

        const ownRes = await authGet(
          `/v1/boards/light-cycles/solo/seeds/${seed}/player/${bob.player.playerId}`,
          bob.accessToken,
        )
        expect(ownRes.status).toBe(200)
        expect(ownRes.headers.get("cache-control")).toBe("no-store")
        expect(await ownRes.json()).toMatchObject({
          playerId: bob.player.playerId,
          attemptsUsed: 0,
          attemptsLeft: 1,
          nextRunRanked: true,
        })
      },
    )
  })
})
