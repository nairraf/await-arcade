// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { Score } from "@await-arcade/contract"
import { OpenCodeEmbedHost } from "./host"

type BridgeWindow = Window & { opencode?: { postMessage: (payload: unknown) => void } }

let host: OpenCodeEmbedHost | undefined
let posted: unknown[] = []

function bridgeWindow(): BridgeWindow {
  return window as BridgeWindow
}

function installBridge(): ReturnType<typeof vi.fn> {
  const postMessage = vi.fn((payload: unknown) => {
    posted.push(payload)
  })
  bridgeWindow().opencode = { postMessage }
  return postMessage
}

function dispatchMessage(payload: unknown): void {
  window.dispatchEvent(new CustomEvent("opencode:message", { detail: payload }))
}

function messagesOfType(type: string): Record<string, unknown>[] {
  return posted.filter(
    (message): message is Record<string, unknown> =>
      typeof message === "object" &&
      message !== null &&
      (message as Record<string, unknown>).type === type,
  )
}

function lastRpc(): Record<string, unknown> {
  const calls = messagesOfType("rpc:req")
  const call = calls[calls.length - 1]
  if (!call) throw new Error("expected an rpc:req message")
  return call
}

function respondRpc(id: unknown, result: unknown): void {
  dispatchMessage({ type: "rpc:res", id, ok: true, result })
}

function score(value: number, ranked = true): Score {
  return { value, type: "higher", won: false, ranked }
}

function makeRun(options: {
  readonly gameId?: string
  readonly modeId?: string
  readonly runId?: string
  readonly ranked?: boolean
} = {}) {
  const gameId = options.gameId ?? "game"
  const modeId = options.modeId ?? "solo"
  return {
    gameId,
    modeId,
    ...(options.runId !== undefined ? { runId: options.runId } : {}),
    score: score(10, options.ranked ?? true),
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
      stateHash: "hash",
    },
  } as never
}

beforeEach(() => {
  posted = []
  try {
    window.localStorage.clear()
  } catch {
    // happy-dom's storage should be available; ignore if not.
  }
  delete bridgeWindow().opencode
})

afterEach(() => {
  host?.destroy()
  host = undefined
  delete bridgeWindow().opencode
  vi.useRealTimers()
  try {
    window.localStorage.clear()
  } catch {
    // Ignore.
  }
})

