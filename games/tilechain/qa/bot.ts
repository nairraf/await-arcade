import type { Mode } from "@await-arcade/contract"
import type { TurnPolicy } from "@await-arcade/framework"
import { COLS, core, type TilechainInput, type TilechainState } from "../src/core"

/** Deterministic QA policies. Test-only; never imported by the cartridge. */
export function policies(_mode: Mode): Record<string, TurnPolicy<TilechainState, TilechainInput>> {
  return {
    random: {
      level: "random",
      next: (_state, rng) => ({ type: "drop", col: rng.int(0, COLS - 1) }),
    },
    greedy: {
      level: "heuristic",
      next: (state) => {
        if (state.phase !== "playing") return undefined
        let best: TilechainInput | undefined
        let bestValue = -Infinity
        for (let col = 0; col < COLS; col += 1) {
          const input: TilechainInput = { type: "drop", col }
          const next = core.step(state, [input], 0)
          if (next === state) continue
          const value = core.score(next, { elapsedMs: 0, ticks: state.dropsUsed + 1 }).value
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
