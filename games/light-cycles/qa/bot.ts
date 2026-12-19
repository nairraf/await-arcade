import type { Mode } from "@await-arcade/contract"
import type { RealtimePolicy } from "@await-arcade/framework"
import type { CycleInput, CycleState } from "../src/core"

/** Deterministic QA policies. Test-only; never imported by the cartridge. */
export function policies(_mode: Mode): Record<string, RealtimePolicy<CycleState, CycleInput>> {
  return {
    random: {
      level: "random",
      inputs: (state, _tick, rng) => {
        if (state.phase !== "playing") return []
        const player: 0 | 1 = state.modeId === "duel" ? (rng.int(0, 1) as 0 | 1) : 0
        const turn = rng.int(-1, 1) as -1 | 0 | 1
        return [{ player, turn }]
      },
    },
  }
}
