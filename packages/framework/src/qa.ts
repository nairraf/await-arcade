import type {
  GameCore,
  GameMeta,
  InputEvent,
  Mode,
  Phase,
  Replay,
  Score,
  VerifiedResult,
} from "@await-arcade/contract"
import { createRng, type Rng } from "./rng"
import { playRealtime, playTurn } from "./testkit"

/**
 * Deterministic QA policies ("bots") live outside the game runtime. A policy
 * receives a state and returns the next input(s); the shared runner turns that
 * into a normal replay and verifies it. Policy randomness comes from its own
 * seeded RNG, so a game's seed stream is never affected by the bot.
 */

export type BotLevel = "scripted" | "random" | "naive" | "heuristic" | "expert"

export interface TurnPolicy<S = any, I = any> {
  readonly level: BotLevel
  readonly next: (state: S, rng: Rng, mode: Mode, turn: number) => I | undefined
}

export interface RealtimePolicy<S = any, I = any> {
  readonly level: BotLevel
  readonly inputs: (state: S, tick: number, rng: Rng, mode: Mode) => readonly I[]
}

export type QaPolicy<S = any, I = any> = TurnPolicy<S, I> | RealtimePolicy<S, I>
export type QaPoliciesFactory = (
  mode: Mode,
) => Readonly<Record<string, QaPolicy<any, any>>>

export interface PolicyRunOptions {
  readonly seed: number
  readonly mode: Mode
  /** Turn games: replay wall time. Defaults to 1s per input, capped at maxDurationMs. */
  readonly durationMs?: number
  readonly maxInputs?: number
  readonly maxTicks?: number
  /** Overrides the derived policy RNG seed; tests can pin it. */
  readonly policySeed?: number
}

export interface PolicyRunResult<S = unknown, I = unknown> {
  readonly state: S
  readonly score: Score
  readonly replay: Replay<I>
  readonly verified: VerifiedResult
  readonly phase: Phase
  readonly inputs: number
  readonly ticks: number
  readonly elapsedMs: number
  readonly level: BotLevel
}

function mixSeed(seed: number, meta: GameMeta, mode: Mode, policy: QaPolicy): number {
  let hash = 0x811c9dc5
  for (const char of `${meta.id}:${mode.id}:${policy.level}`) {
    hash = Math.imul(hash ^ char.charCodeAt(0), 0x01000193)
  }
  return (seed ^ hash) >>> 0
}

export function isRealtimePolicy<S, I>(
  policy: QaPolicy<S, I>,
): policy is RealtimePolicy<S, I> {
  return typeof (policy as RealtimePolicy<S, I>).inputs === "function"
}

export function runTurnPolicy<S, I>(
  core: GameCore<S, I>,
  meta: GameMeta,
  mode: Mode,
  policy: TurnPolicy<S, I>,
  options: PolicyRunOptions,
): PolicyRunResult<S, I> {
  const rng = createRng(
    options.policySeed ?? mixSeed(options.seed, meta, mode, policy),
  )
  const metaMax = meta.maxInputs ?? 10_000
  const maxInputs = Math.min(options.maxInputs ?? metaMax, metaMax)
  const inputs: I[] = []
  let state = core.create(options.seed, mode)

  while (core.phase(state) === "playing" && inputs.length < maxInputs) {
    const input = policy.next(state, rng, mode, inputs.length)
    if (input === undefined) break
    inputs.push(input)
    state = core.step(state, [input], 0)
  }

  const durationMs =
    options.durationMs ?? Math.min(meta.maxDurationMs, inputs.length * 1000)
  const result = playTurn(core, meta, {
    seed: options.seed,
    mode,
    inputs,
    durationMs,
  })

  return {
    ...result,
    phase: core.phase(result.state),
    inputs: inputs.length,
    ticks: result.replay.inputs.length,
    elapsedMs: durationMs,
    level: policy.level,
  }
}

export function runRealtimePolicy<S, I>(
  core: GameCore<S, I>,
  meta: GameMeta,
  mode: Mode,
  policy: RealtimePolicy<S, I>,
  options: PolicyRunOptions,
): PolicyRunResult<S, I> {
  const rate = meta.tickRate
  if (!rate || rate <= 0) throw new Error(`${meta.id}: realtime policy needs a tickRate`)
  const dt = 1000 / rate
  const rng = createRng(
    options.policySeed ?? mixSeed(options.seed, meta, mode, policy),
  )
  const metaMaxTicks = Math.max(1, Math.round(meta.maxDurationMs / dt))
  const maxTicks = Math.min(options.maxTicks ?? metaMaxTicks, metaMaxTicks)
  const events: InputEvent<I>[] = []
  let state = core.create(options.seed, mode)
  let ticksRun = 0

  while (ticksRun < maxTicks && core.phase(state) === "playing") {
    const tick = ticksRun
    const batch = policy.inputs(state, tick, rng, mode).slice(0, 8)
    for (const input of batch) events.push({ tick, input })
    state = core.step(state, batch, dt)
    ticksRun += 1
  }

  const durationMs = options.durationMs ?? ticksRun * dt
  const result = playRealtime(core, meta, {
    seed: options.seed,
    mode,
    ticks: ticksRun,
    inputs: events,
    durationMs,
  })

  return {
    ...result,
    phase: core.phase(result.state),
    inputs: events.length,
    ticks: ticksRun,
    elapsedMs: durationMs,
    level: policy.level,
  }
}

export function runPolicy<S, I>(
  core: GameCore<S, I>,
  meta: GameMeta,
  mode: Mode,
  policy: QaPolicy<S, I>,
  options: PolicyRunOptions,
): PolicyRunResult<S, I> {
  if (meta.kind === "realtime") {
    if (!isRealtimePolicy(policy)) {
      throw new Error(`${meta.id}: realtime cartridge needs a realtime policy`)
    }
    return runRealtimePolicy(core, meta, mode, policy, options)
  }
  if (isRealtimePolicy(policy)) {
    throw new Error(`${meta.id}: turn cartridge needs a turn policy`)
  }
  return runTurnPolicy(core, meta, mode, policy, options)
}
