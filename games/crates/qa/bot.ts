import type { Mode } from "@await-arcade/contract"
import type { TurnPolicy } from "@await-arcade/framework"
import {
  DIRS,
  boardModeFor,
  generateBoard,
  roomSeed,
  type CrateInput,
  type CrateState,
} from "../src/core"

const MAX_CACHED_BOARDS = 64
const boards = new Map<string, ReturnType<typeof generateBoard>>()

function boardFor(state: CrateState): ReturnType<typeof generateBoard> {
  const key = `${state.seed}:${state.modeId}:${state.room}`
  let board = boards.get(key)
  if (!board) {
    if (boards.size >= MAX_CACHED_BOARDS) {
      const oldest = boards.keys().next().value
      if (oldest !== undefined) boards.delete(oldest)
    }
    board = generateBoard(
      roomSeed(state.seed, state.room),
      boardModeFor(state.modeId, state.room),
    )
    boards.set(key, board)
  }
  return board
}

/** Deterministic QA policies. Test-only; never imported by the cartridge. */
export function policies(_mode: Mode): Record<string, TurnPolicy<CrateState, CrateInput>> {
  return {
    random: {
      level: "random",
      next: (_state, rng) => ({ type: "move", dir: rng.pick(DIRS) }),
    },
    expert: {
      level: "expert",
      next: (state) => {
        if (state.phase !== "playing") return undefined
        const board = boardFor(state)
        return board.optimalSolution[state.roomMoves] ?? { type: "move", dir: "up" }
      },
    },
  }
}
