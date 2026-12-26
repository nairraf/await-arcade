import type {
  AgentAttentionEvent,
  ArcadeProfile,
  AuthPoll,
  AuthState,
  BoardEntry,
  DailyChallenge,
  DailyStart,
  DeviceFlow,
  GhostRun,
  RunResult,
  Score,
  SeedBoard,
  SeedQuery,
  SeedStatus,
  StartRunInput,
  StartRunResult,
  SubmitResult,
} from "@await-arcade/contract"
import { LocalHost, normaliseBoard } from "@await-arcade/shell"
import { hostName } from "../profile.js"
import {
  sanitiseStorageSnapshot,
  type EmbedToHostMessage,
  type RpcMethod,
} from "../protocol"

interface OpenCodeWindowBridge {
  postMessage?: (payload: unknown) => void
}

type OpenCodeWindow = Window & { opencode?: OpenCodeWindowBridge }

interface PendingRpc {
  readonly resolve: (value: unknown) => void
  readonly reject: (error: Error) => void
  readonly timer: ReturnType<typeof setTimeout>
}

const RPC_TIMEOUT_MS = 30_000
const OUTBOUND_QUEUE_LIMIT = 64
const OUTBOUND_RETRY_MS = 25

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function browserLocalStorage(): Storage | undefined {
  if (typeof window === "undefined") return undefined
  try {
    return window.localStorage
  } catch {
    return undefined
  }
}

/**
 * The embed side of the game host. Gameplay stays entirely in the embedded
 * page; only RPC calls, storage writes and external link/clipboard actions cross
 * the postMessage bridge to the Psychoscript window half.
 */
export class OpenCodeEmbedHost extends LocalHost {
  private readonly attentionListeners = new Set<(event: AgentAttentionEvent) => void>()
  private readonly initListeners = new Set<(storage: Record<string, string>) => void>()
  private readonly rawStorage = new Map<string, string>()
  private readonly outboundQueue: EmbedToHostMessage[] = []
  private readonly pending = new Map<number, PendingRpc>()

  private nextRpcId = 1
  private flushTimer: ReturnType<typeof setInterval> | undefined
  private hostHydrated = false
  private hostSnapshot: Record<string, string> = {}
  private hydrating = false

  constructor() {
    super({ prefix: hostName, name: hostName })
    this.installBridgeStorage()
    if (typeof window !== "undefined") {
      window.addEventListener("opencode:message", this.handleMessage)
    }
  }

  /**
   * Replace LocalHost's storage methods in place. SimpleAudio holds this same
   * storage object, so hydrating and write-through keep audio.muted on the
   * bridge-backed store too.
   */
  private installBridgeStorage(): void {
    const storage = this.storage
    storage.get = <T,>(key: string): T | undefined => {
      const raw = this.readRaw(key)
      if (raw === undefined) return undefined
      try {
        return JSON.parse(raw) as T
      } catch {
        return undefined
      }
    }
    storage.set = <T,>(key: string, value: T): void => {
      let serialized: string | undefined
      try {
        serialized = JSON.stringify(value)
      } catch {
        return
      }
      if (serialized === undefined) {
        this.removeRaw(key)
        return
      }
      this.writeRaw(key, serialized)
    }
    storage.remove = (key: string): void => {
      this.removeRaw(key)
    }
  }

  private readRaw(key: string): string | undefined {
    const value = this.rawStorage.get(key)
    if (value !== undefined) return value
    if (this.hostHydrated) return undefined
    try {
      return browserLocalStorage()?.getItem(`${hostName}.${key}`) ?? undefined
    } catch {
      return undefined
    }
  }

  private writeRaw(key: string, value: string): void {
    this.rawStorage.set(key, value)
    if (!this.hostHydrated) {
      try {
        browserLocalStorage()?.setItem(`${hostName}.${key}`, value)
      } catch {
        // The isolated about:blank context has no usable localStorage.
      }
    }
    if (!this.hydrating) this.post({ type: "storage:set", key, value })
  }

