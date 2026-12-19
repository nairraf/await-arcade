import { describe, expect, it } from "vitest"
import type { Replay } from "@await-arcade/contract"
import { playTurn, verifyReplay } from "@await-arcade/framework"
import {
  CLEAR_BOARD_PENALTY,
  EXPERT_CHECKS,
  FAILED_CHECK_PENALTY,
  HARD_CHECKS,
  MARK_CROSSED,
  MARK_EMPTY,
  MARK_FILLED,
  MAX_SCORE,
  UNDONE_FILL_PENALTY,
  WIN_FLOOR,
  checkBudgetFor,
  failedCheckPenaltyFor,
  core,
  type NonogramInput,
  type NonogramState,
} from "./core"
import {
  EMPTY,
  FALLBACK_BANK,
  FILLED,
  UNKNOWN,
  generate,
  propagateLine,
  solveGrid,
  specFor,
} from "./generate"
import { meta } from "./meta"
import fixture from "../fixtures/hard.json"

const easy = meta.modes.find((mode) => mode.id === "easy")!
const hard = meta.modes.find((mode) => mode.id === "hard")!
const expert = meta.modes.find((mode) => mode.id === "expert")!

/** Board edge per mode, so a new mode cannot be added without a size here. */
const SIZES: Readonly<Record<string, number>> = { easy: 6, hard: 10, expert: 12 }
const modes = meta.modes

function run(state: NonogramState, inputs: readonly NonogramInput[]): NonogramState {
  let next = state
  for (const input of inputs) {
    next = core.step(next, [input], 0)
    if (next.phase !== "playing") break
  }
  return next
}

/** Fill every solution cell, leaving everything else empty. */
function solutionInputs(state: NonogramState): NonogramInput[] {
  const inputs: NonogramInput[] = []
  for (let index = 0; index < state.solution.length; index += 1) {
    if (state.solution[index] !== 1) continue
    inputs.push({
      type: "set",
      x: index % state.width,
      y: Math.floor(index / state.width),
      mark: MARK_FILLED,
    })
  }
  return inputs
}

function wrongFillInputs(state: NonogramState): NonogramInput[] {
  const index = state.solution.findIndex((cell) => cell === 0)
  if (index < 0) throw new Error("test needs an empty solution cell")
  return [
    {
      type: "set",
      x: index % state.width,
      y: Math.floor(index / state.width),
      mark: MARK_FILLED,
    },
  ]
}

function solvedGrid(puzzle: {
  rowClues: readonly (readonly number[])[]
  colClues: readonly (readonly number[])[]
  solution: readonly number[]
}): number[] {
  const result = solveGrid(puzzle.rowClues, puzzle.colClues)
  expect(result.solved).toBe(true)
  expect(result.contradiction).toBe(false)
  return result.grid.map((cell) => (cell === FILLED ? 1 : 0))
}

describe("nonogram line solver", () => {
  it("deduces the overlap of a single long block", () => {
    expect(propagateLine([3], [UNKNOWN, UNKNOWN, UNKNOWN, UNKNOWN, UNKNOWN])).toEqual([
      UNKNOWN,
      UNKNOWN,
      FILLED,
      UNKNOWN,
      UNKNOWN,
    ])
  })

  it("leaves the classic two-block line ambiguous", () => {
    // Two one-cell blocks in four cells can sit at (0,2), (0,3), or (1,3):
    // no cell is forced, so the line stays entirely unknown.
    expect(propagateLine([1, 1], [UNKNOWN, UNKNOWN, UNKNOWN, UNKNOWN])).toEqual([
      UNKNOWN,
      UNKNOWN,
      UNKNOWN,
      UNKNOWN,
    ])

    // A 4x4 permutation matrix is the same ambiguity in two dimensions.
    const stalled = solveGrid(
      [[1], [1], [1], [1]],
      [[1], [1], [1], [1]],
    )
    expect(stalled.solved).toBe(false)
    expect(stalled.grid.every((cell) => cell === UNKNOWN)).toBe(true)
  })

  it("resolves a fully determined grid without guessing", () => {
    const solved = solveGrid(
      [[3], [3], [3]],
      [[3], [3], [3]],
    )
    expect(solved.solved).toBe(true)
    expect(solved.grid).toEqual(Array<number>(9).fill(FILLED))
  })

  it("reports contradictory clues instead of inventing a solution", () => {
    expect(propagateLine([3], [UNKNOWN, UNKNOWN])).toBeNull()

    const bad = solveGrid(
      [[2], [2]],
      [[1], [1]],
    )
    expect(bad.solved).toBe(false)
    expect(bad.contradiction).toBe(true)
  })

  it("keeps known cells that a partial placement agrees with", () => {
    expect(propagateLine([2], [FILLED, UNKNOWN, UNKNOWN, UNKNOWN])).toEqual([
      FILLED,
      FILLED,
      EMPTY,
      EMPTY,
    ])
  })
})

