import { describe, expect, it } from "vitest"
import { runPolicy } from "@await-arcade/framework"
import { games } from "./registry.generated"
import { qaPolicies } from "./qa.registry.generated"

/**
 * Registry-wide policy smoke: every cartridge exposes deterministic QA
 * policies for its ranked modes. Running a policy twice with the same seed
 * must produce the same state, score, and replay; the policy must stay within
 * the game's input/time bounds and never leave the valid score range.
 */

const SEED = 20261219
const TURN_CAP = 240
const TICK_CAP = 300

describe("cartridge QA policies", () => {
  it("has a policy module for every registered cartridge", () => {
    expect(Object.keys(qaPolicies).sort()).toEqual(games.map((entry) => entry.meta.id).sort())
  })

  for (const entry of games) {
    const { meta, core } = entry
    const factory = qaPolicies[meta.id]

    for (const mode of meta.modes) {
      it(`${meta.id}/${mode.id} provides deterministic policies${mode.ranked === false ? " (unranked)" : ""}`, () => {
        expect(factory, `${meta.id} policy factory`).toBeDefined()
        const policies = factory!(mode)
        const names = Object.keys(policies)
        if (mode.ranked !== false) {
          expect(names.length, `${meta.id}/${mode.id} ranked QA policies`).toBeGreaterThan(0)
        }

        for (const name of names) {
          const policy = policies[name]!
          const options =
            meta.kind === "realtime"
              ? { seed: SEED, mode, maxTicks: TICK_CAP }
              : { seed: SEED, mode, maxInputs: TURN_CAP }

          const first = runPolicy(core, meta, mode, policy, options)
          const second = runPolicy(core, meta, mode, policy, options)

          expect(second.state, `${meta.id}/${mode.id}/${name} state deterministic`).toEqual(
            first.state,
          )
          expect(second.score, `${meta.id}/${mode.id}/${name} score deterministic`).toEqual(
            first.score,
          )
          expect(second.replay, `${meta.id}/${mode.id}/${name} replay deterministic`).toEqual(
            first.replay,
          )

          expect(first.inputs, `${meta.id}/${mode.id}/${name} emits inputs`).toBeGreaterThan(0)
          expect(["playing", "won", "lost"]).toContain(first.phase)
          expect(first.replay.inputs.length).toBeLessThanOrEqual(meta.maxInputs ?? 10_000)
          expect(first.elapsedMs).toBeLessThanOrEqual(meta.maxDurationMs)
          expect(first.score.type).toBe(meta.score.type)
          expect(first.score.value).toBeGreaterThanOrEqual(meta.score.min)
          expect(first.score.value).toBeLessThanOrEqual(meta.score.max)
          expect(Number.isFinite(first.score.value)).toBe(true)
        }
      })
    }
  }
})
