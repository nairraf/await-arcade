import type { Mode } from "@await-arcade/contract"
import type { TurnPolicy } from "@await-arcade/framework"
import type { LockstepInput, LockstepState } from "../src/core"

const MOVES: readonly LockstepInput[] = [
  { action: "wait" },
  { action: "pulse" },
  { action: "move", dx: 0, dy: -1 },
  { action: "move", dx: 1, dy: 0 },
  { action: "move", dx: 0, dy: 1 },
  { action: "move", dx: -1, dy: 0 },
]

/** Deterministic QA policies. Test-only; never imported by the cartridge. */
export function policies(_mode: Mode): Record<string, TurnPolicy<LockstepState, LockstepInput>> {
  return {
    random: {
      level: "random",
      next: (state, rng) => (state.phase === "playing" ? rng.pick(MOVES) : undefined),
    },
  }
}
