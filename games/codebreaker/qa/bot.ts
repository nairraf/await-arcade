import type { Mode } from "@await-arcade/contract"
import type { TurnPolicy } from "@await-arcade/framework"
import type { CodebreakerInput, CodebreakerState } from "../src/core"

const RANDOM_ACTIONS: readonly CodebreakerInput[] = [
  { type: "cycle", delta: 1 },
  { type: "cycle", delta: -1 },
  { type: "slot", delta: 1 },
  { type: "slot", delta: -1 },
  { type: "clear" },
  { type: "submit" },
]

/** Deterministic QA policies. Test-only; never imported by the cartridge. */
export function policies(_mode: Mode): Record<string, TurnPolicy<CodebreakerState, CodebreakerInput>> {
  return {
    random: {
      level: "random",
      next: (_state, rng) => rng.pick(RANDOM_ACTIONS),
    },
    expert: {
      level: "expert",
      next: (state) => {
        if (state.phase !== "playing") return undefined
        const target = state.secret
        if (state.draft.every((value, index) => value === target[index])) {
          return { type: "submit" }
        }
        if (state.draft[state.cursor] !== target[state.cursor]) {
          return { type: "cycle", delta: 1 }
        }
        return { type: "slot", delta: 1 }
      },
    },
  }
}
