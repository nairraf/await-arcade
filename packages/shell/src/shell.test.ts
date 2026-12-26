// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest"
import type {
  GameCore,
  GameEntry,
  GameHost,
  GameMeta,
  Score,
} from "@await-arcade/contract"
import { createArcade, type Arcade } from "./index"
import { LocalHost } from "./host"
import { SEED_LEGEND, seedWarning } from "./ui"
import { ARCADE_VERSION } from "./version"

/**
 * The shell is where identity, submission and the run overlays live, so it is
 * the one place a regression cannot be caught by a cartridge test. This file
 * drives a minimal turn-based cartridge through the real shell in a DOM.
 */

interface TestState {
  readonly phase: "playing" | "lost"
  readonly moves: number
}

const meta: GameMeta = {
  id: "test-game",
  title: "Test Game",
  description: "Minimal cartridge for the shell flow",
  author: "test",
  version: "1.0.0",
  engines: { arcade: "^0.1.0" },
  kind: "turn",
  modes: [{ id: "solo", title: "Solo" }],
  score: { type: "higher", min: 0, max: 100 },
  leaderboard: "replay",
  status: "stable",
  controls: [],
  display: { surface: "dom", width: 320, height: 240 },
  maxDurationMs: 60_000,
}

const score = (state: TestState): Score => ({
  value: state.moves,
  type: "higher",
  won: false,
  ranked: state.phase !== "playing",
})

const core: GameCore<TestState, number> = {
  create: () => ({ phase: "playing", moves: 0 }),
  step: (state) => ({ phase: "lost", moves: state.moves + 1 }),
  phase: (state) => state.phase,
  score,
  serialize: (state) => state,
}

let dispatch: ((input: number) => void) | undefined
let arcade: Arcade | undefined

const entry: GameEntry = {
  meta,
  core,
  view: (context) => {
    dispatch = context.dispatch
    return { render: () => undefined, destroy: () => undefined }
  },
}

function makeHost(): GameHost {
  const store = new Map<string, unknown>()
  return {
    name: "test",
    storage: {
      get: <T,>(key: string): T | undefined => store.get(key) as T | undefined,
      set: (key, value) => {
        store.set(key, value)
      },
      remove: (key) => {
        store.delete(key)
      },
    },
    audio: { play: () => undefined, muted: () => true, toggle: () => true },
    toast: () => undefined,
    best: () => undefined,
    start: async () => ({ seed: 7, runId: "run-1" }),
    submit: async (run) => ({ ok: true, score: run.score, rank: 1 }),
    board: async () => [],
    authState: async () => ({ signedIn: true, playerId: "player-1" }),
  }
}

async function mount(): Promise<HTMLElement> {
  document.body.innerHTML = '<div id="arcade"></div>'
  const root = document.querySelector<HTMLElement>("#arcade")!
  arcade = createArcade({ root, games: [entry], host: makeHost() })
  return root
}

async function startRun(root: HTMLElement): Promise<(input: number) => void> {
  const play = [...root.querySelectorAll("button")].find(
    (button) => button.textContent === "Play",
  )
  expect(play, "Play button").toBeDefined()
  dispatch = undefined
  play!.click()
  await vi.waitFor(() => expect(dispatch).toBeDefined())
  return dispatch!
}

function overlay(root: HTMLElement): HTMLElement {
  return root.querySelector<HTMLElement>(".arcade-overlay")!
}

function overlayButton(root: HTMLElement, label: string): HTMLButtonElement {
  const button = [...overlay(root).querySelectorAll("button")].find(
    (candidate) => candidate.textContent === label,
  )
  expect(button, `${label} button`).toBeDefined()
  return button as HTMLButtonElement
}

function gameAction(root: HTMLElement, label: string): HTMLButtonElement {
  const button = [...root.querySelectorAll<HTMLButtonElement>(".arcade-game-actions button")].find(
    (candidate) => candidate.textContent === label,
  )
  expect(button, `${label} game action`).toBeDefined()
  return button!
}

function pauseButton(root: HTMLElement): HTMLButtonElement {
  const button = [...root.querySelectorAll<HTMLButtonElement>(".arcade-game-actions button")].find(
    (candidate) => /^(Pause|Resume|Results)$/.test(candidate.textContent ?? ""),
  )
  expect(button, "Pause/Resume button").toBeDefined()
  return button!
}

afterEach(() => {
  arcade?.destroy()
  arcade = undefined
  dispatch = undefined
  document.body.innerHTML = ""
})

