import type { Mode } from "@await-arcade/contract"
import type { TurnPolicy } from "@await-arcade/framework"
import {
  MARK_CROSSED,
  MARK_FILLED,
  type NonogramInput,
  type NonogramState,
} from "../src/core"
import { FILLED, solveGrid } from "../src/generate"

/** Deterministic QA policies. Test-only; never imported by the cartridge. */
export function policies(_mode: Mode): Record<string, TurnPolicy<NonogramState, NonogramInput>> {
  return {
    random: {
      level: "random",
      next: (state, rng) => {
        if (state.phase !== "playing") return undefined
        const roll = rng.int(0, 9)
        if (roll === 0) return { type: "check" }
        if (roll === 1) return { type: "clear" }
        return {
          type: "set",
          x: rng.int(0, Math.max(0, state.width - 1)),
          y: rng.int(0, Math.max(0, state.height - 1)),
          mark: rng.pick([MARK_FILLED, MARK_CROSSED]),
        }
      },
    },
    expert: {
      level: "expert",
      next: (state) => {
        if (state.phase !== "playing") return undefined
        const solved = solveGrid(state.rowClues, state.colClues)
        if (!solved.solved) return { type: "check" }
        for (let index = 0; index < state.draft.length; index += 1) {
          if (solved.grid[index] === FILLED && state.draft[index] !== MARK_FILLED) {
            return {
              type: "set",
              x: index % state.width,
              y: Math.floor(index / state.width),
              mark: MARK_FILLED,
            }
          }
        }
        return { type: "check" }
      },
    },
  }
}
