// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { Score } from "@await-arcade/contract"
import { SidecarHost } from "./host"

type SidecarWindow = Window & {
  sidecar?: { fetch: (path: string, init?: RequestInit) => Promise<Response> }
}

let host: SidecarHost | undefined

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  })
}

function installSidecar(
  handler: (path: string, body: Record<string, unknown>) => unknown,
): { calls: Array<{ path: string; body: Record<string, unknown> }> } {
  const calls: Array<{ path: string; body: Record<string, unknown> }> = []
  ;(window as SidecarWindow).sidecar = {
    fetch: async (path, init) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>
      calls.push({ path, body })
      return jsonResponse(handler(path, body))
    },
  }
  return { calls }
}

function score(value: number, ranked = true): Score {
  return { value, type: "higher", won: false, ranked }
}

function makeRun(options: { gameId?: string; modeId?: string; runId?: string } = {}) {
  const gameId = options.gameId ?? "game"
  const modeId = options.modeId ?? "solo"
  return {
    gameId,
    modeId,
    ...(options.runId !== undefined ? { runId: options.runId } : {}),
    score: score(10),
    replay: {
      version: 1,
      gameId,
      gameVersion: "1.0.0",
      frameworkVersion: "0.1.0",
      modeId,
      seed: 7,
      kind: "turn",
      durationMs: 10,
      inputs: [],
    },
  } as never
}

beforeEach(() => {
  try {
    window.localStorage.clear()
  } catch {
    // Ignore if storage is unavailable in the test environment.
  }
  delete (window as SidecarWindow).sidecar
})

afterEach(() => {
  delete (window as SidecarWindow).sidecar
  host = undefined
  try {
    window.localStorage.clear()
  } catch {
    // Ignore.
  }
})

describe("SidecarHost", () => {
  it("forwards seed start/board/status and keeps seed bests out of local PB cache", async () => {
    const startResult = {
      seed: 77,
      runId: "run-77",
      gameVersion: "1.0.0",
      seedKey: "game:solo:1.0.0:seed:77",
      ranked: false,
      attemptsUsed: 1,
      attemptsLeft: 0,
      expiresAt: 999,
    }
    const statusResult = {
      gameId: "game",
      modeId: "solo",
      gameVersion: "1.0.0",
      seed: 77,
      seedKey: "game:solo:1.0.0:seed:77",
      playerId: "p1",
      entry: {
        playerId: "p1",
        displayName: "P One",
        achievedAt: 5,
        ghostId: "abcdefabcdefabcdefabcdef",
        xpRank: 2,
        xpLevel: 3,
        score: {
          value: 40,
          type: "higher",
          won: true,
          ranked: true,
          detail: { keep: "yes", nested: { drop: true } },
        },
      },
      attemptsUsed: 1,
      attemptsLeft: 0,
      nextRunRanked: false,
    }
    const { calls } = installSidecar((path) => {
      if (path === "/api/start") return startResult
      if (path === "/api/seed-board") {
        return {
          gameId: "game",
          modeId: "solo",
          gameVersion: "1.0.0",
          seed: 77,
          seedKey: "game:solo:1.0.0:seed:77",
          period: "seed",
          entries: [
            {
              playerId: "p1",
              displayName: "P One",
              achievedAt: 5,
              ghostId: "abcdefabcdefabcdefabcdef",
              xpRank: 2,
              xpLevel: 3,
              score: { value: 40, type: "higher", won: true, ranked: true },
            },
            { playerId: 7, score: { value: "bad", type: "higher" } },
          ],
        }
      }
      if (path === "/api/seed-status") return statusResult
      if (path === "/api/submit") {
        return { ok: true, best: score(50), seedKey: "game:solo:1.0.0:seed:77" }
      }
      throw new Error(`unexpected path ${path}`)
    })

    host = new SidecarHost()
    const started = await host.start({
      gameId: "game",
      modeId: "solo",
      seed: 77,
      ghostId: "abcdefabcdefabcdefabcdef",
    })
    expect(started).toEqual(startResult)
    expect(calls[0]).toEqual({
      path: "/api/start",
      body: {
        gameId: "game",
        modeId: "solo",
        seed: 77,
        ghostId: "abcdefabcdefabcdefabcdef",
      },
    })

    const board = await host.seedBoard({
      gameId: "game",
      modeId: "solo",
      seed: 77,
      version: "1.0.0",
    })
    expect(calls[1]).toEqual({
      path: "/api/seed-board",
      body: {
        gameId: "game",
        modeId: "solo",
        seed: 77,
        version: "1.0.0",
      },
    })
    expect(board.entries).toHaveLength(1)
    expect(board.entries[0]).toMatchObject({ playerId: "p1", xpRank: 2, xpLevel: 3 })

    const status = await host.seedStatus({ gameId: "game", modeId: "solo", seed: 77 })
    expect(calls[2]).toEqual({
      path: "/api/seed-status",
      body: { gameId: "game", modeId: "solo", seed: 77 },
    })
    expect(status).toMatchObject({
      gameId: "game",
      seed: 77,
      attemptsUsed: 1,
      attemptsLeft: 0,
      nextRunRanked: false,
    })
    expect(status.entry).toMatchObject({
      playerId: "p1",
      displayName: "P One",
      xpRank: 2,
      xpLevel: 3,
      score: {
        value: 40,
        type: "higher",
        won: true,
        ranked: true,
        detail: { keep: "yes" },
      },
    })
    expect(status.entry?.score.detail).not.toHaveProperty("nested")

    const submitted = await host.submit(
      makeRun({ gameId: "game", modeId: "solo", runId: "run-77" }),
    )
    expect(submitted).toMatchObject({ ok: true })
    expect(host.storage.get<Score>("best.game.solo")).toBeUndefined()
  })
})
