import type { Mode } from "@await-arcade/contract"
import type { TurnPolicy } from "@await-arcade/framework"
import {
  generateBoard,
  periodOf,
  rotateMask,
  type RouterInput,
  type RouterState,
} from "../src/core"

const MAX_CACHED_SOLUTIONS = 64
const solutions = new Map<string, RouterInput[]>()

function solutionFor(seed: number, mode: Mode): RouterInput[] {
  const key = `${seed}:${mode.id}`
  const cached = solutions.get(key)
  if (cached) return cached
  if (solutions.size >= MAX_CACHED_SOLUTIONS) {
    const oldest = solutions.keys().next().value
    if (oldest !== undefined) solutions.delete(oldest)
  }
  const generated = generateBoard(seed, mode)
  const inputs: RouterInput[] = []
  const first = generated.initialMasks.findIndex((mask) => periodOf(mask) > 1)
  if (first >= 0) {
    const x = first % generated.width
    const y = Math.floor(first / generated.width)
    inputs.push({ type: "rotate", x, y, dir: 1 }, { type: "rotate", x, y, dir: -1 })
  }
  for (let index = 0; index < generated.initialMasks.length; index += 1) {
    const solved = generated.solvedMasks[index]!
    const initial = generated.initialMasks[index]!
    if (periodOf(solved) === 1) continue
    const offset = [0, 1, 2, 3].find((steps) => rotateMask(solved, steps) === initial)
    if (offset === undefined) continue
    const dirs: ReadonlyArray<1 | -1> =
      offset === 0 ? [] : offset === 1 ? [-1] : offset === 2 ? [1, 1] : [1]
    for (const dir of dirs) {
      inputs.push({
        type: "rotate",
        x: index % generated.width,
        y: Math.floor(index / generated.width),
        dir,
      })
    }
  }
  solutions.set(key, inputs)
  return inputs
}

/** Deterministic QA policies. Test-only; never imported by the cartridge. */
export function policies(_mode: Mode): Record<string, TurnPolicy<RouterState, RouterInput>> {
  return {
    random: {
      level: "random",
      next: (state, rng) => {
        if (state.phase !== "playing") return undefined
        const movable: number[] = []
        for (let index = 0; index < state.masks.length; index += 1) {
          if (periodOf(state.masks[index]!) > 1) movable.push(index)
        }
        if (movable.length === 0) return undefined
        const index = rng.pick(movable)
        return {
          type: "rotate",
          x: index % state.width,
          y: Math.floor(index / state.width),
          dir: rng.int(0, 1) === 0 ? -1 : 1,
        }
      },
    },
    expert: {
      level: "expert",
      next: (state, _rng, mode) => {
        if (state.phase !== "playing") return undefined
        return solutionFor(state.seed, mode)[state.rotationsUsed]
      },
    },
  }
}