describe("shell run overlays", () => {
  it("shows the release version from root package.json in the footer", async () => {
    const root = await mount()
    const foot = root.querySelector(".arcade-foot")
    expect(foot?.textContent).toContain(`Await Arcade v${ARCADE_VERSION}`)
    expect(ARCADE_VERSION).toMatch(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/)
  })

  it("keeps the leaderboard reachable after a run and returns to the results", async () => {
    const root = await mount()
    const fire = await startRun(root)
    fire(1)

    await vi.waitFor(() => expect(overlay(root).textContent).toContain("Run over."))
    overlayButton(root, "Back to game")
    overlayButton(root, "Leaderboard")

    overlayButton(root, "Leaderboard").click()
    await vi.waitFor(() =>
      expect(overlay(root).textContent).toContain("LEADERBOARD · ALL TIME"),
    )
    expect(overlay(root).textContent).toContain("No ranked runs yet. Be the first.")
    overlayButton(root, "Results")
    overlayButton(root, "Back to game")
    overlayButton(root, "Play again")

    overlayButton(root, "Results").click()
    await vi.waitFor(() => expect(overlay(root).textContent).toContain("Run over."))

    overlayButton(root, "Back to game").click()
    expect(overlay(root).hidden).toBe(true)
    expect(gameAction(root, "Results")).toBeDefined()
    expect(gameAction(root, "Leaderboard").disabled).toBe(false)
  })

  it("opens the leaderboard from the final board after the results card is dismissed", async () => {
    const root = await mount()
    const fire = await startRun(root)
    fire(1)

    await vi.waitFor(() => expect(overlay(root).textContent).toContain("Run over."))
    overlayButton(root, "Back to game").click()
    expect(overlay(root).hidden).toBe(true)

    gameAction(root, "Leaderboard").click()
    await vi.waitFor(() =>
      expect(overlay(root).textContent).toContain("LEADERBOARD · ALL TIME"),
    )
    expect(overlayButton(root, "Results")).toBeDefined()

    overlayButton(root, "Back to game").click()
    expect(overlay(root).hidden).toBe(true)
  })

  it("pauses a live run for the leaderboard and resumes it", async () => {
    const root = await mount()
    await startRun(root)

    gameAction(root, "Leaderboard").click()
    await vi.waitFor(() =>
      expect(overlay(root).textContent).toContain("LEADERBOARD · ALL TIME"),
    )
    expect(overlay(root).textContent).not.toContain("Back to game")
    expect(pauseButton(root).textContent).toBe("Resume")

    overlayButton(root, "Resume").click()
    expect(overlay(root).hidden).toBe(true)
    expect(pauseButton(root).textContent).toBe("Pause")
  })

  it("uses leaderboard wording everywhere it can appear", async () => {
    const root = await mount()
    const fire = await startRun(root)
    fire(1)

    await vi.waitFor(() => expect(overlay(root).textContent).toContain("Run over."))
    const text = root.textContent ?? ""
    expect(text).toContain("Leaderboards")
    expect(text).toContain("Leaderboard")
    expect(text).not.toContain("View board")
    expect(text).not.toContain("Daily board")
    expect(text).not.toContain("Boards")
  })

  it("opens the all-time leaderboard hub from the top bar", async () => {
    const root = await mount()
    const topBar = [...root.querySelectorAll<HTMLButtonElement>(".arcade-top-meta button")]
    const hub = topBar.find((button) => button.textContent === "Leaderboards")
    expect(hub, "Leaderboards top-bar button").toBeDefined()

    hub!.click()
    await vi.waitFor(() =>
      expect(root.querySelector(".arcade-boards")?.textContent).toContain(
        "No ranked runs yet. Be the first.",
      ),
    )
    expect(root.querySelector(".arcade-boards")?.textContent).toContain("ALL TIME · TOP 50")

    const lobby = [...root.querySelectorAll<HTMLButtonElement>(".arcade-boards-head button")].find(
      (button) => button.textContent === "← Lobby",
    )
    expect(lobby, "Lobby button").toBeDefined()
    lobby!.click()
    expect(root.querySelector(".arcade-grid")).not.toBeNull()
  })
})

