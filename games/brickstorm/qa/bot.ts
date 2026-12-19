import type { Mode } from "@await-arcade/contract"
import type { RealtimePolicy } from "@await-arcade/framework"
import type { BrickstormInput, BrickstormState } from "../src/core"

/** Deterministic QA policies. Test-only; never imported by the cartridge. */
export function policies(_mode: Mode): Record<string, RealtimePolicy<BrickstormState, BrickstormInput>> {
  return {
    random: {
      level: "random",
      inputs: (state, tick, rng) =>
        tick % 12 === 0 ? [{ target: rng.int(0, Math.max(0, state.width - 1)) }] : [],
    },
    heuristic: {
      level: "heuristic",
      inputs: (state, tick) => {
        if (tick % 6 !== 0 || state.phase !== "playing") return []
        return [{ target: Math.max(0, Math.min(state.width - 1, Math.round(state.ballX))) }]
      },
    },
  }
}
