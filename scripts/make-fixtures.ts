import { mkdirSync, writeFileSync } from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import type { Mode } from "@await-arcade/contract"
import { playRealtime, playTurn } from "../packages/framework/src/testkit"
import { core as cyclesCore } from "../games/light-cycles/src/core"
import { meta as cyclesMeta } from "../games/light-cycles/src/meta"
import { core as minesCore } from "../games/mineflag/src/core"
import { meta as minesMeta } from "../games/mineflag/src/meta"
import type { MineInput } from "../games/mineflag/src/core"
import { core as mergeCore } from "../games/mergegrid/src/core"
import { meta as mergeMeta } from "../games/mergegrid/src/meta"
import type { MergeInput } from "../games/mergegrid/src/core"
import { core as brickstormCore } from "../games/brickstorm/src/core"
import { meta as brickstormMeta } from "../games/brickstorm/src/meta"
import { core as lockCore } from "../games/lockstep/src/core"
import { meta as lockMeta } from "../games/lockstep/src/meta"
import { greedySolve } from "../games/lockstep/solver"
import { core as codeCore } from "../games/codebreaker/src/core"
import { meta as codeMeta } from "../games/codebreaker/src/meta"
import type { CodebreakerInput } from "../games/codebreaker/src/core"
import { MARK_FILLED, core as nonogramCore } from "../games/nonogram/src/core"
import { meta as nonogramMeta } from "../games/nonogram/src/meta"
import type { NonogramInput } from "../games/nonogram/src/core"
import { core as tileCore } from "../games/tilechain/src/core"
import { meta as tileMeta } from "../games/tilechain/src/meta"
import type { TilechainInput } from "../games/tilechain/src/core"
import {
  boardModeFor,
  core as crateCore,
  DIRS as CRATE_DIRS,
  generateBoard,
  roomScore,
  roomSeed,
} from "../games/crates/src/core"
import { meta as crateMeta } from "../games/crates/src/meta"
import type { CrateInput, CrateModeId, CrateState } from "../games/crates/src/core"
import {
  core as routerCore,
  generateBoard as generateRouterBoard,
  periodOf as routerPeriodOf,
  rotateMask as rotateRouterMask,
} from "../games/router/src/core"
import type { RouterInput } from "../games/router/src/core"
import { meta as routerMeta } from "../games/router/src/meta"

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")

type Result = {
  readonly replay: unknown
  readonly state: unknown
  readonly score: { readonly value: number }
  readonly verified: { readonly ok: boolean; readonly reason?: string }
}

const written: string[] = []

function writeFixture(gameId: string, modeId: string, result: Result, label: string): void {
  if (!result.verified.ok) {
    throw new Error(`${label} fixture failed: ${result.verified.reason ?? "unknown"}`)
  }
  const dir = path.join(root, "games", gameId, "fixtures")
  mkdirSync(dir, { recursive: true })
  const file = path.join(dir, `${modeId}.json`)
  writeFileSync(file, `${JSON.stringify(result.replay, null, 2)}\n`)
  written.push(`${gameId}/${modeId}: score=${result.score.value}`)
}

/* ------------------------------------------------------------------ */
/* Mineflag: reveal every safe cell in every ranked mode               */
/* ------------------------------------------------------------------ */

function mineInputs(seed: number, mode: Mode): MineInput[] {
  const first: MineInput = { type: "reveal", x: 0, y: 0 }
  const state = minesCore.step(minesCore.create(seed, mode), [first], 0)
  const inputs: MineInput[] = [first]

  for (let y = 0; y < state.height; y += 1) {
    for (let x = 0; x < state.width; x += 1) {
      const cell = state.cells[y * state.width + x]!
      if (!cell.mine && !cell.revealed) inputs.push({ type: "reveal", x, y })
    }
  }

  return inputs
}

for (const mode of minesMeta.modes) {
  const inputs = mineInputs(42, mode)
  const result = playTurn(minesCore, minesMeta, {
    seed: 42,
    mode,
    inputs,
    durationMs: 20_000,
  })
  writeFixture("mineflag", mode.id, result, `mineflag/${mode.id}`)
}