  private removeRaw(key: string): void {
    this.rawStorage.delete(key)
    if (!this.hostHydrated) {
      try {
        browserLocalStorage()?.removeItem(`${hostName}.${key}`)
      } catch {
        // Ignore.
      }
    }
    if (!this.hydrating) this.post({ type: "storage:remove", key })
  }

  /**
   * Populate storage synchronously from the window half's snapshot. Only a real
   * host:init flips hostHydrated; a standalone fallback may also call this with
   * an empty snapshot without locking out the first real host:init.
   */
  hydrateStorage(snapshot: Record<string, string>): void {
    this.rawStorage.clear()
    for (const [key, value] of Object.entries(sanitiseStorageSnapshot(snapshot))) {
      this.rawStorage.set(key, value)
    }

    const rawMuted = this.rawStorage.get("audio.muted")
    let desiredMuted = false
    if (rawMuted !== undefined) {
      try {
        desiredMuted = JSON.parse(rawMuted) === true
      } catch {
        desiredMuted = false
      }
    }
    if (this.audio.muted() !== desiredMuted) {
      this.hydrating = true
      try {
        this.audio.toggle()
      } finally {
        this.hydrating = false
      }
    }
  }

  onInit(listener: (storage: Record<string, string>) => void): () => void {
    if (this.hostHydrated) {
      listener({ ...this.hostSnapshot })
      return () => undefined
    }
    this.initListeners.add(listener)
    return () => {
      this.initListeners.delete(listener)
    }
  }

  private getBridge(): OpenCodeWindowBridge | undefined {
    if (typeof window === "undefined") return undefined
    const bridge = (window as OpenCodeWindow).opencode
    if (!bridge || typeof bridge.postMessage !== "function") return undefined
    return bridge
  }

  private sendNow(message: EmbedToHostMessage): void {
    const bridge = this.getBridge()
    if (!bridge?.postMessage) throw new Error("OpenCode embed bridge is not ready")
    bridge.postMessage(message)
  }

  private post(message: EmbedToHostMessage): void {
    if (this.getBridge()) {
      try {
        this.sendNow(message)
        return
      } catch {
        // Fall through and queue for the retry loop.
      }
    }
    this.outboundQueue.push(message)
    while (this.outboundQueue.length > OUTBOUND_QUEUE_LIMIT) this.outboundQueue.shift()
    this.startFlushTimer()
  }

  private startFlushTimer(): void {
    if (this.flushTimer !== undefined) return
    this.flushTimer = setInterval(() => {
      this.flushQueue()
      if (this.outboundQueue.length === 0) this.stopFlushTimer()
    }, OUTBOUND_RETRY_MS)
  }

  private stopFlushTimer(): void {
    if (this.flushTimer === undefined) return
    clearInterval(this.flushTimer)
    this.flushTimer = undefined
  }

  private flushQueue(): void {
    if (this.outboundQueue.length === 0) {
      this.stopFlushTimer()
      return
    }
    if (!this.getBridge()) return
    while (this.outboundQueue.length > 0) {
      const message = this.outboundQueue[0]
      if (!message) break
      try {
        this.sendNow(message)
      } catch {
        break
      }
      this.outboundQueue.shift()
    }
    if (this.outboundQueue.length === 0) this.stopFlushTimer()
  }

  /** Send the handshake that asks the window half to re-send host:init. */
  hello(): void {
    this.post({ type: "embed:hello" })
  }

  /**
   * Keep OpenCode's embed message drain resolved within its 5s CDP answer
   * deadline. OpenCode 2.6.6 changed `Embeds.Message` draining to an
   * `awaitPromise` CDP call with a 60s safety timeout, but the browser-engine
   * transport still expects an answer within 5s and marks the engine hung.
   * A lightweight message every 2s resolves the wait before the deadline.
   */
  heartbeat(): void {
    this.post({ type: "embed:heartbeat" })
  }

  openExternal(url: string): void {
    this.post({ type: "system:openExternal", url })
  }

  copyText(text: string): void {
    this.post({ type: "system:copyText", text })
  }