describe("nonogram generation", () => {
  it("is deterministic and seed-sensitive in every mode", () => {
    for (const mode of modes) {
      const left = core.serialize(core.create(1234, mode))
      expect(core.serialize(core.create(1234, mode))).toEqual(left)
      expect(core.serialize(core.create(1235, mode))).not.toEqual(left)
    }

    for (const mode of modes) {
      const size = SIZES[mode.id]!
      expect(core.create(7, mode).width, mode.id).toBe(size)
      expect(core.create(7, mode).height, mode.id).toBe(size)
    }
  })

  it("produces logic-solvable, unique puzzles for 40 seeds per mode", () => {
    for (const mode of modes) {
      const size = SIZES[mode.id]!
      const gate = specFor(mode).minIterations ?? 0
      for (let seed = 1; seed <= 40; seed += 1) {
        const puzzle = generate(seed, mode)
        expect(puzzle.width, `${mode.id} seed ${seed}`).toBe(size)
        expect(puzzle.rowClues).toHaveLength(puzzle.height)
        expect(puzzle.colClues).toHaveLength(puzzle.width)
        expect(solvedGrid(puzzle), `${mode.id} seed ${seed}`).toEqual([...puzzle.solution])
        // Any mode with a declared depth gate must clear it on every seed.
        expect(puzzle.iterations, `${mode.id} seed ${seed} depth`).toBeGreaterThanOrEqual(gate)

        const { width, height, solution } = puzzle
        const rowFilled = (y: number): boolean =>
          solution.slice(y * width, (y + 1) * width).some((cell) => cell === 1)
        const colFilled = (x: number): boolean =>
          Array.from({ length: height }, (_, y) => solution[y * width + x]).some((cell) => cell === 1)
        expect(rowFilled(0), `${mode.id} seed ${seed} top row`).toBe(true)
        expect(rowFilled(height - 1), `${mode.id} seed ${seed} bottom row`).toBe(true)
        expect(colFilled(0), `${mode.id} seed ${seed} left column`).toBe(true)
        expect(colFilled(width - 1), `${mode.id} seed ${seed} right column`).toBe(true)
      }
    }
  })

  it("gates Expert above the Hard puzzle class instead of just scaling it", () => {
    const gate = specFor("expert").minIterations
    if (gate === undefined) throw new Error("expert needs a depth gate")

    let hardBelowGate = 0
    let hardPasses = 0
    let expertPasses = 0
    const seeds = 120

    for (let seed = 1; seed <= seeds; seed += 1) {
      const hardPuzzle = generate(seed, hard)
      const expertPuzzle = generate(seed, expert)
      hardPasses += hardPuzzle.iterations
      expertPasses += expertPuzzle.iterations
      if (hardPuzzle.iterations < gate) hardBelowGate += 1
      expect(expertPuzzle.iterations, `expert seed ${seed}`).toBeGreaterThanOrEqual(gate)
    }

    // If the gate rejected nothing, Expert would just be Hard with more cells.
    expect(hardBelowGate).toBeGreaterThan(0)
    // And the class is deeper on average, not only at its worst board.
    expect(expertPasses / seeds).toBeGreaterThan(hardPasses / seeds)
  })

  it("falls back to a verified, solvable puzzle when the cap is exhausted", () => {
    for (const mode of modes) {
      const size = SIZES[mode.id]!
      const puzzle = generate(20260419, mode, { candidateCap: 0 })
      expect(puzzle.width, mode.id).toBe(size)
      expect(puzzle.height, mode.id).toBe(size)
      expect(solvedGrid(puzzle), mode.id).toEqual([...puzzle.solution])
      if (mode.id === "expert") {
        // The safety net has to be an expert board too.
        expect(puzzle.iterations).toBeGreaterThanOrEqual(7)
      }
    }
  })

  it("verifies every fallback entry with the same solver", () => {
    for (const [id, bank] of Object.entries(FALLBACK_BANK)) {
      const size = SIZES[id]!
      const width = size
      const height = size
      for (const solution of bank) {
        expect(solution).toHaveLength(width * height)
        const clues = solveGrid(
          Array.from({ length: height }, (_, y) => {
            const row = solution.slice(y * width, (y + 1) * width)
            const clue: number[] = []
            let run = 0
            for (const cell of row) {
              if (cell === 1) run += 1
              else if (run > 0) {
                clue.push(run)
                run = 0
              }
            }
            if (run > 0) clue.push(run)
            return clue
          }),
          Array.from({ length: width }, (_, x) => {
            const column = Array.from({ length: height }, (_, y) => solution[y * width + x] ?? 0)
            const clue: number[] = []
            let run = 0
            for (const cell of column) {
              if (cell === 1) run += 1
              else if (run > 0) {
                clue.push(run)
                run = 0
              }
            }
            if (run > 0) clue.push(run)
            return clue
          }),
        )
        expect(clues.solved).toBe(true)
        expect(clues.grid.map((cell) => (cell === FILLED ? 1 : 0))).toEqual([...solution])
      }
    }
  })
})