/* ------------------------------------------------------------------ */
/* Light Cycles: ranked solo mode                                      */
/* ------------------------------------------------------------------ */

{
  const mode = cyclesMeta.modes.find((item) => item.id === "solo")
  if (!mode) throw new Error("light-cycles: missing solo mode")
  const result = playRealtime(cyclesCore, cyclesMeta, {
    seed: 123,
    mode,
    ticks: 4000,
    inputs: [],
  })
  writeFixture("light-cycles", mode.id, result, "light-cycles/solo")
}

/* ------------------------------------------------------------------ */
/* Mergegrid: classic                                                  */
/* ------------------------------------------------------------------ */

function mergeInputs(seed: number): MergeInput[] {
  const mode = mergeMeta.modes[0]!
  const cycle = ["left", "up", "right", "down"] as const
  const inputs: MergeInput[] = []
  let state = mergeCore.create(seed, mode)

  for (let move = 0; move < 20_000 && state.phase === "playing"; move += 1) {
    const input: MergeInput = { direction: cycle[move % cycle.length]! }
    inputs.push(input)
    state = mergeCore.step(state, [input], 0)
  }

  return inputs
}

{
  const mode = mergeMeta.modes[0]!
  const result = playTurn(mergeCore, mergeMeta, {
    seed: 42,
    mode,
    inputs: mergeInputs(42),
    durationMs: 60_000,
  })
  writeFixture("mergegrid", mode.id, result, "mergegrid/classic")
}

/* ------------------------------------------------------------------ */
/* Brickstorm: classic                                                 */
/* ------------------------------------------------------------------ */

{
  const mode = brickstormMeta.modes[0]!
  const result = playRealtime(brickstormCore, brickstormMeta, {
    seed: 77,
    mode,
    ticks: 20_000,
    inputs: [
      { tick: 30, input: { target: 80 } },
      { tick: 90, input: { target: 240 } },
    ],
  })
  writeFixture("brickstorm", mode.id, result, "brickstorm/classic")
}

/* ------------------------------------------------------------------ */
/* Lockstep: skirmish (greedy win) + endless (some points then loss)   */
/* ------------------------------------------------------------------ */

for (const mode of lockMeta.modes) {
  const inputs =
    mode.id === "endless"
      ? [...greedySolve(10, mode, 20), ...Array.from({ length: 80 }, () => ({ action: "wait" as const }))]
      : greedySolve(10, mode, 200)
  const result = playTurn(lockCore, lockMeta, {
    seed: 10,
    mode,
    inputs,
    durationMs: 12_000,
  })
  writeFixture("lockstep", mode.id, result, `lockstep/${mode.id}`)
  if (mode.id === "endless") {
    const state = result.state as { phase: string; points: number }
    if (state.phase !== "lost" || state.points <= 0) {
      throw new Error(
        `lockstep/endless fixture shape drifted: phase=${state.phase} points=${state.points}`,
      )
    }
  }
}

/* ------------------------------------------------------------------ */
/* Codebreaker: solve every mode from its own secret                   */
/* ------------------------------------------------------------------ */

function codebreakerInputs(seed: number, mode: Mode): CodebreakerInput[] {
  const state = codeCore.create(seed, mode)
  const inputs: CodebreakerInput[] = []

  const enterRow = (symbols: readonly number[]): void => {
    symbols.forEach((symbol, slot) => {
      for (let step = 0; step <= symbol; step += 1) inputs.push({ type: "cycle", delta: 1 })
      if (slot < symbols.length - 1) inputs.push({ type: "slot", delta: 1 })
    })
    inputs.push({ type: "submit" })
  }

  enterRow(state.secret.map((symbol) => (symbol + 1) % state.symbols))
  enterRow(state.secret)
  return inputs
}

for (const mode of codeMeta.modes) {
  const seed = mode.id === "classic" ? 20260418 : 20260419
  const inputs = codebreakerInputs(seed, mode)
  const result = playTurn(codeCore, codeMeta, {
    seed,
    mode,
    inputs,
    durationMs: 24_000,
  })
  writeFixture("codebreaker", mode.id, result, `codebreaker/${mode.id}`)
  const state = result.state as { attemptsUsed: number }
  if (state.attemptsUsed !== 2 || result.score.value !== 900) {
    throw new Error(
      `codebreaker/${mode.id} fixture shape drifted: attempts=${state.attemptsUsed} score=${result.score.value}`,
    )
  }
}

