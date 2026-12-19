import type { Mode } from "@await-arcade/contract"
import type { TurnPolicy } from "@await-arcade/framework"
import type { TargetInput, TargetState } from "../src/core"

/** Deterministic QA policies. Test-only; never imported by the cartridge. */
export function policies(_mode: Mode): Record<string, TurnPolicy<TargetState, TargetInput>> {
  return {
    random: {
      level: "random",
      next: (state, rng) => ({
        index: rng.int(0, state.width * state.height - 1),
      }),
    },
    expert: {
      level: "expert",
      next: (state) =>
        state.phase === "playing" ? { index: state.target } : undefined,
    },
  }
}
