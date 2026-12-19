import type { Mode } from "@await-arcade/contract"
import type { TurnPolicy } from "@await-arcade/framework"
import type { MineInput, MineState } from "../src/core"

/** Deterministic QA policies. Test-only; never imported by the cartridge. */
export function policies(_mode: Mode): Record<string, TurnPolicy<MineState, MineInput>> {
  return {
    random: {
      level: "random",
      next: (state, rng) => {
        if (state.phase !== "playing") return undefined
        return {
          type: rng.pick(["reveal", "flag", "chord"] as const),
          x: rng.int(0, Math.max(0, state.width - 1)),
          y: rng.int(0, Math.max(0, state.height - 1)),
        }
      },
    },
  }
}