/* ------------------------------------------------------------------ */
/* Nonogram: fill the solution after one failed check, then check       */
/* ------------------------------------------------------------------ */

function nonogramInputs(seed: number, mode: Mode): NonogramInput[] {
  const state = nonogramCore.create(seed, mode)
  const inputs: NonogramInput[] = [{ type: "check" }]

  for (let index = 0; index < state.solution.length; index += 1) {
    if (state.solution[index] !== 1) continue
    inputs.push({
      type: "set",
      x: index % state.width,
      y: Math.floor(index / state.width),
      mark: MARK_FILLED,
    })
  }

  inputs.push({ type: "check" })
  return inputs
}

const NONOGRAM_SEED = 20260419
const nonogramScores: Record<string, number> = { easy: 1375, hard: 3400, expert: 5535 }
for (const mode of nonogramMeta.modes) {
  const inputs = nonogramInputs(NONOGRAM_SEED, mode)
  const result = playTurn(nonogramCore, nonogramMeta, {
    seed: NONOGRAM_SEED,
    mode,
    inputs,
    durationMs: 60_000,
  })
  writeFixture("nonogram", mode.id, result, `nonogram/${mode.id}`)
  const state = result.state as { checksUsed: number }
  if (
    inputs.filter((input) => input.type === "check").length !== 2 ||
    state.checksUsed !== 2 ||
    result.score.value !== nonogramScores[mode.id]
  ) {
    throw new Error(
      `nonogram/${mode.id} fixture shape drifted: checks=${state.checksUsed} score=${result.score.value}`,
    )
  }
}

/* ------------------------------------------------------------------ */
/* Tile Chain Drop: skirmish win + endless loss                        */
/* ------------------------------------------------------------------ */

{
  const mode = tileMeta.modes.find((item) => item.id === "skirmish")!
  const columns = [
    3, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 3, 0, 0, 0, 0, 0, 0, 0, 0, 2, 4, 0, 0, 2, 0,
  ]
  const inputs: TilechainInput[] = columns.map((col) => ({ type: "drop", col }))
  const result = playTurn(tileCore, tileMeta, {
    seed: 285,
    mode,
    inputs,
    durationMs: 45_000,
  })
  writeFixture("tilechain", mode.id, result, `tilechain/${mode.id}`)
  const state = result.state as {
    phase: string
    dropsUsed: number
    clearedTiles: number
    crackedCleared: number
    maxChain: number
    chainPoints: number
  }
  if (
    inputs.length !== 28 ||
    state.phase !== "won" ||
    state.dropsUsed !== 28 ||
    state.clearedTiles !== 32 ||
    state.crackedCleared !== 4 ||
    state.maxChain !== 7 ||
    state.chainPoints !== 3420 ||
    result.score.value !== 3795
  ) {
    throw new Error(
      `tilechain/skirmish fixture shape drifted: inputs=${inputs.length} phase=${state.phase} drops=${state.dropsUsed} cleared=${state.clearedTiles} cracked=${state.crackedCleared} maxChain=${state.maxChain} chainPoints=${state.chainPoints} score=${result.score.value}`,
    )
  }
}

{
  const mode = tileMeta.modes.find((item) => item.id === "endless")!
  const seed = 11
  let state = tileCore.create(seed, mode)
  const inputs: TilechainInput[] = []
  for (let turn = 0; turn < 200 && state.phase === "playing"; turn += 1) {
    let placed = false
    for (let offset = 0; offset < 7; offset += 1) {
      const input: TilechainInput = { type: "drop", col: (turn + offset) % 7 }
      const next = tileCore.step(state, [input], 0)
      if (next !== state) {
        inputs.push(input)
        state = next
        placed = true
        break
      }
    }
    if (!placed) break
  }
  const result = playTurn(tileCore, tileMeta, {
    seed,
    mode,
    inputs,
    durationMs: 45_000,
  })
  writeFixture("tilechain", mode.id, result, `tilechain/${mode.id}`)
  if ((result.state as { phase: string }).phase !== "lost") {
    throw new Error(`tilechain/endless fixture did not finish: ${(result.state as { phase: string }).phase}`)
  }
}

