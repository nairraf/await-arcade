import type { Mode } from "@await-arcade/contract"
import type { TurnPolicy } from "@await-arcade/framework"
import { core, type MergeInput, type MergeState } from "../src/core"

const DIRECTIONS = ["up", "down", "left", "right"] as const

/** Deterministic QA policies. Test-only; never imported by the cartridge. */
export function policies(_mode: Mode): Record<string, TurnPolicy<MergeState, MergeInput>> {
  return {
    random: {
      level: "random",
      next: (_state, rng) => ({ direction: rng.pick(DIRECTIONS) }),
    },
    greedy: {
      level: "heuristic",
      next: (state) => {
        if (state.phase !== "playing") return undefined
        let best: MergeInput = { direction: "up" }
        let bestValue = -Infinity
        for (const direction of DIRECTIONS) {
          const input: MergeInput = { direction }
          const next = core.step(state, [input], 0)
          if (next === state) continue
          const value = core.score(next, { elapsedMs: 0, ticks: state.moves + 1 }).value
          if (value > bestValue) {
            bestValue = value
            best = input
          }
        }
        return best
      },
    },
  }
}
