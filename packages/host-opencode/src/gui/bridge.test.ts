import { describe, expect, it, vi } from "vitest"
import {
  createBridgeHandler,
  type BridgeDeps,
  type BridgeStorage,
  type RpcResponseLike,
} from "./bridge"
import {
  MAX_CLIPBOARD_BYTES,
  MAX_STORAGE_KEYS,
  MAX_STORAGE_VALUE_BYTES,
  type HostToEmbedMessage,
} from "../protocol"

function makeHarness(options: {
  readonly initial?: Record<string, string>
  readonly rpc?: (rpcId: string, method: string, input: Record<string, unknown>, opts: { server: "local" }) => Promise<RpcResponseLike>
} = {}) {
  const store = new Map<string, string>(Object.entries(options.initial ?? {}))
  const storage: BridgeStorage = {
    snapshot: () => Object.fromEntries(store),
    set: (key, value) => {
      store.set(key, value)
    },
    remove: (key) => {
      store.delete(key)
    },
  }
  const sent: HostToEmbedMessage[] = []
  const rpc =
    options.rpc ??
    vi.fn(async () => ({ ok: true, status: 200, json: { output: {} } }))
  const openExternal = vi.fn()
  const copyText = vi.fn()
  const deps: BridgeDeps = {
    apiId: "await-arcade.api",
    rpc,
    storage,
    openExternal,
    copyText,
    send: (message) => {
      sent.push(message)
    },
  }
  return {
    handler: createBridgeHandler(deps),
    sent,
    store,
    rpc,
    openExternal,
    copyText,
  }
}