describe("OpenCodeEmbedHost", () => {
  it("queues outbound messages until window.opencode.postMessage exists", () => {
    vi.useFakeTimers()
    host = new OpenCodeEmbedHost()
    host.hello()
    host.openExternal("https://github.com/login/device")
    host.copyText("ABCD-1234")
    expect(posted).toHaveLength(0)

    installBridge()
    vi.advanceTimersByTime(25)
    expect(posted).toEqual([
      { type: "embed:hello" },
      { type: "system:openExternal", url: "https://github.com/login/device" },
      { type: "system:copyText", text: "ABCD-1234" },
    ])
  })

  it("flushes queued messages when host:init arrives", () => {
    host = new OpenCodeEmbedHost()
    host.openExternal("https://example.com/help")
    installBridge()
    dispatchMessage({ type: "host:init", storage: {} })
    expect(posted).toContainEqual({
      type: "system:openExternal",
      url: "https://example.com/help",
    })
  })

  it("hydrates storage and audio from host:init, then writes through", () => {
    installBridge()
    host = new OpenCodeEmbedHost()
    const localScore = score(100)
    dispatchMessage({
      type: "host:init",
      storage: {
        "ui.theme": JSON.stringify("dark"),
        "audio.muted": "true",
        "best.game.solo": JSON.stringify(localScore),
      },
    })

    expect(host.storage.get<string>("ui.theme")).toBe("dark")
    expect(host.storage.get<Score>("best.game.solo")).toEqual(localScore)
    expect(host.audio.muted()).toBe(true)

    posted = []
    host.storage.set("autoPause", true)
    expect(posted).toContainEqual({ type: "storage:set", key: "autoPause", value: "true" })
    host.storage.remove("ui.theme")
    expect(posted).toContainEqual({ type: "storage:remove", key: "ui.theme" })
    expect(host.storage.get("ui.theme")).toBeUndefined()
  })

  it("hydrates only once and notifies onInit listeners once", () => {
    installBridge()
    host = new OpenCodeEmbedHost()
    const listener = vi.fn()
    host.onInit(listener)

    dispatchMessage({
      type: "host:init",
      storage: { "ui.theme": JSON.stringify("dark") },
    })
    host.storage.set("ui.theme", "light")
    dispatchMessage({
      type: "host:init",
      storage: { "ui.theme": JSON.stringify("dark") },
    })

    expect(listener).toHaveBeenCalledTimes(1)
    expect(listener).toHaveBeenCalledWith({ "ui.theme": JSON.stringify("dark") })
    expect(host.storage.get<string>("ui.theme")).toBe("light")
  })

  it("applies a late host:init after a standalone fallback and ignores later duplicates", () => {
    installBridge()
    host = new OpenCodeEmbedHost()
    const listener = vi.fn()
    host.onInit(listener)

    // Standalone fallback mounts without a host snapshot.
    host.hydrateStorage({})
    host.storage.set("ui.theme", "light")
    expect(host.storage.get<string>("ui.theme")).toBe("light")
    expect(listener).not.toHaveBeenCalled()

    // A slow real host:init still applies the persisted snapshot.
    dispatchMessage({
      type: "host:init",
      storage: { "ui.theme": JSON.stringify("dark"), "audio.muted": "true" },
    })
    expect(listener).toHaveBeenCalledTimes(1)
    expect(listener).toHaveBeenCalledWith({
      "ui.theme": JSON.stringify("dark"),
      "audio.muted": "true",
    })
    expect(host.storage.get<string>("ui.theme")).toBe("dark")
    expect(host.audio.muted()).toBe(true)

    // Later local writes survive a second host:init.
    host.storage.set("ui.theme", "light")
    dispatchMessage({
      type: "host:init",
      storage: { "ui.theme": JSON.stringify("dark"), "audio.muted": "true" },
    })
    expect(listener).toHaveBeenCalledTimes(1)
    expect(host.storage.get<string>("ui.theme")).toBe("light")
  })

  it("correlates RPC responses by id and rejects error responses", async () => {
    installBridge()
    host = new OpenCodeEmbedHost()

    const authPromise = host.authState()
    const startPromise = host.start({ gameId: "brickstorm", modeId: "classic" })
    const calls = messagesOfType("rpc:req")
    expect(calls).toHaveLength(2)
    expect(calls[0]).toMatchObject({ method: "authStatus", input: {} })
    expect(calls[1]).toMatchObject({
      method: "start",
      input: { gameId: "brickstorm", modeId: "classic" },
    })
    const authId = calls[0]?.id
    const startId = calls[1]?.id
    expect(authId).not.toBe(startId)

    respondRpc(startId, { seed: 99, runId: "run-9" })
    respondRpc(authId, { signedIn: false })
    await expect(authPromise).resolves.toEqual({ signedIn: false })
    await expect(startPromise).resolves.toEqual({ seed: 99, runId: "run-9" })

    const failed = host.daily()
    const failedId = lastRpc().id
    dispatchMessage({ type: "rpc:res", id: failedId, ok: false, error: "boom" })
    await expect(failed).rejects.toThrow("boom")
  })

  it("times out pending RPC calls after 30 seconds", async () => {
    vi.useFakeTimers()
    installBridge()
    host = new OpenCodeEmbedHost()
    const pending = host.daily()
    const expectation = expect(pending).rejects.toThrow("RPC daily timed out")
    await vi.advanceTimersByTimeAsync(30_000)
    await expectation
  })

  it("never calls RPC from submit() when a run is unranked or has no runId", async () => {
    installBridge()
    host = new OpenCodeEmbedHost()

    const lost = await host.submit(makeRun({ runId: "run-1", ranked: false }))
    expect(lost).toEqual({ ok: false, reason: "this run is not ranked" })
    expect(messagesOfType("rpc:req")).toHaveLength(0)

    const local = await host.submit(makeRun({ ranked: true }))
    expect(local.ok).toBe(true)
    expect(messagesOfType("rpc:req")).toHaveLength(0)
  })

  it("submits ranked runs and caches non-daily bests", async () => {
    installBridge()
    host = new OpenCodeEmbedHost()
    const best = score(50)
    const pending = host.submit(
      makeRun({ gameId: "brickstorm", modeId: "classic", runId: "run-5", ranked: true }),
    )
    const request = lastRpc()
    expect(request).toMatchObject({
      method: "submit",
      input: { runId: "run-5", replay: expect.any(Object) },
    })
    respondRpc(request.id, { ok: true, best })
    await expect(pending).resolves.toEqual({ ok: true, best })
    expect(host.storage.get<Score>("best.brickstorm.classic")).toEqual(best)

    const dailyPending = host.submit(
      makeRun({ gameId: "brickstorm", modeId: "classic", runId: "run-6", ranked: true }),
    )
    const dailyRequest = lastRpc()
    respondRpc(dailyRequest.id, { ok: true, best: score(70), challengeId: "daily-1" })
    await expect(dailyPending).resolves.toMatchObject({ ok: true, challengeId: "daily-1" })
    expect(host.storage.get<Score>("best.brickstorm.classic")).toEqual(best)
  })

  it("merges loadBest with hydrated local bests", async () => {
    installBridge()
    host = new OpenCodeEmbedHost()
    const local = score(100)
    dispatchMessage({
      type: "host:init",
      storage: { "best.game.solo": JSON.stringify(local) },
    })

    const worse = host.loadBest("game", "solo")
    let request = lastRpc()
    expect(request).toMatchObject({
      method: "best",
      input: { gameId: "game", modeId: "solo" },
    })
    respondRpc(request.id, { best: score(50) })
    await expect(worse).resolves.toEqual(local)

    const remote = score(200)
    const better = host.loadBest("game", "solo")
    request = lastRpc()
    respondRpc(request.id, { best: remote })
    await expect(better).resolves.toEqual(remote)
    expect(host.storage.get<Score>("best.game.solo")).toEqual(remote)
  })

  it("throws startDaily errors and returns successful daily starts", async () => {
    installBridge()
    host = new OpenCodeEmbedHost()

    const failing = host.startDaily("challenge-1")
    const request = lastRpc()
    expect(request).toMatchObject({
      method: "dailyStart",
      input: { challengeId: "challenge-1" },
    })
    respondRpc(request.id, { ok: false, error: "Sign in again to play the daily." })
    await expect(failing).rejects.toThrow("Sign in again to play the daily.")

    const ok = host.startDaily("challenge-2")
    const second = lastRpc()
    const daily = {
      ok: true,
      runId: "r1",
      seed: 3,
      challengeId: "challenge-2",
      attempt: 1,
      attemptsLeft: 2,
    }
    respondRpc(second.id, daily)
    await expect(ok).resolves.toEqual(daily)
  })

  it("forwards seed start inputs, all StartRunResult fields, and seed board/status RPCs", async () => {
    installBridge()
    host = new OpenCodeEmbedHost()

    const pendingStart = host.start({
      gameId: "game",
      modeId: "solo",
      seed: 55,
      ghostId: "abcdefabcdefabcdefabcdef",
      anchored: true,
    })
    const startRequest = lastRpc()
    expect(startRequest).toMatchObject({
      method: "start",
      input: {
        gameId: "game",
        modeId: "solo",
        seed: 55,
        ghostId: "abcdefabcdefabcdefabcdef",
        anchored: true,
      },
    })
    const startResult = {
      seed: 55,
      runId: "run-55",
      gameVersion: "1.0.0",
      seedKey: "game:solo:1.0.0:seed:55:anchor",
      ranked: false,
      attemptsUsed: 1,
      attemptsLeft: 0,
      anchor: { type: "reveal", x: 1, y: 2 },
      expiresAt: 12345,
    }
    respondRpc(startRequest.id, startResult)
    await expect(pendingStart).resolves.toEqual(startResult)

    const pendingBoard = host.seedBoard({
      gameId: "game",
      modeId: "solo",
      seed: 55,
      version: "1.0.0",
      anchored: true,
    })
    const boardRequest = lastRpc()
    expect(boardRequest).toMatchObject({
      method: "seedBoard",
      input: {
        gameId: "game",
        modeId: "solo",
        seed: 55,
        version: "1.0.0",
        anchored: true,
      },
    })
    respondRpc(boardRequest.id, {
      gameId: "game",
      modeId: "solo",
      gameVersion: "1.0.0",
      seed: 55,
      seedKey: "game:solo:1.0.0:seed:55:anchor",
      anchored: true,
      period: "seed",
      entries: [
        {
          playerId: "p1",
          displayName: "P One",
          achievedAt: 10,
          ghostId: "abcdefabcdefabcdefabcdef",
          xpRank: 1,
          xpLevel: 2,
          score: { value: 50, type: "higher", won: true, ranked: true },
        },
        { playerId: 42, score: { value: "bad", type: "higher" } },
      ],
    })
    const seedBoard = await pendingBoard
    expect(seedBoard.entries).toHaveLength(1)
    expect(seedBoard.entries[0]).toMatchObject({
      playerId: "p1",
      displayName: "P One",
      xpRank: 1,
      xpLevel: 2,
    })

    const pendingStatus = host.seedStatus({ gameId: "game", modeId: "solo", seed: 55 })
    const statusRequest = lastRpc()
    expect(statusRequest).toMatchObject({
      method: "seedStatus",
      input: { gameId: "game", modeId: "solo", seed: 55 },
    })
    const status = {
      gameId: "game",
      modeId: "solo",
      gameVersion: "1.0.0",
      seed: 55,
      seedKey: "game:solo:1.0.0:seed:55",
      anchored: false,
      playerId: "p1",
      attemptsUsed: 0,
      attemptsLeft: 1,
      nextRunRanked: true,
    }
    respondRpc(statusRequest.id, status)
    await expect(pendingStatus).resolves.toEqual(status)
  })

  it("keeps seed bests out of the local personal-best cache", async () => {
    installBridge()
    host = new OpenCodeEmbedHost()
    const pending = host.submit(
      makeRun({ gameId: "game", modeId: "solo", runId: "run-seed", ranked: true }),
    )
    const request = lastRpc()
    respondRpc(request.id, {
      ok: true,
      best: score(80),
      seedKey: "game:solo:1.0.0:seed:7",
    })
    await expect(pending).resolves.toMatchObject({ ok: true })
    expect(host.storage.get<Score>("best.game.solo")).toBeUndefined()
  })

  it("delivers attention pushes to listeners and ignores malformed events", () => {
    installBridge()
    host = new OpenCodeEmbedHost()
    const listener = vi.fn()
    const unsubscribe = host.onAgentAttention(listener)

    dispatchMessage({ type: "attention", event: { reason: "reply" } })
    dispatchMessage({ type: "attention", event: { reason: "prompt" } })
    dispatchMessage({ type: "attention", event: { reason: "nope" } })
    dispatchMessage({ type: "attention", event: null })
    expect(listener).toHaveBeenCalledTimes(2)
    expect(listener).toHaveBeenNthCalledWith(1, { reason: "reply" })
    expect(listener).toHaveBeenNthCalledWith(2, { reason: "prompt" })

    unsubscribe()
    dispatchMessage({ type: "attention", event: { reason: "reply" } })
    expect(listener).toHaveBeenCalledTimes(2)
  })

  it("destroy rejects pending RPCs and stops listening", async () => {
    installBridge()
    const instance = new OpenCodeEmbedHost()
    host = instance
    const pending = instance.daily()
    const expectation = expect(pending).rejects.toThrow("Host destroyed")
    instance.destroy()
    await expectation

    host = undefined
    const listener = vi.fn()
    instance.onAgentAttention(listener)
    dispatchMessage({ type: "attention", event: { reason: "reply" } })
    expect(listener).not.toHaveBeenCalled()
  })
})