describe("same-seed challenge", () => {
  it("confirms before leaving an active run from the board overlay and ignores a stale ghost fetch", async () => {
    const store = new Map<string, unknown>()
    const calls = { start: [] as Array<Record<string, unknown>>, toasts: [] as string[] }
    let ghostResolve: ((value: unknown) => void) | undefined
    const rivalScore: Score = { value: 80, type: "higher", won: false, ranked: true }
    const boardEntry = {
      playerId: "rival",
      displayName: "Rival",
      ghostId: "aaaaaaaaaaaaaaaaaaaaaaaa",
      achievedAt: 1,
      score: rivalScore,
    }
    const host: GameHost = {
      name: "opencode",
      storage: {
        get: <T,>(key: string): T | undefined => store.get(key) as T | undefined,
        set: (key, value) => {
          store.set(key, value)
        },
        remove: (key) => {
          store.delete(key)
        },
      },
      audio: { play: () => undefined, muted: () => true, toggle: () => true },
      toast: (message) => {
        calls.toasts.push(message)
      },
      best: () => undefined,
      board: async () => [boardEntry],
      ghost: async (ghostId) => {
        if (ghostResolve) {
          const pending = new Promise((resolve) => {
            ghostResolve = resolve
          })
          await pending
        }
        return {
          ghostId,
          gameId: "test-game",
          modeId: "solo",
          seed: 1234,
          gameVersion: "1.0.0",
          displayName: "Rival",
          score: rivalScore,
          versionMatch: true,
        }
      },
      seedBoard: async (input) => ({
        gameId: input.gameId,
        modeId: input.modeId,
        gameVersion: "1.0.0",
        seed: input.seed,
        seedKey: `test-game:solo:1.0.0:seed:${input.seed}`,
        period: "seed",
        entries: [boardEntry],
      }),
      seedStatus: async (input) => ({
        gameId: input.gameId,
        modeId: input.modeId,
        gameVersion: "1.0.0",
        seed: input.seed,
        seedKey: `test-game:solo:1.0.0:seed:${input.seed}`,
        playerId: "player-1",
        attemptsUsed: 0,
        attemptsLeft: 1,
        nextRunRanked: true,
      }),
      authState: async () => ({ signedIn: true, playerId: "player-1", displayName: "Player" }),
      start: async (input) => {
        calls.start.push(input as unknown as Record<string, unknown>)
        const seed = input.seed ?? 7
        return {
          seed,
          runId: "run-seed-1",
          gameVersion: "1.0.0",
          seedKey: `test-game:solo:1.0.0:seed:${seed}`,
          ranked: true,
          attemptsUsed: 1,
          attemptsLeft: 0,
        }
      },
      submit: async (run) => ({ ok: true, score: run.score, rank: 1, xp: 10, ranked: true }),
    }

    document.body.innerHTML = '<div id="arcade"></div>'
    const root = document.querySelector<HTMLElement>("#arcade")!
    arcade = createArcade({ root, games: [entry], host })

    // Start a ranked seed run from the hub.
    const hub = [...root.querySelectorAll<HTMLButtonElement>(".arcade-top-meta button")].find(
      (button) => button.textContent === "Leaderboards",
    )!
    hub.click()
    await vi.waitFor(() =>
      expect(root.querySelector(".arcade-boards-list")?.textContent).toContain("Play seed"),
    )
    ;[...root.querySelectorAll<HTMLButtonElement>(".arcade-boards-list button")]
      .find((button) => button.textContent === "Play seed")!
      .click()
    await vi.waitFor(() =>
      expect(root.querySelector(".arcade-seed-pre-start")).not.toBeNull(),
    )
    ;[...root.querySelector<HTMLElement>(".arcade-seed-pre-start")!.querySelectorAll<HTMLButtonElement>("button")]
      .find((button) => button.textContent === "Start run")!
      .click()
    await vi.waitFor(() => expect(dispatch).toBeDefined())

    // Open the in-game board overlay while the run is active.
    gameAction(root, "Leaderboard").click()
    await vi.waitFor(() =>
      expect(overlay(root).textContent).toContain("LEADERBOARD · ALL TIME"),
    )
    const confirmMock = vi.fn(() => false)
    const previousConfirm = globalThis.confirm
    globalThis.confirm = confirmMock as unknown as typeof globalThis.confirm
    try {
      const overlayPlaySeed = [...overlay(root).querySelectorAll<HTMLButtonElement>("button")].find(
        (button) => button.textContent === "Play seed",
      )!
      overlayPlaySeed.click()
      await vi.waitFor(() => expect(confirmMock).toHaveBeenCalledTimes(1))
      expect(confirmMock).toHaveBeenCalledWith(
        "Leave this seed run? Your 1 ranked try is already used; the next run will be unranked.",
      )
      expect(root.querySelector(".arcade-game")).not.toBeNull()
      expect(root.querySelector(".arcade-seed-pre-start")).toBeNull()
    } finally {
      globalThis.confirm = previousConfirm
    }

    // Navigating away while host.ghost is in flight must not hijack the screen.
    const pendingGhost = new Promise<unknown>((resolve) => {
      ghostResolve = resolve
    })
    const previousGhost = host.ghost!
    host.ghost = async () => {
      await pendingGhost
      return {
        ghostId: "aaaaaaaaaaaaaaaaaaaaaaaa",
        gameId: "test-game",
        modeId: "solo",
        seed: 1234,
        gameVersion: "1.0.0",
        displayName: "Rival",
        score: rivalScore,
        versionMatch: true,
      }
    }
    ;[...overlay(root).querySelectorAll<HTMLButtonElement>("button")].find(
      (button) => button.textContent === "Play seed",
    )!.click()
    // Leave the board overlay / finish navigation by returning to the lobby.
    const home = [...root.querySelectorAll<HTMLButtonElement>(".arcade-top-meta button")].find(
      (button) => button.textContent === "Home",
    )!
    globalThis.confirm = (() => true) as unknown as typeof globalThis.confirm
    home.click()
    await vi.waitFor(() => expect(root.querySelector(".arcade-grid")).not.toBeNull())
    ghostResolve?.(undefined)
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(root.querySelector(".arcade-seed-pre-start")).toBeNull()
    expect(root.querySelector(".arcade-grid")).not.toBeNull()
    host.ghost = previousGhost
    globalThis.confirm = previousConfirm
  })

  it("does not show a confirm on Game Over Play again and handles seed leaderboard/status edge cases", async () => {
    const store = new Map<string, unknown>()
    const calls = { start: [] as Array<Record<string, unknown>>, toasts: [] as string[] }
    const rivalScore: Score = { value: 80, type: "higher", won: false, ranked: true }
    const rows = Array.from({ length: 5 }, (_, index) => ({
      playerId: `rival-${index}`,
      displayName: `Rival ${index}`,
      ghostId: `aaaaaaaaaaaaaaaaaaaaaaa${index}`,
      achievedAt: index,
      score: { ...rivalScore, value: 80 - index },
    }))
    let failStatus = true
    const host: GameHost = {
      name: "opencode",
      storage: {
        get: <T,>(key: string): T | undefined => store.get(key) as T | undefined,
        set: (key, value) => {
          store.set(key, value)
        },
        remove: (key) => {
          store.delete(key)
        },
      },
      audio: { play: () => undefined, muted: () => true, toggle: () => true },
      toast: (message) => {
        calls.toasts.push(message)
      },
      best: () => undefined,
      board: async () => rows,
      ghost: async (ghostId) => ({
        ghostId,
        gameId: "test-game",
        modeId: "solo",
        seed: 1234,
        gameVersion: "1.0.0",
        displayName: "Rival 0",
        score: rivalScore,
        versionMatch: true,
      }),
      seedBoard: async (input) => ({
        gameId: input.gameId,
        modeId: input.modeId,
        gameVersion: "1.0.0",
        seed: input.seed,
        seedKey: `test-game:solo:1.0.0:seed:${input.seed}`,
        period: "seed",
        entries: rows,
      }),
      seedStatus: async (input) => {
        if (failStatus) throw new Error("status offline")
        return {
          gameId: input.gameId,
          modeId: input.modeId,
          gameVersion: "1.0.0",
          seed: input.seed,
          seedKey: `test-game:solo:1.0.0:seed:${input.seed}`,
          playerId: "player-1",
          attemptsUsed: 0,
          attemptsLeft: 1,
          nextRunRanked: true,
        }
      },
      authState: async () => ({ signedIn: true, playerId: "player-1", displayName: "Player" }),
      start: async (input) => {
        calls.start.push(input as unknown as Record<string, unknown>)
        const seed = input.seed ?? 7
        return {
          seed,
          runId: "run-seed-2",
          gameVersion: "1.0.0",
          seedKey: `test-game:solo:1.0.0:seed:${seed}`,
          ranked: true,
          attemptsUsed: 1,
          attemptsLeft: 0,
        }
      },
      submit: async (run) => ({ ok: true, score: run.score, rank: 1, xp: 10, ranked: true }),
    }
    document.body.innerHTML = '<div id="arcade"></div>'
    const root = document.querySelector<HTMLElement>("#arcade")!
    arcade = createArcade({ root, games: [entry], host })

    ;[...root.querySelectorAll<HTMLButtonElement>(".arcade-top-meta button")]
      .find((button) => button.textContent === "Leaderboards")!
      .click()
    await vi.waitFor(() =>
      expect(root.querySelector(".arcade-boards-list")?.textContent).toContain("Play seed"),
    )
    const seedInput = root.querySelector<HTMLInputElement>(".arcade-seed-input")!
    seedInput.value = "42"
    root.querySelector<HTMLButtonElement>(".arcade-seed-entry button")!.click()
    await vi.waitFor(() =>
      expect(root.querySelector(".arcade-seed-pre-start")?.textContent).toContain("Seed #42"),
    )
    const card = root.querySelector<HTMLElement>(".arcade-seed-pre-start")!
    // Failed status fetch must not claim "1 ranked try".
    expect(card.querySelector(".arcade-seed-badge")?.textContent).not.toBe("1 ranked try")
    expect(card.textContent).toContain("Could not check your ranked try")
    expect(card.querySelector(".arcade-seed-warning")?.textContent).not.toBe(
      seedWarning(true),
    )
    // Seed leaderboard toggles cleanly between the top-3 preview and the full list.
    const boardButton = [...card.querySelectorAll<HTMLButtonElement>("button")].find(
      (button) => button.textContent === "Seed leaderboard",
    )!
    expect(boardButton.disabled).toBe(false)
    const preview = card.querySelector<HTMLElement>(".arcade-seed-preview")!
    const fullList = card.querySelector<HTMLElement>(".arcade-seed-full-list")!
    expect(preview.hidden).toBe(false)
    expect(fullList.hidden).toBe(true)
    expect(preview.querySelectorAll(".arcade-board-row")).toHaveLength(3)
    expect(fullList.querySelectorAll(".arcade-board-row")).toHaveLength(5)
    boardButton.click()
    expect(preview.hidden).toBe(true)
    expect(fullList.hidden).toBe(false)
    boardButton.click()
    expect(preview.hidden).toBe(false)
    expect(fullList.hidden).toBe(true)

    // Start and finish, then Play again must not call confirm().
    ;[...card.querySelectorAll<HTMLButtonElement>("button")]
      .find((button) => button.textContent === "Start run")!
      .click()
    await vi.waitFor(() => expect(dispatch).toBeDefined())
    const confirmMock = vi.fn(() => false)
    globalThis.confirm = confirmMock as unknown as typeof globalThis.confirm
    try {
      dispatch!(1)
      await vi.waitFor(() => expect(overlay(root).textContent).toContain("SAME SEED · RANKED"))
      ;[...overlay(root).querySelectorAll<HTMLButtonElement>("button")]
        .find((button) => button.textContent === "Play again")!
        .click()
      await vi.waitFor(() => expect(calls.start).toHaveLength(2))
      expect(confirmMock).not.toHaveBeenCalled()
    } finally {
      globalThis.confirm = undefined as unknown as typeof globalThis.confirm
    }
  })

  it("shows a notice and no target for a ghost with a different board layout", async () => {
    type AnchorState = TestState & { width: number; height: number }
    const anchorMeta: GameMeta = { ...meta, dailyAnchor: "centerReveal" }
    const anchorCore: GameCore<AnchorState, number> = {
      create: () => ({ phase: "playing", moves: 0, width: 9, height: 9 }),
      step: (state) => ({ ...state, phase: "lost", moves: state.moves + 1 }),
      phase: (state) => state.phase,
      score,
      serialize: (state) => state,
    }
    const anchorEntry: GameEntry = {
      meta: anchorMeta,
      core: anchorCore,
      view: (context) => {
        dispatch = context.dispatch
        return { render: () => undefined, destroy: () => undefined }
      },
    }
    const store = new Map<string, unknown>()
    const calls = { start: [] as Array<Record<string, unknown>> }
    const rivalScore: Score = { value: 80, type: "higher", won: false, ranked: true }
    const boardEntry = {
      playerId: "rival",
      displayName: "Rival",
      ghostId: "aaaaaaaaaaaaaaaaaaaaaaaa",
      achievedAt: 1,
      score: rivalScore,
    }
    const host: GameHost = {
      name: "opencode",
      storage: {
        get: <T,>(key: string): T | undefined => store.get(key) as T | undefined,
        set: (key, value) => {
          store.set(key, value)
        },
        remove: (key) => {
          store.delete(key)
        },
      },
      audio: { play: () => undefined, muted: () => true, toggle: () => true },
      toast: () => undefined,
      best: () => undefined,
      board: async () => [boardEntry],
      ghost: async (ghostId) => ({
        ghostId,
        gameId: "test-game",
        modeId: "solo",
        seed: 1234,
        gameVersion: "1.0.0",
        displayName: "Rival",
        score: rivalScore,
        versionMatch: true,
        // No anchor: a different layout from the auto-anchored Mineflag board.
      }),
      seedBoard: async (input) => ({
        gameId: input.gameId,
        modeId: input.modeId,
        gameVersion: "1.0.0",
        seed: input.seed,
        seedKey: `test-game:solo:1.0.0:seed:${input.seed}`,
        period: "seed",
        entries: [boardEntry],
      }),
      seedStatus: async (input) => ({
        gameId: input.gameId,
        modeId: input.modeId,
        gameVersion: "1.0.0",
        seed: input.seed,
        seedKey: `test-game:solo:1.0.0:seed:${input.seed}`,
        playerId: "player-1",
        attemptsUsed: 0,
        attemptsLeft: 1,
        nextRunRanked: true,
      }),
      authState: async () => ({ signedIn: true, playerId: "player-1", displayName: "Player" }),
      start: async (input) => {
        calls.start.push(input as unknown as Record<string, unknown>)
        return {
          seed: input.seed ?? 7,
          runId: "run-layout",
          gameVersion: "1.0.0",
          seedKey: `test-game:solo:1.0.0:seed:${input.seed ?? 7}`,
          ranked: true,
          attemptsUsed: 1,
          attemptsLeft: 0,
          anchor: { type: "reveal", x: 4, y: 4 },
        }
      },
      submit: async (run) => ({ ok: true, score: run.score, rank: 1, ranked: true }),
    }
    document.body.innerHTML = '<div id="arcade"></div>'
    const root = document.querySelector<HTMLElement>("#arcade")!
    arcade = createArcade({ root, games: [anchorEntry], host })
    ;[...root.querySelectorAll<HTMLButtonElement>(".arcade-top-meta button")]
      .find((button) => button.textContent === "Leaderboards")!
      .click()
    await vi.waitFor(() =>
      expect(root.querySelector(".arcade-boards-list")?.textContent).toContain("Play seed"),
    )
    ;[...root.querySelectorAll<HTMLButtonElement>(".arcade-boards-list button")]
      .find((button) => button.textContent === "Play seed")!
      .click()
    await vi.waitFor(() =>
      expect(root.querySelector(".arcade-seed-pre-start")?.textContent).toContain(
        "different board layout",
      ),
    )
    const card = root.querySelector<HTMLElement>(".arcade-seed-pre-start")!
    expect(card.querySelector(".arcade-seed-target")).toBeNull()
    ;[...card.querySelectorAll<HTMLButtonElement>("button")]
      .find((button) => button.textContent === "Start run")!
      .click()
    await vi.waitFor(() => expect(calls.start).toHaveLength(1))
    expect(calls.start[0]).toEqual({ gameId: "test-game", modeId: "solo", seed: 1234 })
  })

  it("renders Play seed, visible legend in hub and overlay, badges, pre-start warning, copy seed, no randomSeed fallback on error, and hides on LocalHost", async () => {
    const store = new Map<string, unknown>()
    const calls = {
      start: [] as Array<Record<string, unknown>>,
      seedBoard: [] as unknown[],
      seedStatus: [] as unknown[],
      toasts: [] as string[],
    }
    let failStart: string | undefined
    const statusForSeed = new Map<number, { attemptsUsed: number; attemptsLeft: number; nextRunRanked: boolean }>()
    const rivalScore: Score = { value: 80, type: "higher", won: false, ranked: true }
    const boardEntry = {
      playerId: "rival",
      displayName: "Rival",
      ghostId: "aaaaaaaaaaaaaaaaaaaaaaaa",
      achievedAt: 1,
      xpLevel: 2,
      xpRank: 3,
      score: rivalScore,
    }

    const host: GameHost = {
      name: "opencode",
      storage: {
        get: <T,>(key: string): T | undefined => store.get(key) as T | undefined,
        set: (key, value) => {
          store.set(key, value)
        },
        remove: (key) => {
          store.delete(key)
        },
      },
      audio: { play: () => undefined, muted: () => true, toggle: () => true },
      toast: (message) => {
        calls.toasts.push(message)
      },
      best: () => undefined,
      board: async () => [boardEntry],
      ghost: async (ghostId) => ({
        ghostId,
        gameId: "test-game",
        modeId: "solo",
        seed: 1234,
        gameVersion: "1.0.0",
        displayName: "Rival",
        score: rivalScore,
        versionMatch: true,
      }),
      seedBoard: async (input) => {
        calls.seedBoard.push(input)
        return {
          gameId: input.gameId,
          modeId: input.modeId,
          gameVersion: "1.0.0",
          seed: input.seed,
          seedKey: `test-game:solo:1.0.0:seed:${input.seed}`,
          period: "seed",
          entries: input.seed === 99 ? [] : [boardEntry],
        }
      },
      seedStatus: async (input) => {
        calls.seedStatus.push(input)
        const state = statusForSeed.get(input.seed) ?? {
          attemptsUsed: 0,
          attemptsLeft: 1,
          nextRunRanked: true,
        }
        return {
          gameId: input.gameId,
          modeId: input.modeId,
          gameVersion: "1.0.0",
          seed: input.seed,
          seedKey: `test-game:solo:1.0.0:seed:${input.seed}`,
          playerId: "player-1",
          ...state,
        }
      },
      authState: async () => ({ signedIn: true, playerId: "player-1", displayName: "Player" }),
      start: async (input) => {
        calls.start.push(input as unknown as Record<string, unknown>)
        if (failStart) throw new Error(failStart)
        const seed = input.seed ?? 7
        return {
          seed,
          runId: "run-seed-1",
          gameVersion: "1.0.0",
          seedKey: `test-game:solo:1.0.0:seed:${seed}`,
          ranked: true,
          attemptsUsed: 1,
          attemptsLeft: 0,
        }
      },
      submit: async (run) => ({
        ok: true,
        score: run.score,
        rank: 1,
        xp: 30,
        ranked: true,
        seedKey: "test-game:solo:1.0.0:seed:1234",
        targetComparison: { outcome: "beat", delta: 1, decidedByTiebreak: false },
      }),
    }

    document.body.innerHTML = '<div id="arcade"></div>'
    const root = document.querySelector<HTMLElement>("#arcade")!
    arcade = createArcade({ root, games: [entry], host })

    const topBar = [...root.querySelectorAll<HTMLButtonElement>(".arcade-top-meta button")]
    const hub = topBar.find((button) => button.textContent === "Leaderboards")!
    hub.click()
    await vi.waitFor(() =>
      expect(root.querySelector(".arcade-boards-list")?.textContent).toContain("Play seed"),
    )
    const boards = root.querySelector<HTMLElement>(".arcade-boards")!
    expect(boards.querySelector(".arcade-seed-legend")?.textContent).toBe(SEED_LEGEND)
    expect(boards.textContent).toContain("1 ranked try")
    expect(boards.textContent?.toLowerCase()).not.toContain("ghost")
    expect(boards.textContent?.toLowerCase()).not.toContain("replay")
    const rowPlay = [...boards.querySelectorAll<HTMLButtonElement>(".arcade-boards-list button")].find(
      (button) => button.textContent === "Play seed",
    )
    expect(rowPlay, "board row Play seed button").toBeDefined()

    const seedInput = boards.querySelector<HTMLInputElement>(".arcade-seed-input")!
    const seedEntryButton = boards.querySelector<HTMLButtonElement>(".arcade-seed-entry button")!
    seedInput.value = "abc"
    seedEntryButton.click()
    await vi.waitFor(() =>
      expect(calls.toasts).toContain("Enter a seed between 0 and 4294967295."),
    )
    expect(calls.start).toHaveLength(0)
    expect(root.querySelector(".arcade-seed-pre-start")).toBeNull()

    statusForSeed.set(99, { attemptsUsed: 1, attemptsLeft: 0, nextRunRanked: false })
    seedInput.value = "#99"
    seedEntryButton.click()
    await vi.waitFor(() =>
      expect(root.querySelector(".arcade-seed-pre-start")?.textContent).toContain("Seed #99"),
    )
    const unrankedCard = root.querySelector<HTMLElement>(".arcade-seed-pre-start")!
    expect(unrankedCard.querySelector(".arcade-seed-badge")?.textContent).toBe("Unranked")
    expect(unrankedCard.querySelector(".arcade-seed-warning")?.textContent).toBe(
      seedWarning(false),
    )
    expect(calls.start).toHaveLength(0)

    const cancel = [...unrankedCard.querySelectorAll<HTMLButtonElement>("button")].find(
      (button) => button.textContent === "Cancel",
    )!
    cancel.click()
    await vi.waitFor(() => expect(root.querySelector(".arcade-boards")).not.toBeNull())
    await vi.waitFor(() =>
      expect(root.querySelector(".arcade-boards-list")?.textContent).toContain("Play seed"),
    )

    const rowButton = [...root.querySelectorAll<HTMLButtonElement>(".arcade-boards-list button")].find(
      (button) => button.textContent === "Play seed",
    )!
    rowButton.click()
    await vi.waitFor(() =>
      expect(root.querySelector(".arcade-seed-pre-start")?.textContent).toContain(
        "Target: Rival's run",
      ),
    )
    const card = root.querySelector<HTMLElement>(".arcade-seed-pre-start")!
    expect(card.textContent).toContain("Seed #1234")
    expect(card.querySelector(".arcade-seed-badge")?.textContent).toBe("1 ranked try")
    expect(card.querySelector(".arcade-seed-warning")?.textContent).toBe(seedWarning(true))
    expect(card.textContent).toContain("Rival")
    expect(card.textContent?.toLowerCase()).not.toContain("ghost")
    expect(card.textContent?.toLowerCase()).not.toContain("replay")
    expect(calls.start).toHaveLength(0)

    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    })
    const copyButton = [...card.querySelectorAll<HTMLButtonElement>("button")].find(
      (button) => button.textContent === "Copy seed",
    )!
    copyButton.click()
    await vi.waitFor(() => expect(writeText).toHaveBeenCalledWith("1234"))
    await vi.waitFor(() => expect(calls.toasts).toContain("Seed copied"))

    const seedBoardButton = [...card.querySelectorAll<HTMLButtonElement>("button")].find(
      (button) => button.textContent === "Seed leaderboard",
    )!
    expect(seedBoardButton.disabled).toBe(true)
    seedBoardButton.click()

    const startButton = [...card.querySelectorAll<HTMLButtonElement>("button")].find(
      (button) => button.textContent === "Start run",
    )!
    dispatch = undefined
    startButton.click()
    await vi.waitFor(() => expect(dispatch).toBeDefined())
    expect(calls.start).toHaveLength(1)
    expect(calls.start[0]).toEqual({
      gameId: "test-game",
      modeId: "solo",
      seed: 1234,
      ghostId: "aaaaaaaaaaaaaaaaaaaaaaaa",
    })
    const cartridge = root.querySelector<HTMLElement>(".arcade-cartridge-marquee")!
    expect(cartridge.textContent).toContain("1 RANKED TRY")
    expect(cartridge.textContent).toContain("Same seed · #1234")

    dispatch!(1)
    await vi.waitFor(() => expect(overlay(root).textContent).toContain("SAME SEED · RANKED"))
    const gameOverText = overlay(root).textContent ?? ""
    expect(gameOverText).toContain("Beat Rival's run")
    expect(gameOverText).toContain("Seed rank #1")
    expect(gameOverText).toContain("+30 XP")
    expect(gameOverText.toLowerCase()).not.toContain("ghost")
    expect(gameOverText.toLowerCase()).not.toContain("replay")
    const gameOverButtons = [...overlay(root).querySelectorAll<HTMLButtonElement>("button")].map(
      (button) => button.textContent,
    )
    expect(gameOverButtons).toEqual(
      expect.arrayContaining(["Play again", "Copy seed", "Seed leaderboard"]),
    )

    const openSeedBoard = [...overlay(root).querySelectorAll<HTMLButtonElement>("button")].find(
      (button) => button.textContent === "Seed leaderboard",
    )!
    openSeedBoard.click()
    await vi.waitFor(() => expect(overlay(root).textContent).toContain("SEED LEADERBOARD"))
    const seedOverlay = overlay(root)
    expect(seedOverlay.querySelector(".arcade-seed-legend")?.textContent).toBe(SEED_LEGEND)
    expect(seedOverlay.textContent).toContain("Play seed")

    const resultsButton = [...seedOverlay.querySelectorAll<HTMLButtonElement>("button")].find(
      (button) => button.textContent === "Results",
    )
    expect(resultsButton, "Results button on seed leaderboard").toBeDefined()
    resultsButton!.click()
    await vi.waitFor(() => expect(overlay(root).textContent).toContain("SAME SEED · RANKED"))

    failStart = "sign-in expired; sign in again"
    dispatch = undefined
    const again = [...overlay(root).querySelectorAll<HTMLButtonElement>("button")].find(
      (button) => button.textContent === "Play again",
    )!
    again.click()
    await vi.waitFor(() => expect(calls.toasts).toContain("sign-in expired; sign in again"))
    await vi.waitFor(() => expect(root.querySelector(".arcade-grid")).not.toBeNull())
    expect(root.querySelector(".arcade-auth-backdrop")).not.toBeNull()
    expect(dispatch).toBeUndefined()
    expect(root.querySelector(".arcade-game")).toBeNull()
    expect(calls.start).toHaveLength(2)
    expect(calls.start[1]).toMatchObject({
      gameId: "test-game",
      modeId: "solo",
      seed: 1234,
      ghostId: "aaaaaaaaaaaaaaaaaaaaaaaa",
    })

    arcade?.destroy()
    arcade = undefined
    document.body.innerHTML = '<div id="arcade"></div>'
    const localRoot = document.querySelector<HTMLElement>("#arcade")!
    arcade = createArcade({ root: localRoot, games: [entry], host: new LocalHost({ prefix: "local-seed-test" }) })
    const localHub = [...localRoot.querySelectorAll<HTMLButtonElement>(".arcade-top-meta button")].find(
      (button) => button.textContent === "Leaderboards",
    )!
    localHub.click()
    await vi.waitFor(() => expect(localRoot.querySelector(".arcade-boards")).not.toBeNull())
    await vi.waitFor(() =>
      expect(localRoot.querySelector(".arcade-boards")?.textContent).toContain(
        "No local score yet",
      ),
    )
    const localBoards = localRoot.querySelector<HTMLElement>(".arcade-boards")!
    expect(localBoards.querySelector(".arcade-seed-legend")).toBeNull()
    expect(localBoards.querySelector(".arcade-seed-input")).toBeNull()
    expect(localBoards.textContent).not.toContain("Play seed")
  })
})