  private call<T>(method: RpcMethod, input: Record<string, unknown> = {}): Promise<T> {
    const id = this.nextRpcId
    this.nextRpcId += 1
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        const pending = this.pending.get(id)
        if (!pending) return
        this.pending.delete(id)
        pending.reject(new Error(`RPC ${method} timed out`))
      }, RPC_TIMEOUT_MS)
      this.pending.set(id, {
        resolve: (value) => resolve(value as T),
        reject,
        timer,
      })
      this.post({ type: "rpc:req", id, method, input })
    })
  }

  private readonly handleMessage = (event: Event): void => {
    const detail = (event as CustomEvent<unknown>).detail
    if (!isRecord(detail) || typeof detail.type !== "string") return

    if (detail.type === "host:init") {
      const snapshot = sanitiseStorageSnapshot(detail.storage)
      const first = !this.hostHydrated
      if (first) {
        this.hostHydrated = true
        this.hostSnapshot = { ...snapshot }
        this.hydrateStorage(snapshot)
      }
      this.flushQueue()
      if (first) {
        for (const listener of [...this.initListeners]) listener({ ...this.hostSnapshot })
        this.initListeners.clear()
      }
      return
    }

    if (detail.type === "rpc:res") {
      const id = detail.id
      if (typeof id !== "number" || !Number.isInteger(id)) return
      const pending = this.pending.get(id)
      if (!pending) return
      clearTimeout(pending.timer)
      this.pending.delete(id)
      if (detail.ok === true) {
        pending.resolve(detail.result)
      } else {
        const error = typeof detail.error === "string" && detail.error.length > 0 ? detail.error : "RPC failed"
        pending.reject(new Error(error))
      }
      return
    }

    if (detail.type === "attention") {
      const event = detail.event
      if (!isRecord(event)) return
      const reason = event.reason
      if (reason !== "reply" && reason !== "prompt") return
      const attention: AgentAttentionEvent = { reason }
      for (const listener of [...this.attentionListeners]) listener(attention)
    }
  }

  destroy(): void {
    if (typeof window !== "undefined") {
      window.removeEventListener("opencode:message", this.handleMessage)
    }
    this.stopFlushTimer()
    this.outboundQueue.length = 0
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer)
      pending.reject(new Error("Host destroyed"))
    }
    this.pending.clear()
    this.initListeners.clear()
    this.attentionListeners.clear()
  }

  onAgentAttention(listener: (event: AgentAttentionEvent) => void): () => void {
    this.attentionListeners.add(listener)
    return () => {
      this.attentionListeners.delete(listener)
    }
  }

  async start(input: StartRunInput): Promise<StartRunResult> {
    const result = await this.call<StartRunResult>("start", {
      gameId: input.gameId,
      modeId: input.modeId,
      ...(input.seed !== undefined ? { seed: input.seed } : {}),
      ...(input.ghostId !== undefined ? { ghostId: input.ghostId } : {}),
      ...(input.anchored !== undefined ? { anchored: input.anchored } : {}),
    })
    return {
      seed: result.seed,
      ...(result.runId !== undefined ? { runId: result.runId } : {}),
      ...(result.gameVersion !== undefined ? { gameVersion: result.gameVersion } : {}),
      ...(result.seedKey !== undefined ? { seedKey: result.seedKey } : {}),
      ...(result.ranked !== undefined ? { ranked: result.ranked } : {}),
      ...(result.attemptsUsed !== undefined ? { attemptsUsed: result.attemptsUsed } : {}),
      ...(result.attemptsLeft !== undefined ? { attemptsLeft: result.attemptsLeft } : {}),
      ...(result.anchor !== undefined ? { anchor: result.anchor } : {}),
      ...(result.expiresAt !== undefined ? { expiresAt: result.expiresAt } : {}),
    }
  }

  override async submit(run: RunResult): Promise<SubmitResult> {
    // A lost/unranked run must never reach the server: it can only answer 422
    // "run is not eligible for the leaderboard". Delegate so the base guard and
    // the local-best bookkeeping stay in one place.
    if (!run.runId || !run.score.ranked) return super.submit(run)

    const result = await this.call<SubmitResult>("submit", {
      runId: run.runId,
      replay: run.replay,
    })

    if (result.best && !result.challengeId && !result.seedKey) {
      this.storage.set(`best.${run.gameId}.${run.modeId}`, result.best)
    }

    return result
  }

  async loadBest(gameId: string, modeId: string): Promise<Score | undefined> {
    const result = await this.call<{ best?: Score }>("best", { gameId, modeId })
    return this.mergeBest(gameId, modeId, result.best)
  }

  async board(gameId: string, modeId: string): Promise<readonly BoardEntry[]> {
    const result = await this.call<{ entries?: unknown }>("board", { gameId, modeId })
    return normaliseBoard(result.entries)
  }

  async playerBest(
    gameId: string,
    modeId: string,
  ): Promise<{
    score?: Score
    rank?: number
    playerId?: string
    xpRank?: number
    xpLevel?: number
  }> {
    return this.call<{
      score?: Score
      rank?: number
      playerId?: string
      xpRank?: number
      xpLevel?: number
    }>("playerBest", { gameId, modeId })
  }

  async daily(): Promise<DailyChallenge> {
    return this.call<DailyChallenge>("daily", {})
  }

  async startDaily(challengeId: string): Promise<DailyStart> {
    const result = await this.call<
      (DailyStart & { readonly ok?: true }) | { readonly ok: false; readonly error?: string }
    >("dailyStart", { challengeId })
    if (result.ok === false) {
      throw new Error(result.error ?? "The daily challenge is unavailable.")
    }
    return result
  }

  async dailyBoard(challengeId: string): Promise<readonly BoardEntry[]> {
    const result = await this.call<{ entries?: unknown }>("dailyBoard", { challengeId })
    return normaliseBoard(result.entries)
  }

  async ghost(ghostId: string): Promise<GhostRun> {
    return this.call<GhostRun>("ghost", { ghostId })
  }

  async seedBoard(input: SeedQuery): Promise<SeedBoard> {
    const result = await this.call<SeedBoard>("seedBoard", {
      gameId: input.gameId,
      modeId: input.modeId,
      seed: input.seed,
      ...(input.version !== undefined ? { version: input.version } : {}),
      ...(input.anchored !== undefined ? { anchored: input.anchored } : {}),
    })
    return { ...result, entries: normaliseBoard(result.entries) }
  }

  async seedStatus(input: SeedQuery): Promise<SeedStatus> {
    const result = await this.call<SeedStatus>("seedStatus", {
      gameId: input.gameId,
      modeId: input.modeId,
      seed: input.seed,
      ...(input.version !== undefined ? { version: input.version } : {}),
      ...(input.anchored !== undefined ? { anchored: input.anchored } : {}),
    })
    if (!result.entry) return result
    const normalised = normaliseBoard([result.entry])[0]
    if (!normalised) {
      const { entry: _entry, ...rest } = result
      return rest
    }
    return { ...result, entry: normalised }
  }

  async profile(): Promise<ArcadeProfile> {
    return this.call<ArcadeProfile>("profile", {})
  }

  async authState(): Promise<AuthState> {
    return this.call<AuthState>("authStatus", {})
  }

  async authStart(): Promise<DeviceFlow> {
    return this.call<DeviceFlow>("authStart", {})
  }

  async authPoll(flowId: string): Promise<AuthPoll> {
    return this.call<AuthPoll>("authPoll", { flowId })
  }

  async signOut(): Promise<AuthState> {
    return this.call<AuthState>("authSignOut", {})
  }

  async deleteAccount(): Promise<AuthState> {
    return this.call<AuthState>("deleteAccount", {})
  }

  async updateName(displayName: string): Promise<AuthState> {
    return this.call<AuthState>("updateName", { displayName })
  }

  async nameAvailable(displayName: string): Promise<{ name?: string; available: boolean }> {
    return this.call<{ name?: string; available: boolean }>("nameAvailable", { displayName })
  }
}