describe("nonogram rules and scoring", () => {
  it("wins on the first check at the full complexity base, with no time term", () => {
    const fresh = core.create(42, easy)
    const durationMs = 30_000
    const inputs = [...solutionInputs(fresh), { type: "check" } satisfies NonogramInput]
    const result = playTurn(core, meta, { seed: 42, mode: easy, inputs, durationMs })

    expect(result.state.phase).toBe("won")
    expect(result.state.checksUsed).toBe(1)
    expect(fresh.complexity).toBeGreaterThanOrEqual(1000)
    expect(result.score).toMatchObject({
      value: fresh.complexity,
      type: "higher",
      won: true,
      ranked: true,
    })
    expect(result.score.detail).toMatchObject({
      mode: "easy",
      width: 6,
      height: 6,
      complexity: fresh.complexity,
      baseScore: fresh.complexity,
      checksUsed: 1,
      undoneFills: 0,
      clearsUsed: 0,
      solved: true,
      filled: fresh.solution.filter((cell) => cell === 1).length,
    })
    expect(result.verified.ok).toBe(true)
    expect(result.verified.score?.value).toBe(fresh.complexity)
  })

  it("deducts per failed check and undone fill while keeping crosses free", () => {
    const fresh = core.create(50, easy)
    const emptyIdx = fresh.solution.findIndex((cell) => cell === 0)
    const ex = emptyIdx % fresh.width
    const ey = Math.floor(emptyIdx / fresh.width)

    const inputs: NonogramInput[] = [
      { type: "check" },
      // Wrong fill, then erase to cross -> 1 undone fill (-25), crossing is free.
      { type: "set", x: ex, y: ey, mark: MARK_FILLED },
      { type: "set", x: ex, y: ey, mark: MARK_CROSSED },
      ...solutionInputs(fresh),
      { type: "check" },
    ]
    const durationMs = 40_000
    const result = playTurn(core, meta, { seed: 50, mode: easy, inputs, durationMs })
    const expectedBase = fresh.complexity - failedCheckPenaltyFor("easy") - UNDONE_FILL_PENALTY

    expect(result.state.phase).toBe("won")
    expect(result.state.checksUsed).toBe(2)
    expect(result.state.undoneFills).toBe(1)
    expect(result.score.value).toBe(expectedBase)
    expect(result.score.detail).toMatchObject({
      baseScore: expectedBase,
      checksUsed: 2,
      undoneFills: 1,
      clearsUsed: 0,
      solved: true,
    })
    expect(result.verified.ok).toBe(true)
  })

  it("scores a replay identically no matter when it is checked, and enforces the floor", () => {
    const fresh = core.create(51, hard)
    const inputs = [...solutionInputs(fresh), { type: "check" }]
    const fast = playTurn(core, meta, { seed: 51, mode: hard, inputs, durationMs: 60_000 })
    const slow = playTurn(core, meta, { seed: 51, mode: hard, inputs, durationMs: 1_200_000 })

    // A pause, an agent turn, or a re-verification hours later must not move the value.
    expect(slow.score.value).toBe(fast.score.value)
    expect(fast.score.value).toBe(fresh.complexity)
    expect(fast.verified.score?.value).toBe(slow.verified.score?.value ?? -1)
    expect(fast.score.detail?.baseScore).toBe(fresh.complexity)

    // Extreme precision penalties clamp at WIN_FLOOR; baseScore keeps the raw deficit.
    const floorState: NonogramState = {
      ...fresh,
      draft: fresh.solution.map((cell) => (cell === 1 ? MARK_FILLED : MARK_EMPTY)),
      checksUsed: HARD_CHECKS,
      undoneFills: 200,
      clearsUsed: 5,
      phase: "won",
    }
    const floorScore = core.score(floorState, { elapsedMs: 1_000_000_000, ticks: 0 })
    expect(floorScore.value).toBe(WIN_FLOOR)
    // The detail keeps the pre-clamp deficit so a floored score is auditable.
    expect(floorScore.detail?.baseScore).toBeLessThan(WIN_FLOOR)
    expect(floorScore.ranked).toBe(true)
  })

  it("consumes a failed check without exposing which cells were wrong", () => {
    const fresh = core.create(43, hard)
    let state = run(fresh, wrongFillInputs(fresh))
    expect(state.checksUsed).toBe(0)

    state = core.step(state, [{ type: "check" }], 0)
    expect(state.phase).toBe("playing")
    expect(state.checksUsed).toBe(1)

    const score = core.score(state, { elapsedMs: 0, ticks: 1 })
    expect(score.won).toBe(false)
    expect(score.ranked).toBe(false)
    expect(score.detail).toEqual({
      mode: "hard",
      width: 10,
      height: 10,
      complexity: fresh.complexity,
      baseScore: 0,
      checksUsed: 1,
      undoneFills: 0,
      clearsUsed: 0,
      solved: false,
      filled: 1,
    })

    const serialized = core.serialize(state) as Record<string, unknown>
    expect(Object.keys(serialized).sort()).toEqual(
      [
        "checksUsed",
        "clearsUsed",
        "colClues",
        "complexity",
        "draft",
        "height",
        "mode",
        "phase",
        "rowClues",
        "solution",
        "undoneFills",
        "width",
      ].sort(),
    )
    expect(JSON.stringify(serialized)).not.toContain("wrong")
    expect(JSON.stringify(serialized)).not.toContain("feedback")
  })

  it("sets the check budget per mode: five easy, ten hard, twelve expert", () => {
    expect(core.create(60, easy).checkBudget).toBe(5)
    expect(core.create(60, hard).checkBudget).toBe(10)
    expect(core.create(60, expert).checkBudget).toBe(12)
    expect(core.create(60, hard).checkBudget).toBe(HARD_CHECKS)
    expect(checkBudgetFor("easy")).toBe(5)
    expect(checkBudgetFor("hard")).toBe(10)
    expect(checkBudgetFor("expert")).toBe(12)
    expect(checkBudgetFor("unknown")).toBe(HARD_CHECKS)
  })

  it("loses an easy run on the fifth failed check with no leaderboard eligibility", () => {
    let state = core.create(44, easy)
    for (let check = 0; check < 4; check += 1) {
      state = core.step(state, [{ type: "check" }], 0)
      expect(state.phase).toBe("playing")
    }

    state = core.step(state, [{ type: "check" }], 0)
    expect(state.phase).toBe("lost")
    expect(state.checksUsed).toBe(5)
    const score = core.score(state, { elapsedMs: 0, ticks: 5 })
    expect(score).toMatchObject({ value: 0, won: false, ranked: false, type: "higher" })
    expect(score.detail).toMatchObject({ checksUsed: 5, solved: false })

    const result = playTurn(core, meta, {
      seed: 44,
      mode: easy,
      inputs: Array.from({ length: 5 }, () => ({ type: "check" }) as NonogramInput),
      durationMs: 10_000,
    })
    expect(result.state.phase).toBe("lost")
    expect(result.verified.ok).toBe(false)
    expect(result.verified.reason).toContain("not eligible")
  })

  it("loses a hard run on the tenth failed check, not before", () => {
    let state = core.create(44, hard)
    for (let check = 0; check < HARD_CHECKS - 1; check += 1) {
      state = core.step(state, [{ type: "check" }], 0)
    }
    expect(state.phase).toBe("playing")

    state = core.step(state, [{ type: "check" }], 0)
    expect(state.phase).toBe("lost")
    expect(state.checksUsed).toBe(HARD_CHECKS)
  })

  it("loses an expert run on the twelfth failed check", () => {
    let state = core.create(44, expert)
    for (let check = 0; check < EXPERT_CHECKS - 1; check += 1) {
      state = core.step(state, [{ type: "check" }], 0)
    }
    expect(state.phase).toBe("playing")

    state = core.step(state, [{ type: "check" }], 0)
    expect(state.phase).toBe("lost")
    expect(state.checksUsed).toBe(EXPERT_CHECKS)
  })

  it("charges 100 per failed check on easy and 250 on hard and expert", () => {
    expect(failedCheckPenaltyFor("easy")).toBe(100)
    expect(failedCheckPenaltyFor("hard")).toBe(FAILED_CHECK_PENALTY)
    expect(failedCheckPenaltyFor("expert")).toBe(FAILED_CHECK_PENALTY)

    for (const mode of modes) {
      const fresh = core.create(61, mode)
      const missed = core.step(fresh, [{ type: "check" }], 0)
      const solved = run(fresh, [...solutionInputs(fresh), { type: "check" }])
      const solvedAfterMiss = run(fresh, [{ type: "check" }, ...solutionInputs(fresh), { type: "check" }])

      if (mode.id === "easy") {
        // Only four misses are available before the run is lost, so the curve
        // is measured on a won run that burned one check.
        expect(missed.phase).toBe("playing")
      }
      expect(core.score(missed, { elapsedMs: 0, ticks: 1 }).value).toBe(0)
      expect(core.score(solved, { elapsedMs: 0, ticks: 1 }).value).toBe(fresh.complexity)
      expect(core.score(solvedAfterMiss, { elapsedMs: 0, ticks: 2 }).value).toBe(
        fresh.complexity - failedCheckPenaltyFor(mode.id),
      )
    }
  })

  it("still wins when only empty solution cells are crossed", () => {
    const fresh = core.create(52, easy)
    const emptyIndex = fresh.solution.findIndex((cell) => cell === 0)
    if (emptyIndex < 0) throw new Error("test needs an empty solution cell")

    let state = run(fresh, solutionInputs(fresh))
    state = core.step(
      state,
      [
        {
          type: "set",
          x: emptyIndex % state.width,
          y: Math.floor(emptyIndex / state.width),
          mark: MARK_CROSSED,
        },
      ],
      0,
    )
    expect(state.draft[emptyIndex]).toBe(MARK_CROSSED)

    state = core.step(state, [{ type: "check" }], 0)
    expect(state.phase).toBe("won")
    expect(state.checksUsed).toBe(1)
    expect(state.undoneFills).toBe(0)
    expect(core.score(state, { elapsedMs: 0, ticks: 0 }).value).toBe(fresh.complexity)
  })

  it("fails when a required solution cell is crossed", () => {
    const fresh = core.create(53, hard)
    const requiredIndex = fresh.solution.findIndex((cell) => cell === 1)
    if (requiredIndex < 0) throw new Error("test needs a filled solution cell")

    let state = run(fresh, solutionInputs(fresh))
    state = core.step(
      state,
      [
        {
          type: "set",
          x: requiredIndex % state.width,
          y: Math.floor(requiredIndex / state.width),
          mark: MARK_CROSSED,
        },
      ],
      0,
    )
    expect(state.draft[requiredIndex]).toBe(MARK_CROSSED)

    state = core.step(state, [{ type: "check" }], 0)
    expect(state.phase).toBe("playing")
    expect(state.checksUsed).toBe(1)
    expect(core.score(state, { elapsedMs: 0, ticks: 0 })).toMatchObject({
      value: 0,
      won: false,
      ranked: false,
    })
  })

  it("stops a batch as soon as the winning check resolves", () => {
    const fresh = core.create(54, hard)
    const solved = run(fresh, solutionInputs(fresh))
    const before = core.serialize(solved) as { draft: number[] }

    const next = core.step(
      solved,
      [
        { type: "check" },
        { type: "set", x: 0, y: 0, mark: MARK_CROSSED },
        { type: "set", x: 1, y: 0, mark: MARK_FILLED },
      ],
      0,
    )

    expect(next.phase).toBe("won")
    expect(next.checksUsed).toBe(1)
    expect(next.draft).toEqual(before.draft)
  })

  it("sets empty, filled, and crossed marks directly and ignores idempotent sets", () => {
    let state = core.create(45, easy)
    expect(state.draft[0]).toBe(MARK_EMPTY)

    const idle = core.step(state, [{ type: "set", x: 0, y: 0, mark: MARK_EMPTY }], 0)
    expect(idle).toBe(state)

    state = core.step(state, [{ type: "set", x: 0, y: 0, mark: MARK_FILLED }], 0)
    expect(state.draft[0]).toBe(MARK_FILLED)
    expect(core.step(state, [{ type: "set", x: 0, y: 0, mark: MARK_FILLED }], 0)).toBe(state)

    state = core.step(state, [{ type: "set", x: 0, y: 0, mark: MARK_CROSSED }], 0)
    expect(state.draft[0]).toBe(MARK_CROSSED)
    expect(core.step(state, [{ type: "set", x: 0, y: 0, mark: MARK_CROSSED }], 0)).toBe(state)

    state = core.step(state, [{ type: "set", x: 0, y: 0, mark: MARK_EMPTY }], 0)
    expect(state.draft[0]).toBe(MARK_EMPTY)
    expect(state.draft.slice(1).every((mark) => mark === MARK_EMPTY)).toBe(true)

    state = core.step(state, [{ type: "set", x: state.width - 1, y: state.height - 1, mark: MARK_FILLED }], 0)
    expect(state.draft[state.width * state.height - 1]).toBe(MARK_FILLED)
  })

  it("clears all board marks while preserving checksUsed and phase", () => {
    let state = core.create(55, easy)
    expect(core.step(state, [{ type: "clear" }], 0)).toBe(state)

    state = run(state, [
      ...wrongFillInputs(state),
      { type: "set", x: 0, y: 0, mark: MARK_CROSSED },
      { type: "check" },
    ])
    expect(state.checksUsed).toBe(1)
    expect(state.phase).toBe("playing")
    expect(state.draft.some((mark) => mark !== MARK_EMPTY)).toBe(true)

    const cleared = core.step(state, [{ type: "clear" }], 0)
    expect(cleared.checksUsed).toBe(1)
    expect(cleared.phase).toBe("playing")
    expect(cleared.draft.every((mark) => mark === MARK_EMPTY)).toBe(true)
    expect(core.step(cleared, [{ type: "clear" }], 0)).toBe(cleared)

    const replayInputs: NonogramInput[] = [
      ...wrongFillInputs(state),
      { type: "clear" },
      ...solutionInputs(state),
      { type: "check" },
    ]
    const durationMs = 25_000
    const result = playTurn(core, meta, { seed: 55, mode: easy, inputs: replayInputs, durationMs })
    const expectedBase = state.complexity - UNDONE_FILL_PENALTY - CLEAR_BOARD_PENALTY
    const expectedTotal = expectedBase
    expect(result.state.phase).toBe("won")
    expect(result.state.clearsUsed).toBe(1)
    expect(result.state.undoneFills).toBe(1)
    expect(result.score.value).toBe(expectedTotal)
    expect(result.verified.ok).toBe(true)
    expect(result.verified.score?.value).toBe(expectedTotal)
  })

  it("treats malformed, out-of-bounds, non-integer, and invalid-mark inputs as no-ops", () => {
    const fresh = core.create(46, hard)
    const before = core.serialize(fresh)
    const bad: unknown[] = [
      null,
      undefined,
      0,
      "set",
      [],
      { type: "nope" },
      { type: "set", x: -1, y: 0, mark: MARK_FILLED },
      { type: "set", x: 0, y: -1, mark: MARK_FILLED },
      { type: "set", x: fresh.width, y: 0, mark: MARK_FILLED },
      { type: "set", x: 0, y: fresh.height, mark: MARK_FILLED },
      { type: "set", x: 1.5, y: 0, mark: MARK_FILLED },
      { type: "set", x: 0, y: Number.NaN, mark: MARK_FILLED },
      { type: "set", x: 0, y: Number.POSITIVE_INFINITY, mark: MARK_FILLED },
      { type: "set", x: "0", y: 0, mark: MARK_FILLED },
      { type: "set", x: 0, y: 0, mark: 3 },
      { type: "set", x: 0, y: 0, mark: -1 },
      { type: "set", x: 0, y: 0, mark: "1" },
      { type: "set", x: 0, y: 0 },
    ]

    let state = fresh
    for (const input of bad) {
      state = core.step(state, [input as NonogramInput], 0)
      expect(core.serialize(state)).toEqual(before)
    }

    state = core.step(fresh, null as unknown as NonogramInput[], 0)
    expect(core.serialize(state)).toEqual(before)
    state = core.step(fresh, "set" as unknown as NonogramInput[], 0)
    expect(core.serialize(state)).toEqual(before)
  })

  it("accepts no input after a terminal phase", () => {
    const fresh = core.create(47, easy)
    const won = run(fresh, [...solutionInputs(fresh), { type: "check" }])
    expect(won.phase).toBe("won")
    const frozen = core.serialize(won)

    const after = core.step(
      won,
      [
        { type: "set", x: 0, y: 0, mark: MARK_CROSSED },
        { type: "clear" },
        { type: "check" },
      ],
      0,
    )
    expect(core.serialize(after)).toEqual(frozen)

    let lost = core.create(48, easy)
    for (let check = 0; check < lost.checkBudget; check += 1) {
      lost = core.step(lost, [{ type: "check" }], 0)
    }
    const lostBefore = core.serialize(lost)
    lost = core.step(lost, [{ type: "set", x: 0, y: 0, mark: MARK_FILLED }, { type: "clear" }, { type: "check" }], 0)
    expect(core.serialize(lost)).toEqual(lostBefore)
  })

  it("serializes every play-affecting field and round-trips it", () => {
    let state = core.create(49, hard)
    state = core.step(state, [{ type: "set", x: 3, y: 2, mark: MARK_FILLED }], 0)
    state = core.step(state, [{ type: "check" }], 0)

    const serialized = core.serialize(state) as {
      mode: string
      width: number
      height: number
      solution: number[]
      rowClues: number[][]
      colClues: number[][]
      complexity: number
      draft: number[]
      checksUsed: number
      undoneFills: number
      clearsUsed: number
      phase: NonogramState["phase"]
    }

    expect(serialized).toMatchObject({
      mode: "hard",
      width: 10,
      height: 10,
      complexity: state.complexity,
      checksUsed: 1,
      undoneFills: 0,
      clearsUsed: 0,
      phase: "playing",
    })
    expect(serialized.solution).toEqual([...state.solution])
    expect(serialized.rowClues).toEqual(state.rowClues.map((clue) => [...clue]))
    expect(serialized.colClues).toEqual(state.colClues.map((clue) => [...clue]))
    expect(serialized.draft).toEqual([...state.draft])

    const clone: NonogramState = {
      seed: state.seed,
      modeId: serialized.mode,
      width: serialized.width,
      height: serialized.height,
      solution: serialized.solution,
      rowClues: serialized.rowClues,
      colClues: serialized.colClues,
      complexity: serialized.complexity,
      draft: [...serialized.draft],
      checksUsed: serialized.checksUsed,
      checkBudget: checkBudgetFor(serialized.mode),
      undoneFills: serialized.undoneFills,
      clearsUsed: serialized.clearsUsed,
      phase: serialized.phase,
    }
    expect(core.serialize(clone)).toEqual(serialized)
  })

  it("declares the beta-3 score contract", () => {
    expect(meta.score).toEqual({ type: "higher", min: 0, max: MAX_SCORE, unit: "points" })
    expect(meta.leaderboard).toBe("replay")
    expect(meta.kind).toBe("turn")
    expect(meta.version).toBe("1.4.0")
    expect(meta.modes.map((mode) => mode.id)).toEqual(["easy", "hard", "expert"])
    expect(meta.modes.every((mode) => mode.ranked !== false)).toBe(true)
    expect(meta.controls.map((control) => control.keys)).toContain("Click / Drag")
    expect(meta.controls.map((control) => control.keys)).toContain("1 / 2 · P / C")
    expect(meta.controls.map((control) => control.keys)).toContain("Enter / Check")
  })
})

