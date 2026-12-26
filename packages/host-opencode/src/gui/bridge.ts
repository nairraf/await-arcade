import {
  isPlainObject,
  isRpcMethod,
  isSafeExternalUrl,
  isValidClipboardText,
  isValidStorageKey,
  isValidStorageValue,
  MAX_STORAGE_KEYS,
  sanitiseStorageSnapshot,
  type HostToEmbedMessage,
} from "../protocol"

export interface RpcResponseLike {
  readonly ok: boolean
  readonly status: number
  readonly json?: unknown
  readonly error?: string
}

export interface BridgeStorage {
  snapshot(): Record<string, string>
  set(key: string, value: string): void
  remove(key: string): void
}

export interface BridgeDeps {
  readonly apiId: string
  readonly rpc: (
    rpcId: string,
    method: string,
    input: Record<string, unknown>,
    options: { server: "local" },
  ) => Promise<RpcResponseLike>
  readonly storage: BridgeStorage
  readonly openExternal: (url: string) => void
  readonly copyText: (text: string) => void
  readonly send: (message: HostToEmbedMessage) => void
}

function errorMessage(error: unknown): string {
  if (error instanceof Error && error.message) return error.message
  if (typeof error === "string" && error.length > 0) return error
  return "Unknown error"
}

/**
 * OpenCode evicts idle location services and lazily re-registers plugin server
 * halves on the next request. An RPC that lands in that ~50 ms window gets a
 * 400 `RPC is unavailable: <apiId>` before our handler exists. Retry briefly
 * instead of losing a finished run (or failing to start one).
 */
const RPC_RETRY_DELAYS_MS = [150, 300, 600, 1000] as const

function isUnavailableRpc(error: string, apiId: string): boolean {
  return error === `RPC is unavailable: ${apiId}`
}

function retryDelayFor(attempt: number, error: string, apiId: string): number | undefined {
  const delay = RPC_RETRY_DELAYS_MS[attempt]
  return delay !== undefined && isUnavailableRpc(error, apiId) ? delay : undefined
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms)
  })
}

function unwrapRpcResult(json: unknown): unknown {
  if (json !== null && typeof json === "object" && "output" in json) {
    return (json as { output: unknown }).output
  }
  return json
}

/**
 * Route embed messages to the window half's services. The handler owns every
 * boundary check: sender filtering happens in init.ts before this is called.
 */
export function createBridgeHandler(deps: BridgeDeps): (payload: unknown) => Promise<void> | void {
  const sendInit = (): void => {
    deps.send({ type: "host:init", storage: sanitiseStorageSnapshot(deps.storage.snapshot()) })
  }

  const handleRpc = async (id: number, payload: Record<string, unknown>): Promise<void> => {
    if (!isRpcMethod(payload.method)) {
      deps.send({ type: "rpc:res", id, ok: false, error: "Unsupported RPC method" })
      return
    }
    const method = payload.method
    const input = payload.input === undefined ? {} : payload.input
    if (!isPlainObject(input)) {
      deps.send({ type: "rpc:res", id, ok: false, error: "Invalid RPC input" })
      return
    }

    try {
      let res: RpcResponseLike | undefined
      for (let attempt = 0; ; attempt += 1) {
        try {
          res = await deps.rpc(deps.apiId, method, input, { server: "local" })
        } catch (error) {
          const delay = retryDelayFor(attempt, errorMessage(error), deps.apiId)
          if (delay !== undefined) {
            await wait(delay)
            continue
          }
          throw error
        }
        if (res.ok) break
        const delay = retryDelayFor(attempt, res.error ?? "", deps.apiId)
        if (delay !== undefined) {
          await wait(delay)
          continue
        }
        break
      }
      if (!res) {
        deps.send({ type: "rpc:res", id, ok: false, error: `RPC ${method} failed` })
        return
      }
      if (!res.ok) {
        deps.send({
          type: "rpc:res",
          id,
          ok: false,
          error: res.error || `RPC ${method} failed (HTTP ${res.status})`,
        })
        return
      }
      const result = unwrapRpcResult(res.json)
      deps.send({ type: "rpc:res", id, ok: true, result })
    } catch (error) {
      deps.send({ type: "rpc:res", id, ok: false, error: errorMessage(error) })
    }
  }

  return (payload: unknown): Promise<void> | void => {
    if (!isPlainObject(payload) || typeof payload.type !== "string") return

    switch (payload.type) {
      case "embed:hello":
        sendInit()
        return

      case "rpc:req": {
        const id = payload.id
        if (typeof id !== "number" || !Number.isInteger(id) || id < 0) return
        return handleRpc(id, payload)
      }

      case "storage:set": {
        const key = payload.key
        const value = payload.value
        if (!isValidStorageKey(key) || !isValidStorageValue(value)) return
        const current = deps.storage.snapshot()
        if (!Object.prototype.hasOwnProperty.call(current, key) && Object.keys(current).length >= MAX_STORAGE_KEYS) {
          return
        }
        deps.storage.set(key, value)
        return
      }

      case "storage:remove": {
        const key = payload.key
        if (!isValidStorageKey(key)) return
        deps.storage.remove(key)
        return
      }

      case "system:openExternal": {
        const url = payload.url
        if (!isSafeExternalUrl(url)) return
        deps.openExternal(url)
        return
      }

      case "system:copyText": {
        const text = payload.text
        if (!isValidClipboardText(text)) return
        deps.copyText(text)
        return
      }

      default:
        return
    }
  }
}
