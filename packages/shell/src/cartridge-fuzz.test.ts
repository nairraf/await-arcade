import { describe, expect, it } from "vitest"
import type { GameEntry } from "@await-arcade/contract"
import { createRng, type Rng } from "@await-arcade/framework"
import { games } from "./registry.generated"

/**
 * Registry-driven fuzz coverage: every cartridge and every mode (ranked or
 * not) gets the same seeded input walk. Rules still live in each game's own
 * tests; this catches state-machine crashes, non-serializable state, score
 * bounds drift, and non-determinism whenever a core or the framework changes.
 */

type FuzzInputs = (state: any, rng: Rng, step: number) => unknown[]

const DIRECTIONS = [
  { dx: 0, dy: -1 },
  { dx: 1, dy: 0 },
  { dx: 0, dy: 1 },
  { dx: -1, dy: 0 },
] as const
const MOVES = ["up", "right", "down", "left"] as const

const fuzzers: Record<string, FuzzInputs> = {
  brickstorm: (state, rng, step) =>
    step % 9 === 0 ? [{ target: rng.int(0, Math.max(1, state.width)) }] : [],

  codebreaker: (_state, rng) => [
    rng.pick([
      { type: "cycle", delta: 1 },
      { type: "cycle", delta: -1 },
      { type: "slot", delta: 1 },
      { type: "slot", delta: -1 },
      { type: "clear" },
      { type: "submit" },
    ]),
  ],

  crates: (_state, rng) => [{ type: "move", dir: rng.pick(MOVES) }],

  "light-cycles": (_state, rng, step) =>
    step % 2 === 0
      ? [{ player: rng.int(0, 1), turn: rng.int(-1, 1) }]
      : [],

  lockstep: (_state, rng) => [
    rng.pick([
      { action: "wait" },
      { action: "pulse" },
      ...DIRECTIONS.map((dir) => ({ action: "move", dx: dir.dx, dy: dir.dy })),
    ]),
  ],

  mergegrid: (_state, rng) => [{ direction: rng.pick(MOVES) }],

  mineflag: (state, rng) => [
    {
      type: rng.pick(["reveal", "flag", "chord"] as const),
      x: rng.int(0, Math.max(0, state.width - 1)),
      y: rng.int(0, Math.max(0, state.height - 1)),
    },
  ],

  nonogram: (state, rng) => {
    const roll = rng.int(0, 9)
    if (roll === 0) return [{ type: "check" }]
    if (roll === 1) return [{ type: "clear" }]
    return [
      {
        type: "set",
        x: rng.int(0, Math.max(0, state.width - 1)),
        y: rng.int(0, Math.max(0, state.height - 1)),
        // MARK_FILLED and MARK_CROSSED; the core rejects anything else.
        mark: rng.int(1, 2),
      },
    ]
  },

  router: (state, rng) => [
    {
      type: "rotate",
      x: rng.int(0, Math.max(0, state.width - 1)),
      y: rng.int(0, Math.max(0, state.height - 1)),
      dir: rng.int(0, 1) === 0 ? -1 : 1,
    },
  ],

  tilechain: (state, rng) => [
    { type: "drop", col: rng.int(0, Math.max(0, (state.board?.[0]?.length ?? 7) - 1)) },
  ],
}

const SEEDS = [1, 12345]
const TURN_STEPS = 60
const REALTIME_TICKS = 300

function runFuzz(entry: GameEntry, modeIndex: number, seed: number): unknown {
  const fuzzer = fuzzers[entry.meta.id]
  if (!fuzzer) throw new Error(`no fuzz input factory for ${entry.meta.id}`)
  const mode = entry.meta.modes[modeIndex]!
  const rng = createRng(seed)
  let state = entry.core.create(seed, mode)

  const check = (step: number): void => {
    const phase = entry.core.phase(state)
    expect(["playing", "won", "lost"], `${entry.meta.id}/${mode.id} phase at ${step}`).toContain(phase)
    const serialized = entry.core.serialize(state)
    expect(
      JSON.parse(JSON.stringify(serialized)),
      `${entry.meta.id}/${mode.id} serializable at ${step}`,
    ).toEqual(serialized)
    const score = entry.core.score(state, { elapsedMs: step * 16, ticks: step })
    expect(Number.isFinite(score.value), `${entry.meta.id}/${mode.id} finite score`).toBe(true)
    expect(score.type, `${entry.meta.id}/${mode.id} score type`).toBe(entry.meta.score.type)
    expect(score.value, `${entry.meta.id}/${mode.id} score min`).toBeGreaterThanOrEqual(
      entry.meta.score.min,
    )
    expect(score.value, `${entry.meta.id}/${mode.id} score max`).toBeLessThanOrEqual(
      entry.meta.score.max,
    )
  }

  if (entry.meta.kind === "realtime") {
    const rate = entry.meta.tickRate ?? 0
    const dt = 1000 / rate
    for (let tick = 0; tick < REALTIME_TICKS; tick += 1) {
      const inputs = fuzzer(state, rng, tick).slice(0, 8)
      state = entry.core.step(state, inputs, dt)
      check(tick)
      if (entry.core.phase(state) !== "playing") break
    }
  } else {
    for (let turn = 0; turn < TURN_STEPS; turn += 1) {
      const inputs = fuzzer(state, rng, turn)
      for (const input of inputs) {
        state = entry.core.step(state, [input], 0)
        check(turn)
        if (entry.core.phase(state) !== "playing") break
      }
      if (entry.core.phase(state) !== "playing") break
    }
  }

  return {
    phase: entry.core.phase(state),
    state: entry.core.serialize(state),
    score: entry.core.score(state, { elapsedMs: 1234, ticks: TURN_STEPS }),
  }
}

describe("cartridge fuzz walks", () => {
  it("has a fuzz input factory for every registered cartridge", () => {
    expect(games.map((entry) => entry.meta.id).sort()).toEqual(Object.keys(fuzzers).sort())
  })

  for (const entry of games) {
    for (const [modeIndex, mode] of entry.meta.modes.entries()) {
      it(`${entry.meta.id}/${mode.id} is deterministic under seeded fuzz`, () => {
        for (const seed of SEEDS) {
          const first = runFuzz(entry, modeIndex, seed)
          const second = runFuzz(entry, modeIndex, seed)
          expect(second).toEqual(first)
        }
      })
    }
  }
})