describe("window bridge handler", () => {
  it("unwraps { output } RPC responses and targets the local server", async () => {
    const h = makeHarness({
      rpc: vi.fn(async () => ({
        ok: true,
        status: 200,
        json: { output: { seed: 42, runId: "run-1" } },
      })),
    })
    await h.handler({
      type: "rpc:req",
      id: 7,
      method: "start",
      input: { gameId: "brickstorm", modeId: "classic" },
    })
    expect(h.rpc).toHaveBeenCalledWith(
      "await-arcade.api",
      "start",
      { gameId: "brickstorm", modeId: "classic" },
      { server: "local" },
    )
    expect(h.sent).toEqual([
      { type: "rpc:res", id: 7, ok: true, result: { seed: 42, runId: "run-1" } },
    ])
  })

  it("passes raw JSON through when it has no output key", async () => {
    const h = makeHarness({
      rpc: vi.fn(async () => ({ ok: true, status: 200, json: { signedIn: false } })),
    })
    await h.handler({ type: "rpc:req", id: 3, method: "authStatus" })
    expect(h.rpc).toHaveBeenCalledWith("await-arcade.api", "authStatus", {}, { server: "local" })
    expect(h.sent).toEqual([
      { type: "rpc:res", id: 3, ok: true, result: { signedIn: false } },
    ])
  })

  it("propagates HTTP and thrown RPC errors", async () => {
    const failed = makeHarness({
      rpc: vi.fn(async () => ({ ok: false, status: 500, error: "rpc.internal" })),
    })
    await failed.handler({ type: "rpc:req", id: 1, method: "daily", input: {} })
    expect(failed.rpc).toHaveBeenCalledTimes(1)
    expect(failed.sent).toEqual([
      { type: "rpc:res", id: 1, ok: false, error: "rpc.internal" },
    ])

    const statusOnly = makeHarness({
      rpc: vi.fn(async () => ({ ok: false, status: 503 })),
    })
    await statusOnly.handler({ type: "rpc:req", id: 2, method: "daily", input: {} })
    expect(statusOnly.rpc).toHaveBeenCalledTimes(1)
    expect(statusOnly.sent).toEqual([
      { type: "rpc:res", id: 2, ok: false, error: "RPC daily failed (HTTP 503)" },
    ])

    const thrown = makeHarness({
      rpc: vi.fn(async () => {
        throw new Error("network down")
      }),
    })
    await thrown.handler({ type: "rpc:req", id: 4, method: "board", input: {} })
    expect(thrown.rpc).toHaveBeenCalledTimes(1)
    expect(thrown.sent).toEqual([
      { type: "rpc:res", id: 4, ok: false, error: "network down" },
    ])
  })

  it("retries briefly while OpenCode lazily re-registers the plugin server half", async () => {
    vi.useFakeTimers()
    try {
      const unavailable: RpcResponseLike = {
        ok: false,
        status: 400,
        error: "RPC is unavailable: await-arcade.api",
      }
      const rpc = vi
        .fn()
        .mockResolvedValueOnce(unavailable)
        .mockResolvedValueOnce(unavailable)
        .mockResolvedValueOnce({ ok: true, status: 200, json: { output: { ok: true } } })
      const h = makeHarness({ rpc })
      const pending = h.handler({ type: "rpc:req", id: 5, method: "submit", input: {} })
      await vi.advanceTimersByTimeAsync(150)
      expect(rpc).toHaveBeenCalledTimes(2)
      await vi.advanceTimersByTimeAsync(300)
      await pending
      expect(rpc).toHaveBeenCalledTimes(3)
      expect(h.sent).toEqual([
        { type: "rpc:res", id: 5, ok: true, result: { ok: true } },
      ])
    } finally {
      vi.useRealTimers()
    }
  })

  it("retries thrown unavailable RPC errors and surfaces the final failure", async () => {
    vi.useFakeTimers()
    try {
      const rpc = vi.fn(async () => {
        throw new Error("RPC is unavailable: await-arcade.api")
      })
      const h = makeHarness({ rpc })
      const pending = h.handler({ type: "rpc:req", id: 6, method: "submit", input: {} })
      await vi.advanceTimersByTimeAsync(2_050)
      await pending
      expect(rpc).toHaveBeenCalledTimes(5)
      expect(h.sent).toEqual([
        { type: "rpc:res", id: 6, ok: false, error: "RPC is unavailable: await-arcade.api" },
      ])
    } finally {
      vi.useRealTimers()
    }
  })

  it("does not retry unavailable errors for another API id", async () => {
    const rpc = vi.fn(async () => ({
      ok: false,
      status: 400,
      error: "RPC is unavailable: await-arcade-dev.api",
    }))
    const h = makeHarness({ rpc })
    await h.handler({ type: "rpc:req", id: 8, method: "daily", input: {} })
    expect(rpc).toHaveBeenCalledTimes(1)
    expect(h.sent).toEqual([
      {
        type: "rpc:res",
        id: 8,
        ok: false,
        error: "RPC is unavailable: await-arcade-dev.api",
      },
    ])
  })

  it("rejects methods outside the allowlist and malformed inputs", async () => {
    const h = makeHarness()
    await h.handler({ type: "rpc:req", id: 1, method: "status", input: {} })
    expect(h.rpc).not.toHaveBeenCalled()
    expect(h.sent).toEqual([
      { type: "rpc:res", id: 1, ok: false, error: "Unsupported RPC method" },
    ])

    await h.handler({ type: "rpc:req", id: 2, method: "daily", input: [] })
    expect(h.rpc).not.toHaveBeenCalled()
    expect(h.sent[1]).toEqual({
      type: "rpc:res",
      id: 2,
      ok: false,
      error: "Invalid RPC input",
    })
  })

  it("re-sends host:init on embed:hello", async () => {
    const h = makeHarness({
      initial: { "ui.theme": JSON.stringify("light") },
    })
    await h.handler({ type: "embed:hello" })
    expect(h.sent).toEqual([
      { type: "host:init", storage: { "ui.theme": JSON.stringify("light") } },
    ])
  })

  it("persists valid storage writes and removes and enforces guards", async () => {
    const h = makeHarness()
    await h.handler({ type: "storage:set", key: "ui.theme", value: JSON.stringify("dark") })
    expect(h.store.get("ui.theme")).toBe(JSON.stringify("dark"))

    await h.handler({ type: "storage:set", key: "__proto__", value: "1" })
    await h.handler({ type: "storage:set", key: "constructor", value: "1" })
    await h.handler({ type: "storage:set", key: "", value: "1" })
    await h.handler({ type: "storage:set", key: "ok", value: 5 })
    await h.handler({
      type: "storage:set",
      key: "huge",
      value: "x".repeat(MAX_STORAGE_VALUE_BYTES + 1),
    })
    expect([...h.store.keys()]).toEqual(["ui.theme"])

    await h.handler({ type: "storage:remove", key: "ui.theme" })
    expect(h.store.has("ui.theme")).toBe(false)
  })

  it("caps the number of stored keys but allows overwriting existing keys", async () => {
    const initial: Record<string, string> = {}
    for (let index = 0; index < MAX_STORAGE_KEYS; index += 1) initial[`key.${index}`] = "1"
    const h = makeHarness({ initial })
    await h.handler({ type: "storage:set", key: "key.0", value: "2" })
    expect(h.store.get("key.0")).toBe("2")
    await h.handler({ type: "storage:set", key: "overflow", value: "1" })
    expect(h.store.has("overflow")).toBe(false)
    expect(h.store.size).toBe(MAX_STORAGE_KEYS)
  })

  it("validates external URLs and clipboard text", async () => {
    const h = makeHarness()
    await h.handler({ type: "system:openExternal", url: "https://github.com/login/device" })
    await h.handler({ type: "system:openExternal", url: "http://example.com" })
    await h.handler({ type: "system:openExternal", url: "javascript:alert(1)" })
    await h.handler({ type: "system:openExternal", url: "file:///etc/passwd" })
    await h.handler({ type: "system:openExternal", url: "data:text/html,hi" })
    expect(h.openExternal).toHaveBeenCalledTimes(1)
    expect(h.openExternal).toHaveBeenCalledWith("https://github.com/login/device")

    await h.handler({ type: "system:copyText", text: "ABCD-1234" })
    await h.handler({ type: "system:copyText", text: "x".repeat(MAX_CLIPBOARD_BYTES + 1) })
    await h.handler({ type: "system:copyText", text: 42 })
    expect(h.copyText).toHaveBeenCalledTimes(1)
    expect(h.copyText).toHaveBeenCalledWith("ABCD-1234")
  })

  it("ignores malformed and unknown payloads", async () => {
    const h = makeHarness()
    await h.handler(null)
    await h.handler("hello")
    await h.handler([])
    await h.handler({})
    await h.handler({ type: "unknown" })
    await h.handler({ type: "rpc:req", id: "x", method: "daily", input: {} })
    expect(h.sent).toEqual([])
    expect(h.rpc).not.toHaveBeenCalled()
  })
})