describe("nonogram replay fixture", () => {
  it("verifies the committed 3400-point two-check hard win", () => {
    const replay = fixture as unknown as Replay<NonogramInput>
    const result = verifyReplay(core, meta, replay)

    expect(result.ok).toBe(true)
    expect(result.score).toMatchObject({ value: 3400, won: true, ranked: true })
    expect(result.score?.detail).toMatchObject({
      mode: "hard",
      width: 10,
      height: 10,
      complexity: 3650,
      baseScore: 3400,
      checksUsed: 2,
      solved: true,
    })

    const state = result.state as {
      checksUsed: number
      phase: string
      width: number
      height: number
    }
    expect(state.phase).toBe("won")
    expect(state.checksUsed).toBe(2)
    expect(state.width).toBe(10)
    expect(state.height).toBe(10)
    expect(replay.modeId).toBe("hard")
    expect(replay.inputs.filter((event) => event.input.type === "check")).toHaveLength(2)
  })

  it("accepts a real Expert-length run instead of rejecting it at the hour", () => {
    // A first playtest of the 12 x 12 mode took 38 minutes; turn-based wall
    // clock also includes agent pauses. 90 minutes must still verify.
    const replay = fixture as unknown as Replay<NonogramInput>
    const slow: Replay<NonogramInput> = { ...replay, durationMs: 90 * 60 * 1000 }

    expect(verifyReplay(core, meta, slow).ok).toBe(true)
  })
})
