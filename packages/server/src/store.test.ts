import { describe, expect, it } from "vitest"
import { MemoryStore, type BoardEntry, type SeedAttemptRecord } from "./store"

function entry(playerId: string, value: number, type: "higher" | "lower" = "higher"): BoardEntry {
  return {
    playerId,
    achievedAt: 0,
    score: { value, type, won: false, ranked: true },
  }
}

describe("MemoryStore.rank", () => {
  it("shares rank on ties and counts strictly better scores", async () => {
    const store = new MemoryStore()
    await store.transaction(async (tx) => {
      await tx.putEntry("board", entry("a", 10))
      await tx.putEntry("board", entry("b", 10))
      await tx.putEntry("board", entry("c", 20))
    })

    expect(await store.rank("board", "a", "higher")).toBe(2)
    expect(await store.rank("board", "b", "higher")).toBe(2)
    expect(await store.rank("board", "c", "higher")).toBe(1)
  })

  it("ranks lower-is-better scores", async () => {
    const store = new MemoryStore()
    await store.transaction(async (tx) => {
      await tx.putEntry("board", entry("slow", 30, "lower"))
      await tx.putEntry("board", entry("fast", 10, "lower"))
    })

    expect(await store.rank("board", "slow", "lower")).toBe(2)
    expect(await store.rank("board", "fast", "lower")).toBe(1)
  })

  it("orders and ranks daily entries by moves, then time", async () => {
    const store = new MemoryStore()
    const daily = (playerId: string, rankKey: string): BoardEntry => ({
      ...entry(playerId, 1, "lower"),
      rankKey,
    })

    await store.transaction(async (tx) => {
      await tx.putEntry("daily", daily("second-try", "000100|0000000500"))
      await tx.putEntry("daily", daily("slow", "000200|0000001000"))
      await tx.putEntry("daily", daily("more-moves", "000300|0000000800"))
      await tx.putEntry("daily", daily("fewer-moves", "000200|0000000800"))
    })

    const top = await store.top("daily", 10, "lower", "rankKey")
    expect(top.map((item) => item.playerId)).toEqual([
      "second-try",
      "fewer-moves",
      "slow",
      "more-moves",
    ])
    expect(await store.rank("daily", "second-try", "lower", undefined, "rankKey")).toBe(1)
  })

  it("returns undefined for a player with no entry", async () => {
    const store = new MemoryStore()
    expect(await store.rank("board", "nobody", "higher")).toBeUndefined()
  })

  it("computes competition XP ranks for board enrichment", async () => {
    const store = new MemoryStore()
    const now = Date.now()
    for (const [playerId, xp] of [
      ["low", 20],
      ["high", 300],
      ["tie-a", 60],
      ["tie-b", 60],
      ["zero", 0],
    ] as const) {
      await store.ensurePlayer(`github:${playerId}`, {
        playerId,
        providerId: `github:${playerId}`,
        displayName: playerId,
        createdAt: now,
        updatedAt: now,
        xp,
      })
    }

    const summaries = await store.getXpSummaries(["high", "tie-a", "low", "zero", "nobody"])
    expect(summaries.get("high")?.rank).toBe(1)
    expect(summaries.get("high")?.level).toBe(2)
    expect(summaries.get("tie-a")?.rank).toBe(2)
    expect(summaries.get("tie-a")?.level).toBe(1)
    expect(summaries.get("low")?.rank).toBe(4)
    expect(summaries.has("zero")).toBe(false)
    expect(summaries.has("nobody")).toBe(false)
  })

  it("stores ghosts and removes them when the player is deleted", async () => {
    const store = new MemoryStore()
    await store.transaction(async (tx) => {
      await tx.putGhost({
        ghostId: "run-1",
        playerId: "ghost-player",
        gameId: "mineflag",
        modeId: "expert",
        seed: 42,
        createdAt: 0,
      })
    })

    expect((await store.getGhost("run-1"))?.seed).toBe(42)
    await store.deleteGhost("run-1")
    expect(await store.getGhost("run-1")).toBeUndefined()

    await store.transaction(async (tx) => {
      await tx.putGhost({
        ghostId: "run-2",
        playerId: "ghost-player",
        gameId: "mineflag",
        modeId: "expert",
        seed: 43,
        createdAt: 0,
      })
    })
    await store.deletePlayerData("ghost-player", "github:1")
    expect(await store.getGhost("run-2")).toBeUndefined()
  })
})

function seedAttempt(
  seedKey: string,
  playerId: string,
  hasEntry: boolean,
): SeedAttemptRecord {
  return {
    seedKey,
    gameId: "mineflag",
    modeId: "beginner",
    gameVersion: "1.2.0",
    seed: 42,
    playerId,
    attempts: 1,
    hasEntry,
    firstStartedAt: 100,
    updatedAt: 100,
  }
}

