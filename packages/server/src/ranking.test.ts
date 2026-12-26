import type { GameMeta } from "@await-arcade/contract"
import { describe, expect, it } from "vitest"
import { compareRanked, rankingPolicy, rankKeyFor } from "./ranking"
import { verifiers } from "./registry.generated"

function metaFor(gameId: string): GameMeta {
  const entry = verifiers[gameId]
  if (!entry) throw new Error(`missing game ${gameId}`)
  return entry.meta
}

describe("ranking policy", () => {
  it("orders the puzzle boards by server time", () => {
    for (const gameId of ["nonogram", "router", "tilechain", "crates"]) {
      expect(rankingPolicy(metaFor(gameId))).toEqual({ value: "score", timed: true })
      expect(rankingPolicy(metaFor(gameId), "2026-11-27")).toEqual({
        value: "score",
        timed: true,
      })
    }
  })

  it("limits Mineflag's time tiebreak to daily boards", () => {
    expect(rankingPolicy(metaFor("mineflag"))).toEqual({ value: "moves", timed: false })
    expect(rankingPolicy(metaFor("mineflag"), "2026-11-27")).toEqual({
      value: "moves",
      timed: true,
    })
  })

  it("leaves ordinary boards on plain score order", () => {
    for (const gameId of ["brickstorm", "codebreaker", "light-cycles", "lockstep", "mergegrid"]) {
      expect(rankingPolicy(metaFor(gameId))).toEqual({ value: "score", timed: false })
      expect(rankingPolicy(metaFor(gameId), "2026-11-27")).toEqual({
        value: "score",
        timed: false,
      })
    }
  })
})

describe("server rank key", () => {
  it("turns higher scores into an ascending penalty", () => {
    expect(rankKeyFor("higher", 10_000, 9_500, 5_000)).toBe("000500|0000005000")
    expect(rankKeyFor("higher", 10_000, 9_500, 12_000)).toBe("000500|0000012000")
  })

  it("keeps lower scores ascending", () => {
    expect(rankKeyFor("lower", 100_000, 42, 5_000)).toBe("000042|0000005000")
  })

  it("clamps and rounds the elapsed time", () => {
    expect(rankKeyFor("higher", 100, 100, -50)).toBe("000000|0000000000")
    expect(rankKeyFor("higher", 100, 100, 12_345_678_901)).toBe("000000|9999999999")
    expect(rankKeyFor("higher", 100, 100, 999.6)).toBe("000000|0000001000")
  })

  it("clamps the primary into the fixed six-digit field", () => {
    expect(rankKeyFor("lower", 2_000_000, 2_000_000, 0)).toBe("999999|0000000000")
    expect(rankKeyFor("higher", 2_000_000, 2_000_000, 0)).toBe("000000|0000000000")
    expect(rankKeyFor("higher", 1_000_000, 1, 0)).toBe("999999|0000000000")
  })

  it("sorts an earlier run first at the same value", () => {
    const fast = rankKeyFor("higher", 10_000, 9_500, 5_000)
    const slow = rankKeyFor("higher", 10_000, 9_500, 15_000)
    expect(fast < slow).toBe(true)
    expect(rankKeyFor("lower", 100_000, 42, 5_000) < rankKeyFor("lower", 100_000, 43, 5_000)).toBe(
      true,
    )
  })
})

describe("target comparison", () => {
  it("compareRanked respects higher, lower, moves, and rankKey tiebreak", () => {
    const higherMeta = metaFor("light-cycles")
    const higher = (value: number) => ({
      score: { value, type: "higher" as const, won: true, ranked: true },
    })

    expect(compareRanked(higherMeta, higher(120), higher(80))).toEqual({
      outcome: "beat",
      delta: 40,
      decidedByTiebreak: false,
    })
    expect(compareRanked(higherMeta, higher(80), higher(120))).toEqual({
      outcome: "behind",
      delta: -40,
      decidedByTiebreak: false,
    })
    expect(compareRanked(higherMeta, higher(100), higher(100))).toEqual({
      outcome: "tied",
      delta: 0,
      decidedByTiebreak: false,
    })

    // Mineflag boards use the verified move count (lower is better).
    const movesMeta = metaFor("mineflag")
    const moves = (value: number) => ({
      score: { value, type: "lower" as const, won: true, ranked: true },
    })
    expect(compareRanked(movesMeta, moves(41), moves(45))).toEqual({
      outcome: "beat",
      delta: 4,
      decidedByTiebreak: false,
    })
    expect(compareRanked(movesMeta, moves(47), moves(45))).toEqual({
      outcome: "behind",
      delta: -2,
      decidedByTiebreak: false,
    })

    // Nonogram is timed: equal score falls through to the server rank key.
    const timedMeta = metaFor("nonogram")
    const timed = (value: number, rankKey: string) => ({
      score: { value, type: "higher" as const, won: true, ranked: true },
      rankKey,
    })
    expect(
      compareRanked(
        timedMeta,
        timed(1000, "000000|0000010000"),
        timed(1000, "000000|0000020000"),
      ),
    ).toEqual({ outcome: "beat", delta: 0, decidedByTiebreak: true })
    expect(
      compareRanked(
        timedMeta,
        timed(1000, "000000|0000030000"),
        timed(1000, "000000|0000020000"),
      ),
    ).toEqual({ outcome: "behind", delta: 0, decidedByTiebreak: true })
    expect(
      compareRanked(
        timedMeta,
        timed(1000, "000000|0000020000"),
        timed(1000, "000000|0000020000"),
      ),
    ).toEqual({ outcome: "tied", delta: 0, decidedByTiebreak: false })
  })
})