/* ------------------------------------------------------------------ */
/* Circuit Router: restore every mode's reference spanning tree        */
/* ------------------------------------------------------------------ */

function routerInputs(seed: number, mode: Mode): { inputs: RouterInput[]; par: number } {
  const generated = generateRouterBoard(seed, mode)
  const first = generated.initialMasks.findIndex((mask) => routerPeriodOf(mask) > 1)
  if (first < 0) throw new Error("router fixture needs a rotatable tile")
  const inputs: RouterInput[] = [
    {
      type: "rotate",
      x: first % generated.width,
      y: Math.floor(first / generated.width),
      dir: 1,
    },
    {
      type: "rotate",
      x: first % generated.width,
      y: Math.floor(first / generated.width),
      dir: -1,
    },
  ]

  for (let index = 0; index < generated.initialMasks.length; index += 1) {
    const solved = generated.solvedMasks[index]!
    const initial = generated.initialMasks[index]!
    const period = routerPeriodOf(solved)
    if (period === 1) continue
    const offset = [0, 1, 2, 3].find((steps) => rotateRouterMask(solved, steps) === initial)
    if (offset === undefined) throw new Error(`router fixture: cell ${index} is not a rotation of solved`)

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

  return { inputs, par: generated.par }
}

const ROUTER_SEED = 20260420
for (const mode of routerMeta.modes) {
  const { inputs, par } = routerInputs(ROUTER_SEED, mode)
  const result = playTurn(routerCore, routerMeta, {
    seed: ROUTER_SEED,
    mode,
    inputs,
    durationMs: 60_000,
  })
  writeFixture("router", mode.id, result, `router/${mode.id}`)
  const state = result.state as { par: number; phase: string; rotationsUsed: number }
  if (mode.id === "easy" && (par !== 19 || state.phase !== "won" || state.rotationsUsed !== 21 || result.score.value !== 3076)) {
    throw new Error(
      `router/easy fixture shape drifted: par=${par} statePar=${state.par} inputs=${inputs.length} rotations=${state.rotationsUsed} phase=${state.phase} score=${result.score.value}`,
    )
  }
  if (mode.id === "hard" && (par !== 34 || state.phase !== "won")) {
    throw new Error(`router/hard fixture shape drifted: par=${par} phase=${state.phase}`)
  }
}

/* ------------------------------------------------------------------ */
/* Crate Pusher: easy, hard, and endless (solve two rooms then trap)   */
/* ------------------------------------------------------------------ */

const CRATES_SEED = 20260421

{
  const mode = crateMeta.modes.find((item) => item.id === "easy")!
  const room1 = generateBoard(roomSeed(CRATES_SEED, 1), "easy")
  const room2 = generateBoard(roomSeed(CRATES_SEED, 2), "easy")
  const room3 = generateBoard(roomSeed(CRATES_SEED, 3), "easy")
  const inputs: CrateInput[] = [
    { type: "move", dir: "up" },
    { type: "move", dir: "down" },
    ...room1.optimalSolution,
    ...room2.optimalSolution,
    ...room3.optimalSolution,
  ]
  const expectedScore =
    roomScore("easy", 1, room1.par, room1.par + 2) +
    roomScore("easy", 2, room2.par, room2.par) +
    roomScore("easy", 3, room3.par, room3.par)
  const expectedMoves = room1.par + 2 + room2.par + room3.par
  const result = playTurn(crateCore, crateMeta, {
    seed: CRATES_SEED,
    mode,
    inputs,
    durationMs: 30_000,
  })
  writeFixture("crates", mode.id, result, `crates/${mode.id}`)
  const state = result.state as { phase: string; room: number; movesUsed: number }
  if (
    inputs.length !== expectedMoves ||
    room1.par !== 21 ||
    state.phase !== "won" ||
    state.room !== 3 ||
    state.movesUsed !== expectedMoves ||
    result.score.value !== expectedScore
  ) {
    throw new Error(
      `crates/easy fixture shape drifted: inputs=${inputs.length} expected=${expectedMoves} par=${room1.par} phase=${state.phase} room=${state.room} moves=${state.movesUsed} score=${result.score.value} expectedScore=${expectedScore}`,
    )
  }
}

{
  const mode = crateMeta.modes.find((item) => item.id === "hard")!
  const inputs: CrateInput[] = []
  for (let room = 1; room <= 3; room += 1) {
    const board = generateBoard(roomSeed(CRATES_SEED, room), "hard")
    inputs.push(...board.optimalSolution)
  }
  const result = playTurn(crateCore, crateMeta, {
    seed: CRATES_SEED,
    mode,
    inputs,
    durationMs: 30_000,
  })
  writeFixture("crates", mode.id, result, `crates/${mode.id}`)
  const state = result.state as { phase: string; room: number }
  if (state.phase !== "won" || state.room !== 3) {
    throw new Error(`crates/hard fixture shape drifted: phase=${state.phase} room=${state.room}`)
  }
}

{
  const mode = crateMeta.modes.find((item) => item.id === "endless")!
  let state = crateCore.create(CRATES_SEED, mode)
  const inputs: CrateInput[] = []
  for (let room = 1; room <= 2; room += 1) {
    const board = generateBoard(roomSeed(CRATES_SEED, room), boardModeFor(mode.id as CrateModeId, room))
    for (const input of board.optimalSolution) {
      inputs.push(input)
      state = crateCore.step(state, [input], 0)
    }
  }
  const key = (candidate: CrateState): string =>
    `${candidate.phase}:${candidate.room}:${candidate.operator}:${[...candidate.crates]
      .sort((a, b) => a - b)
      .join(",")}`
  const seen = new Set<string>([key(state)])
  const queue: Array<{ state: CrateState; path: CrateInput[] }> = [{ state, path: [] }]
  let trap: CrateInput[] | undefined
  while (queue.length > 0 && seen.size < 50_000 && !trap) {
    const current = queue.shift()!
    for (const dir of CRATE_DIRS) {
      const input: CrateInput = { type: "move", dir }
      const next = crateCore.step(current.state, [input], 0)
      if (next === current.state) continue
      if (next.phase !== "playing") {
        trap = [...current.path, input]
        break
      }
      const nextKey = key(next)
      if (seen.has(nextKey)) continue
      seen.add(nextKey)
      queue.push({ state: next, path: [...current.path, input] })
    }
  }
  if (!trap) throw new Error("crates/endless: could not find a deterministic corner-trap line")
  inputs.push(...trap)
  const result = playTurn(crateCore, crateMeta, {
    seed: CRATES_SEED,
    mode,
    inputs,
    durationMs: 30_000,
  })
  writeFixture("crates", mode.id, result, `crates/${mode.id}`)
  const finalState = result.state as { phase: string; lossReason: string }
  if (finalState.phase !== "lost" || finalState.lossReason !== "stuck") {
    throw new Error(
      `crates/endless fixture shape drifted: phase=${finalState.phase} reason=${finalState.lossReason}`,
    )
  }
}

/* ------------------------------------------------------------------ */
/* Coverage assertion: every ranked mode has a fixture                 */
/* ------------------------------------------------------------------ */

const expected = new Map<string, string[]>()
for (const meta of [
  brickstormMeta,
  codeMeta,
  crateMeta,
  cyclesMeta,
  lockMeta,
  mergeMeta,
  minesMeta,
  nonogramMeta,
  routerMeta,
  tileMeta,
]) {
  expected.set(
    meta.id,
    meta.modes.filter((mode) => mode.ranked !== false).map((mode) => mode.id),
  )
}

for (const [gameId, modeIds] of expected) {
  for (const modeId of modeIds) {
    if (!written.some((line) => line.startsWith(`${gameId}/${modeId}:`))) {
      throw new Error(`fixtures: missing ranked mode ${gameId}/${modeId}`)
    }
  }
}

for (const line of written) console.log(line)
console.log(`Wrote ${written.length} fixtures.`)