describe("MemoryStore rankKey ordering", () => {
  it("orders rankKey by code unit and puts missing keys last", async () => {
    const store = new MemoryStore()
    await store.transaction(async (tx) => {
      await tx.putEntry("rk", entry("missing", 1))
      await tx.putEntry("rk", { ...entry("b", 1), rankKey: "000200|0000000000" })
      await tx.putEntry("rk", { ...entry("a", 1), rankKey: "000100|0000000000" })
      await tx.putSeedEntry("seed-rk", entry("seed-missing", 1))
      await tx.putSeedEntry("seed-rk", {
        ...entry("seed-b", 1),
        rankKey: "000200|0000000000",
      })
      await tx.putSeedEntry("seed-rk", {
        ...entry("seed-a", 1),
        rankKey: "000100|0000000000",
      })
    })
    expect((await store.top("rk", 10, "higher", "rankKey")).map((item) => item.playerId)).toEqual([
      "a",
      "b",
      "missing",
    ])
    expect(
      (await store.topSeed("seed-rk", 10, "higher", "rankKey")).map((item) => item.playerId),
    ).toEqual(["seed-a", "seed-b", "seed-missing"])
  })
})

describe("MemoryStore.transaction", () => {
  it("serializes concurrent callers and recovers after a thrown error", async () => {
    const store = new MemoryStore()
    const outcomes = await Promise.all(
      [0, 1].map(() =>
        store.transaction(async (tx) => {
          const existing = await tx.getSeedAttempt("seed-key", "player-1")
          await Promise.resolve()
          if (existing) return "later"
          await tx.putSeedAttempt(seedAttempt("seed-key", "player-1", false))
          return "first"
        }),
      ),
    )
    expect([...outcomes].sort()).toEqual(["first", "later"])

    await expect(
      store.transaction(async () => {
        throw new Error("boom")
      }),
    ).rejects.toThrow("boom")

    await expect(
      store.transaction(async (tx) => {
        const existing = await tx.getSeedAttempt("seed-key", "player-1")
        return existing?.attempts ?? 0
      }),
    ).resolves.toBe(1)
  })
})

describe("MemoryStore seed data", () => {
  it("syncs displayName to seedBoards (hasEntry only) and ghosts, and deletes seed data on deletePlayerData", async () => {
    const store = new MemoryStore()
    const now = 1_000
    await store.ensurePlayer("github:42", {
      playerId: "seed-player",
      providerId: "github:42",
      displayName: "Old Name",
      createdAt: now,
      updatedAt: now,
    })

    await store.transaction(async (tx) => {
      await tx.putSeedAttempt(seedAttempt("seed-with-entry", "seed-player", true))
      await tx.putSeedEntry("seed-with-entry", {
        ...entry("seed-player", 12, "lower"),
        displayName: "Old Name",
        ghostId: "ghost-seed",
      })
      await tx.putSeedAttempt(seedAttempt("seed-abandoned", "seed-player", false))
      await tx.putSeedEntry("seed-abandoned", {
        ...entry("seed-player", 99, "lower"),
        displayName: "Old Name",
      })
      await tx.putGhost({
        ghostId: "ghost-seed",
        playerId: "seed-player",
        gameId: "mineflag",
        modeId: "beginner",
        seed: 42,
        displayName: "Old Name",
        createdAt: now,
      })
    })
    // Put the abandoned attempt's entry directly through the transaction after
    // the attempt so the test proves the hasEntry filter, not an absent row.
    await store.transaction(async (tx) => {
      await tx.putSeedEntry("seed-abandoned", {
        ...entry("seed-player", 99, "lower"),
        displayName: "Old Name",
      })
    })

    const renamed = await store.updatePlayerName("seed-player", "New Name")
    expect(renamed).toBeDefined()

    expect((await store.getSeedEntry("seed-with-entry", "seed-player"))?.displayName).toBe(
      "New Name",
    )
    expect((await store.getSeedEntry("seed-abandoned", "seed-player"))?.displayName).toBe(
      "Old Name",
    )
    expect((await store.getGhost("ghost-seed"))?.displayName).toBe("New Name")

    await store.deletePlayerData("seed-player", "github:42")
    expect(await store.getSeedAttempt("seed-with-entry", "seed-player")).toBeUndefined()
    expect(await store.getSeedAttempt("seed-abandoned", "seed-player")).toBeUndefined()
    expect(await store.getSeedEntry("seed-with-entry", "seed-player")).toBeUndefined()
    expect(await store.getSeedEntry("seed-abandoned", "seed-player")).toBeUndefined()
    expect(await store.getGhost("ghost-seed")).toBeUndefined()
  })
})
