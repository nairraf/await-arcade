import { existsSync, readFileSync, readdirSync } from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"
import type { Replay } from "@await-arcade/contract"
import { verifyReplay } from "@await-arcade/framework"
import { rankingPolicy } from "../../server/src/ranking"
import { games } from "./registry.generated"
import { ranksByMoves, showsServerTime } from "./ranking"
import { verifiers } from "../../server/src/registry.generated"

const gamesDir = fileURLToPath(new URL("../../../games", import.meta.url))

describe("cartridge contract", () => {
  it("keeps the shell and server registries in sync", () => {
    const shell = new Map(games.map((entry) => [entry.meta.id, entry.meta]))
    const server = new Map(Object.entries(verifiers))

    expect([...shell.keys()].sort()).toEqual([...server.keys()].sort())
    for (const [id, meta] of shell) {
      expect(server.get(id)?.meta.version, id).toBe(meta.version)
    }
  })

  it("declares coherent metadata for every cartridge and mode", () => {
    const ids = new Set<string>()

    for (const { meta, core } of games) {
      expect(meta.id, "game id").toMatch(/^[a-z][a-z0-9-]*$/)
      expect(ids.has(meta.id), `duplicate game id: ${meta.id}`).toBe(false)
      ids.add(meta.id)

      expect(meta.title.trim(), `${meta.id} title`).not.toBe("")
      expect(meta.description.trim(), `${meta.id} description`).not.toBe("")
      expect(meta.version, `${meta.id} version`).toMatch(/^\d+\.\d+\.\d+$/)
      expect(meta.modes.length, `${meta.id} modes`).toBeGreaterThan(0)
      expect(
        meta.modes.some((mode) => mode.ranked !== false),
        `${meta.id} has no ranked mode`,
      ).toBe(true)
      expect(meta.score.min, `${meta.id} score min`).toBeLessThanOrEqual(meta.score.max)
      expect(meta.maxDurationMs, `${meta.id} maxDurationMs`).toBeGreaterThan(0)
      expect(meta.display.width, `${meta.id} display width`).toBeGreaterThan(0)
      expect(meta.display.height, `${meta.id} display height`).toBeGreaterThan(0)

      if (meta.kind === "realtime") {
        expect(meta.tickRate ?? 0, `${meta.id} realtime tickRate`).toBeGreaterThan(0)
      } else {
        expect(meta.tickRate, `${meta.id} turn game tickRate`).toBeUndefined()
      }

      const modeIds = new Set<string>()
      for (const mode of meta.modes) {
        expect(mode.id, `${meta.id} mode id`).toMatch(/^[a-z][a-z0-9-]*$/)
        expect(modeIds.has(mode.id), `${meta.id} duplicate mode: ${mode.id}`).toBe(false)
        modeIds.add(mode.id)
        expect(mode.title.trim(), `${meta.id}/${mode.id} title`).not.toBe("")
        if (mode.variant !== undefined) {
          expect(
            meta.variants?.some((variant) => variant.id === mode.variant),
            `${meta.id}/${mode.id} unknown variant ${mode.variant}`,
          ).toBe(true)
        }
      }

      const variantIds = new Set<string>()
      for (const variant of meta.variants ?? []) {
        expect(variantIds.has(variant.id), `${meta.id} duplicate variant ${variant.id}`).toBe(false)
        variantIds.add(variant.id)
        expect(variant.title.trim(), `${meta.id}/${variant.id} variant title`).not.toBe("")
      }

      if (meta.ranking?.value === "moves") {
        expect(meta.score.type, `${meta.id} moves ranking needs a lower score`).toBe("lower")
        expect(meta.kind, `${meta.id} moves ranking needs a turn game`).toBe("turn")
      }
      if (meta.ranking?.tiebreakScope !== undefined) {
        expect(
          meta.ranking.tiebreak,
          `${meta.id} tiebreakScope without a tiebreak`,
        ).toBe("serverTime")
      }
      if (meta.ranking?.tiebreak !== undefined) {
        expect(meta.leaderboard, `${meta.id} timed ranking needs replay verification`).toBe(
          "replay",
        )
      }
      if (meta.ranking?.tiebreak === "serverTime") {
        // The stored rank key pads the primary value to six digits.
        expect(meta.score.max, `${meta.id} timed score max needs six digits`).toBeLessThan(
          1_000_000,
        )
        if (meta.ranking.value === "moves") {
          expect(
            meta.maxInputs ?? 10_000,
            `${meta.id} timed moves need six digits`,
          ).toBeLessThan(1_000_000)
        }
      }
      if (meta.clock !== undefined) {
        expect(meta.kind, `${meta.id} clock on a realtime game`).toBe("turn")
      }
      if (meta.dailyAnchor !== undefined) {
        expect(meta.kind, `${meta.id} daily anchor on a realtime game`).toBe("turn")
        for (const mode of meta.modes) {
          const state = core.create(12345, mode) as { width?: unknown; height?: unknown }
          const width = state.width
          const height = state.height
          expect(Number.isInteger(width), `${meta.id}/${mode.id} anchor width`).toBe(true)
          expect(Number.isInteger(height), `${meta.id}/${mode.id} anchor height`).toBe(true)
          const anchor = {
            type: "reveal",
            x: Math.floor((width as number) / 2),
            y: Math.floor((height as number) / 2),
          }
          const before = core.serialize(state)
          const next = core.step(state, [anchor], 0)
          expect(core.phase(next), `${meta.id}/${mode.id} anchor is playable`).toBe("playing")
          expect(
            core.serialize(next),
            `${meta.id}/${mode.id} anchor changes the state`,
          ).not.toEqual(before)
        }
      }
    }
  })

  it("keeps the server and shell ranking derivations in agreement", () => {
    for (const { meta } of games) {
      expect(rankingPolicy(meta).value === "moves", `${meta.id} primary value`).toBe(
        ranksByMoves(meta),
      )
      for (const daily of [false, true]) {
        expect(
          rankingPolicy(meta, daily ? "challenge" : undefined).timed,
          `${meta.id} timed daily=${daily}`,
        ).toBe(showsServerTime(meta, daily))
      }
    }
  })

  it("creates every mode deterministically with a rankable live score", () => {
    for (const { meta, core } of games) {
      for (const mode of meta.modes) {
        const first = core.create(12345, mode)
        const second = core.create(12345, mode)

        expect(core.phase(first), `${meta.id}/${mode.id} initial phase`).toBe("playing")
        expect(core.serialize(first), `${meta.id}/${mode.id} deterministic create`).toEqual(
          core.serialize(second),
        )
        expect(
          JSON.parse(JSON.stringify(core.serialize(first))),
          `${meta.id}/${mode.id} serializable state`,
        ).toEqual(core.serialize(first))

        const score = core.score(first, { elapsedMs: 0, ticks: 0 })
        expect(Number.isFinite(score.value), `${meta.id}/${mode.id} live score`).toBe(true)
        expect(score.value, `${meta.id}/${mode.id} score min`).toBeGreaterThanOrEqual(
          meta.score.min,
        )
        expect(score.value, `${meta.id}/${mode.id} score max`).toBeLessThanOrEqual(meta.score.max)
        expect(score.type, `${meta.id}/${mode.id} score type`).toBe(meta.score.type)
      }
    }
  })

  it("has a verified replay fixture for every ranked mode", () => {
    for (const { meta, core } of games) {
      const rankedModes = meta.modes
        .filter((mode) => mode.ranked !== false)
        .map((mode) => mode.id)
        .sort()
      const fixturesDir = path.join(gamesDir, meta.id, "fixtures")
      const files = existsSync(fixturesDir)
        ? readdirSync(fixturesDir)
            .filter((name) => name.endsWith(".json"))
            .map((name) => name.slice(0, -".json".length))
            .sort()
        : []

      expect(files, `${meta.id} fixture modes`).toEqual(rankedModes)

      for (const modeId of rankedModes) {
        const replay = JSON.parse(
          readFileSync(path.join(fixturesDir, `${modeId}.json`), "utf8"),
        ) as Replay

        expect(replay.gameId, `${meta.id}/${modeId} fixture game`).toBe(meta.id)
        expect(replay.gameVersion, `${meta.id}/${modeId} fixture version`).toBe(meta.version)
        expect(replay.modeId, `${meta.id}/${modeId} fixture mode`).toBe(modeId)

        const result = verifyReplay(core, meta, replay)
        expect(result.ok, `${meta.id}/${modeId} fixture: ${result.reason ?? "unknown"}`).toBe(true)
        expect(Number.isFinite(result.score?.value), `${meta.id}/${modeId} fixture score`).toBe(true)
        expect(result.score!.value).toBeGreaterThanOrEqual(meta.score.min)
        expect(result.score!.value).toBeLessThanOrEqual(meta.score.max)
      }
    }
  })
})
