import type {
  AgentAttentionEvent,
  AgentAttentionReason,
  AuthState,
  BoardEntry,
  DailyChallenge,
  GameEntry,
  GameHost,
  GameMeta,
  GhostRun,
  Mode,
  RunAnchor,
  RunResult,
  Score,
  SubmitResult,
} from "@await-arcade/contract"
import { createRunner, el, ensureStyle, type GameRunner } from "@await-arcade/framework"
import { createSelect } from "./select"
import { openAuthModal } from "./auth-modal"
import { type BoardsState, renderBoardsView } from "./boards-view"
import {
  formatBoardScore,
  formatDailyScore,
  formatDuration,
  formatScore,
  isBetter,
  scoreLabel,
} from "./format"
import { LocalHost } from "./host"
import { hasTurnClock, rankingHint, ranksByMoves, showsClock, showsServerTime } from "./ranking"
import { styles } from "./styles"
import { ARCADE_VERSION } from "./version"
import {
  autoPauseLabel,
  countdownLabel,
  errorMessage,
  ghostLayoutMatches,
  hudCell,
  modeGroups,
  modeInGroup,
  nextTheme,
  pauseOverlayCopy,
  randomSeed,
  renderBoardRow,
  renderSeedLegend,
  seedWarning,
  targetComparisonLabel,
  themeLabel,
  type ThemeMode,
} from "./ui"

const NORMAL_LEAVE_MESSAGE = "Leave this run? Your score will not be submitted."
const SEED_LEAVE_MESSAGE =
  "Leave this seed run? Your 1 ranked try is already used; the next run will be unranked."
const SEED_RESTART_MESSAGE =
  "Restart this seed run? Your 1 ranked try is already used; the next run will be unranked."

export interface ArcadeOptions {
  readonly root: HTMLElement
  readonly games: readonly GameEntry[]
  readonly host?: GameHost
  readonly title?: string
  /** Set false when the host injects the styles itself (e.g. OpenCode's Style). */
  readonly injectStyles?: boolean
  /** Show "Download replay" on Game Over (enabled in standalone browser mode). */
  readonly downloadReplay?: boolean
}

export interface Arcade {
  destroy(): void
  showLauncher(): void
}

interface ActiveGame {
  runner: GameRunner<any, any>
  cleanup: () => void
}

interface SeedStartOptions {
  readonly seed: number
  readonly ghostId?: string
  readonly targetName?: string
}

interface SeedPreStartOptions {
  readonly entry: GameEntry
  readonly modeId: string
  readonly seed: number
  readonly ghostId?: string
  readonly ghost?: GhostRun
  readonly notice?: string
}

export function createArcade(options: ArcadeOptions): Arcade {
  if (options.injectStyles !== false) ensureStyle("arcade-shell-styles", styles)

  const root = options.root
  const title = options.title ?? "Await Arcade"
  const allowReplayDownload = options.downloadReplay === true
  const games = [...options.games]

  if (games.length === 0) throw new Error("Await Arcade: at least one game is required")

  const ids = new Set<string>()
  for (const entry of games) {
    if (ids.has(entry.meta.id)) throw new Error(`Await Arcade: duplicate game id "${entry.meta.id}"`)
    ids.add(entry.meta.id)
    if (entry.meta.modes.length === 0) throw new Error(`Await Arcade: ${entry.meta.id} has no modes`)
  }

  const host: GameHost =
    options.host ??
    new LocalHost({ prefix: "await-arcade", toastRoot: root })

  const modeFor = (entry: GameEntry): Mode => {
    const stored = host.storage.get<string>(`mode.${entry.meta.id}`)
    return entry.meta.modes.find((mode) => mode.id === stored) ?? entry.meta.modes[0]!
  }
  const rememberMode = (entry: GameEntry, modeId: string): void => {
    host.storage.set(`mode.${entry.meta.id}`, modeId)
  }

  if ("setToastRoot" in host && typeof (host as { setToastRoot?: unknown }).setToastRoot === "function") {
    ;(host as { setToastRoot(node: HTMLElement): void }).setToastRoot(root)
  }

  // A game version bump can change the scoring unit, so drop cached personal
  // bests for that game. Mineflag's first run under version keys also drops
  // its old millisecond bests from the time-scored rules.
  for (const entry of games) {
    const key = `game.version.${entry.meta.id}`
    const known = host.storage.get<string>(key)
    if (known === undefined) {
      host.storage.set(key, entry.meta.version)
      if (entry.meta.id === "mineflag") {
        for (const mode of entry.meta.modes) {
          host.storage.remove(`best.${entry.meta.id}.${mode.id}`)
        }
      }
    } else if (known !== entry.meta.version) {
      for (const mode of entry.meta.modes) {
        host.storage.remove(`best.${entry.meta.id}.${mode.id}`)
      }
      host.storage.set(key, entry.meta.version)
    }
  }

  const themeKey = "ui.theme"
  const storedTheme = host.storage.get<string>(themeKey)
  let themeMode: ThemeMode = storedTheme === "light" || storedTheme === "dark" ? storedTheme : "auto"
  const applyTheme = (mode: ThemeMode): void => {
    themeMode = mode
    root.dataset.theme = mode
    host.storage.set(themeKey, mode)
  }
  applyTheme(themeMode)

  root.classList.add("arcade")
  root.replaceChildren()

  const top = el("header", "arcade-top")
  const brand = el("div", "arcade-brand")
  brand.append(
    el("span", "arcade-brand-mark", "AA"),
    el("span", "arcade-brand-text", title),
  )

  const topMeta = el("div", "arcade-top-meta")

  const homeButton = el("button", "arcade-btn arcade-btn-ghost", "Home")
  homeButton.type = "button"
  homeButton.hidden = true
  homeButton.title = "Back to the lobby"
  const activeLeaveMessage = (): string =>
    activeRunDaily
      ? "Leave the daily? This consumes the attempt."
      : activeSeedRun
        ? SEED_LEAVE_MESSAGE
        : NORMAL_LEAVE_MESSAGE

  homeButton.addEventListener("click", () => {
    if (
      runInProgress &&
      typeof globalThis.confirm === "function" &&
      !globalThis.confirm(activeLeaveMessage())
    ) {
      return
    }
    showLauncher()
  })

  const authButton = el("button", "arcade-btn arcade-btn-ghost", "Sign in")
  authButton.type = "button"
  authButton.hidden = host.authState === undefined
  authButton.title = "Sign in with GitHub"
  authButton.addEventListener("click", () => openAuth())

  const theme = el("button", "arcade-btn arcade-btn-ghost", themeLabel(themeMode))
  theme.type = "button"
  theme.title = "Theme: auto, light, or dark"
  theme.addEventListener("click", () => {
    const next = nextTheme(themeMode)
    applyTheme(next)
    theme.textContent = themeLabel(next)
  })

  const sound = el("button", "arcade-btn arcade-btn-ghost", host.audio.muted() ? "Muted" : "Sound")
  sound.type = "button"
  sound.addEventListener("click", () => {
    const muted = host.audio.toggle()
    sound.textContent = muted ? "Muted" : "Sound"
  })

  const autoPauseKey = "ui.autoPauseOnReply"
  const supportsAutoPause = host.onAgentAttention !== undefined
  let autoPauseEnabled = supportsAutoPause && host.storage.get<boolean>(autoPauseKey) !== false
  const autoPauseButton = el("button", "arcade-btn arcade-btn-ghost", autoPauseLabel(autoPauseEnabled))
  autoPauseButton.type = "button"
  autoPauseButton.hidden = !supportsAutoPause
  const syncAutoPauseButton = (): void => {
    autoPauseButton.textContent = autoPauseLabel(autoPauseEnabled)
    autoPauseButton.setAttribute("aria-pressed", String(autoPauseEnabled))
    autoPauseButton.title = autoPauseEnabled
      ? "Auto-pause when the agent replies or needs input (click to disable)"
      : "Auto-pause when the agent replies or needs input is disabled (click to enable)"
  }
  syncAutoPauseButton()
  autoPauseButton.addEventListener("click", () => {
    autoPauseEnabled = !autoPauseEnabled
    host.storage.set(autoPauseKey, autoPauseEnabled)
    syncAutoPauseButton()
  })

  const boardsButton = el("button", "arcade-btn arcade-btn-ghost", "Leaderboards")
  boardsButton.type = "button"
  boardsButton.hidden = host.board === undefined
  boardsButton.title = "All-time leaderboards"
  boardsButton.addEventListener("click", () => {
    if (
      runInProgress &&
      typeof globalThis.confirm === "function" &&
      !globalThis.confirm(activeLeaveMessage())
    ) {
      return
    }
    void showBoards()
  })

  topMeta.append(homeButton, authButton, boardsButton, autoPauseButton, theme, sound)
  top.append(brand, topMeta)

  const main = el("main", "arcade-main")
  const localOnly = host.name === "local"
  const online = host.board !== undefined && !localOnly
  const canPlaySeed = Boolean(host.start && host.seedBoard && host.name !== "local")
  const hostLabel =
    host.name === "local"
      ? "Local"
      : host.name === "opencode"
        ? "OpenCode"
        : host.name === "antigravity"
          ? "Antigravity"
          : host.name
  const foot = el("footer", "arcade-foot")
  foot.append(
    el("span", "", `Await Arcade v${ARCADE_VERSION} · ${online ? "online leaderboards" : "local scores"}`),
    el("span", "arcade-foot-host", `Host: ${hostLabel}`),
    el("span", "", "Replay-verified runs"),
  )

  root.append(top, main, foot)

  let authState: AuthState | undefined
  let closeAuth: (() => void) | undefined

  const applyAuth = (state: AuthState): void => {
    authState = state
    authButton.hidden = false
    authButton.textContent = state.signedIn
      ? (state.displayName ?? `@${state.githubLogin ?? "player"}`)
      : "Sign in"
    authButton.title = state.signedIn
      ? `Signed in as ${state.displayName ?? state.githubLogin ?? "player"}`
      : "Sign in with GitHub"
    if (main.querySelector(".arcade-boards")) {
      void showBoards(boardsState.gameId, boardsState.modeId, boardsState.daily)
    } else if (main.querySelector(".arcade-daily")) {
      dailyRefresh?.()
    }
  }

  const openAuth = (): void => {
    const close = openAuthModal({
      root,
      host,
      games,
      getAuthState: () => authState,
      applyAuth,
      onClosed: () => {
        closeAuth = undefined
      },
    })
    if (close) closeAuth = close
  }

  if (host.authState) {
    void host
      .authState()
      .then(applyAuth)
      .catch(() => undefined)
  }


  let active: ActiveGame | undefined
  let playGeneration = 0
  let runInProgress = false
  let activeRunDaily = false
  let activeSeedRun: { readonly seed: number; readonly ranked: boolean } | undefined
  let onAttentionPause: ((event: AgentAttentionEvent) => void) | undefined

  const unsubscribeAttention = host.onAgentAttention?.((event) => {
    if (autoPauseEnabled) onAttentionPause?.(event)
  })

  const destroyActive = (): void => {
    runInProgress = false
    activeRunDaily = false
    activeSeedRun = undefined
    onAttentionPause = undefined
    if (!active) return
    active.cleanup()
    active.runner.stop()
    active = undefined
  }

  let dailyTimer: ReturnType<typeof setInterval> | undefined
  let dailyRefresh: (() => void) | undefined
  let lastDailyRefreshDate: string | undefined

  const clearDailyUi = (): void => {
    if (dailyTimer) clearInterval(dailyTimer)
    dailyTimer = undefined
    dailyRefresh = undefined
  }

  const dailyCard = (challenge: DailyChallenge): HTMLElement => {
    const entry = games.find((candidate) => candidate.meta.id === challenge.gameId)
    const mode = entry?.meta.modes.find((candidate) => candidate.id === challenge.modeId)
    if (!entry || !mode) {
      return el("div", "arcade-empty", "Today's featured cartridge is not installed.")
    }

    const section = el("section", "arcade-daily")
    section.style.setProperty("--game-accent-dark", entry.meta.theme?.accent ?? "#22d3ee")
    section.style.setProperty("--game-accent-2-dark", entry.meta.theme?.accent2 ?? "#f472b6")
    section.dataset.mode = entry.meta.theme?.mode ?? "neon"

    const body = el("div", "arcade-daily-body")
    body.append(
      el("div", "arcade-kicker", `DAILY CHALLENGE · ${challenge.date}`),
      el("h2", "arcade-daily-title", entry.meta.title),
      el(
        "p",
        "arcade-daily-sub",
        `${mode.title} · one fixed seed for everyone · best of three`,
      ),
    )
    const hint = rankingHint(entry.meta, true)
    if (hint) body.append(el("div", "arcade-mode-hint", hint))

    const remaining = Math.max(0, challenge.attemptsLeft)
    const meta = el("div", "arcade-daily-meta")
    const attempts = el("div", "arcade-daily-attempts")
    attempts.append(el("span", "arcade-daily-label", "Attempts"))
    for (let index = 0; index < 3; index += 1) {
      attempts.append(
        el(
          "span",
          `arcade-daily-pip${index < challenge.attemptsUsed ? " arcade-daily-pip-used" : ""}`,
        ),
      )
    }
    attempts.append(el("span", "arcade-daily-count", `${remaining} left`))

    const serverOffset = (challenge.serverNow ?? Date.now()) - Date.now()
    const remainingMs = (): number => challenge.endsAt - (Date.now() + serverOffset)
    const resetValue = el(
      "span",
      "arcade-daily-reset-value",
      countdownLabel(remainingMs()),
    )
    const reset = el("div", "arcade-daily-reset")
    reset.append(el("span", "arcade-daily-label", "Resets in"), resetValue)
    meta.append(attempts, reset)
    body.append(meta)

    const actions = el("div", "arcade-daily-actions")
    const signedOut = authState !== undefined && !authState.signedIn
    const play = el(
      "button",
      "arcade-btn arcade-btn-primary",
      signedOut ? "Sign in to play" : remaining > 0 ? "Play daily" : "No attempts left",
    )
    play.type = "button"
    if (signedOut) {
      play.addEventListener("click", openAuth)
    } else {
      play.disabled = remaining <= 0
      play.addEventListener("click", () => {
        void playGame(entry, mode.id, challenge)
      })
    }

    const board = el("button", "arcade-btn", "Daily leaderboard")
    board.type = "button"
    board.addEventListener("click", () => {
      void showBoards(entry.meta.id, mode.id, challenge)
    })
    actions.append(play, board)

    section.append(body, actions)

    if (dailyTimer) clearInterval(dailyTimer)
    dailyTimer = setInterval(() => {
      const remaining = remainingMs()
      resetValue.textContent = countdownLabel(remaining)
      if (remaining <= 0 && lastDailyRefreshDate !== challenge.date) {
        lastDailyRefreshDate = challenge.date
        if (dailyTimer) clearInterval(dailyTimer)
        dailyTimer = undefined
        dailyRefresh?.()
      }
    }, 1000)

    return section
  }

  const loadDaily = async (slot: HTMLElement, generation: number): Promise<void> => {
    const fetchDaily = host.daily?.bind(host)
    if (!fetchDaily) return

    try {
      const challenge = await fetchDaily()
      if (generation !== playGeneration || !slot.isConnected) return
      const draw = (): void => {
        slot.replaceChildren(dailyCard(challenge))
      }
      dailyRefresh = () => {
        void loadDaily(slot, playGeneration)
      }
      draw()
    } catch (error) {
      if (generation !== playGeneration || !slot.isConnected) return
      if (dailyTimer) clearInterval(dailyTimer)
      dailyTimer = undefined
      const empty = el("div", "arcade-empty", `Daily challenge unavailable. ${errorMessage(error)}`)
      const retry = el("button", "arcade-btn", "Retry")
      retry.type = "button"
      retry.addEventListener("click", () => {
        void loadDaily(slot, playGeneration)
      })
      empty.append(retry)
      slot.replaceChildren(empty)
    }
  }

  const showLauncher = (): void => {
    playGeneration += 1
    const generation = playGeneration
    homeButton.hidden = true
    clearDailyUi()
    destroyActive()
    main.replaceChildren()

    const launcher = el("section", "arcade-launcher")
    const hero = el("div", "arcade-hero")
    hero.append(
      el("div", "arcade-kicker", "INSERT COIN · FREE PLAY"),
      el("h1", "arcade-hero-title", "Await Arcade"),
      el("p", "arcade-hero-sub", online ? "A tiny arcade for the wait. Pick a game, chase a personal best, and climb the shared board." : "A tiny arcade for the wait. Pick a game and chase a personal best."),
    )
    launcher.append(hero)

    if (host.daily) {
      const slot = el("div", "arcade-daily-slot")
      slot.append(el("div", "arcade-empty", "Loading the daily challenge…"))
      launcher.append(slot)
      void loadDaily(slot, generation)
    }

    const grid = el("div", "arcade-grid")

    for (const entry of games) {
      const defaultMode = modeFor(entry)
      if (!defaultMode) continue

      const best = host.best(entry.meta.id, defaultMode.id)
      const card = el("article", "arcade-card")
      card.tabIndex = 0
      card.setAttribute("role", "button")
      card.setAttribute("aria-label", `Play ${entry.meta.title}`)
      card.style.setProperty("--game-accent-dark", entry.meta.theme?.accent ?? "#22d3ee")
      card.style.setProperty("--game-accent-2-dark", entry.meta.theme?.accent2 ?? "#f472b6")
      card.dataset.mode = entry.meta.theme?.mode ?? "neon"

      const marquee = el("div", "arcade-card-marquee")
      const mark = el(
        "pre",
        `arcade-card-glyph${entry.meta.glyph ? " arcade-card-art" : ""}`,
        entry.meta.glyph ?? entry.meta.title.slice(0, 1).toUpperCase(),
      )
      mark.setAttribute("aria-hidden", "true")
      marquee.append(mark)

      const body = el("div", "arcade-card-body")
      const kicker = `${entry.meta.kind === "turn" ? "TURN-BASED" : "ACTION"}${entry.meta.status === "experimental" ? " · LABS" : ""}`
      body.append(el("div", "arcade-card-kicker", kicker))
      body.append(el("h2", "arcade-card-title", entry.meta.title))
      body.append(el("p", "arcade-card-desc", entry.meta.description))

      const metaRow = el("div", "arcade-card-meta")
      const modeCount = entry.meta.variants?.length
        ? `${new Set(entry.meta.modes.map((mode) => mode.group ?? mode.id)).size} difficulties`
        : `${entry.meta.modes.length} mode${entry.meta.modes.length === 1 ? "" : "s"}`
      metaRow.append(el("span", "arcade-chip", modeCount))
      metaRow.append(el("span", "arcade-chip arcade-chip-mode", defaultMode.title))
      const bestChip = el(
        "span",
        "arcade-chip",
        `${scoreLabel(entry.meta)}: ${best ? formatScore(best, entry.meta) : "—"}`,
      )
      metaRow.append(bestChip)
      body.append(metaRow)

      if (host.loadBest) {
        void host
          .loadBest(entry.meta.id, defaultMode.id)
          .then((remote) => {
            const local = host.best(entry.meta.id, defaultMode.id)
            const best = remote && (!local || isBetter(remote, local)) ? remote : local
            if (best && card.isConnected) {
              bestChip.textContent = `${scoreLabel(entry.meta)}: ${formatScore(best, entry.meta)}`
            }
          })
          .catch(() => {
            // Offline or signed out. The local chip stays.
          })
      }

      const actions = el("div", "arcade-card-actions")
      const play = el("button", "arcade-btn arcade-btn-primary", "Play")
      play.type = "button"
      play.addEventListener("click", (event) => {
        event.stopPropagation()
        playGame(entry, defaultMode.id)
      })
      actions.append(play)
      body.append(actions)

      card.append(marquee, body)
      card.addEventListener("click", (event) => {
        if (event.target instanceof HTMLElement && event.target.closest("button")) return
        playGame(entry, defaultMode.id)
      })
      card.addEventListener("keydown", (event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault()
          playGame(entry, defaultMode.id)
        }
      })

      grid.append(card)
    }

    launcher.append(grid)
    main.append(launcher)
  }

  const boardsState: BoardsState = {
    gameId: games[0]!.meta.id,
    modeId: games[0]!.meta.modes[0]!.id,
    epoch: 0,
  }

  const showBoards = (
    gameId?: string,
    modeId?: string,
    daily?: DailyChallenge,
  ): Promise<void> =>
    renderBoardsView({
      main,
      host,
      games,
      state: boardsState,
      gameId,
      modeId,
      daily,
      isActive: (epoch, section) => epoch === boardsState.epoch && section.parentNode === main,
      onPrepare: () => {
        homeButton.hidden = false
        playGeneration += 1
        clearDailyUi()
        destroyActive()
      },
      onShowLauncher: showLauncher,
      onRememberMode: rememberMode,
      onPlayGame: (entry, modeId, challenge) => {
        void playGame(entry, modeId, challenge)
      },
      onPlaySeed: (entry, modeId, seed) => {
        void openPreStart({ entry, modeId, seed })
      },
      onStartPractice: (entry, item) => {
        void startSeedFromRow(entry, item)
      },
      onOpenAuth: openAuth,
      onNavigate: (nextGameId, nextModeId, nextDaily) => {
        void showBoards(nextGameId, nextModeId, nextDaily)
      },
    })

  const copySeed = (seed: number): void => {
    const value = String(seed)
    const done = (): void => host.toast("Seed copied")
    const fail = (): void => host.toast("Could not copy seed")
    try {
      if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
        void navigator.clipboard.writeText(value).then(done, fail)
      } else {
        fail()
      }
    } catch {
      fail()
    }
  }

  const openPreStart = async (options: SeedPreStartOptions): Promise<void> => {
    const { entry, modeId, seed, ghostId, ghost, notice } = options
    if (!canPlaySeed || !host.seedBoard) return
    const generation = ++playGeneration
    homeButton.hidden = false
    clearDailyUi()
    destroyActive()
    main.replaceChildren()
    main.append(el("div", "arcade-empty", "Loading seed…"))

    const mode = entry.meta.modes.find((item) => item.id === modeId) ?? entry.meta.modes[0]
    if (!mode) return
    const returnToBoards = (): void => {
      if (host.board) void showBoards(entry.meta.id, mode.id)
      else showLauncher()
    }
    const query = { gameId: entry.meta.id, modeId: mode.id, seed }
    let seedBoard: Awaited<ReturnType<NonNullable<GameHost["seedBoard"]>>>
    let auth = authState
    let status: Awaited<ReturnType<NonNullable<GameHost["seedStatus"]>>> | undefined
    let statusFailed = false
    try {
      const [boardResult, authResult] = await Promise.all([
        host.seedBoard(query),
        host.authState
          ? host.authState().catch(() => authState)
          : Promise.resolve(authState),
      ])
      seedBoard = boardResult
      auth = authResult
      if (auth?.signedIn) {
        if (!host.seedStatus) {
          statusFailed = true
        } else {
          try {
            status = await host.seedStatus(query)
          } catch {
            statusFailed = true
          }
        }
      }
    } catch (error) {
      if (generation !== playGeneration) return
      host.toast(errorMessage(error))
      returnToBoards()
      return
    }
    if (generation !== playGeneration) return

    const signedOut = auth !== undefined && !auth.signedIn
    const ranked = !signedOut && !statusFailed && (status ? status.nextRunRanked !== false : true)
    const badgeText = signedOut
      ? "Sign in to play seed"
      : statusFailed
        ? "Status unknown"
        : ranked
          ? "1 ranked try"
          : "Unranked"
    const layoutCompatible = ghost
      ? ghostLayoutMatches(entry.meta, entry.core, mode, seed, ghost.anchor)
      : false
    const ghostCompatible = ghost?.versionMatch === true && layoutCompatible
    const section = el("section", "arcade-seed-pre-start")
    section.style.setProperty("--game-accent-dark", entry.meta.theme?.accent ?? "#22d3ee")
    section.style.setProperty("--game-accent-2-dark", entry.meta.theme?.accent2 ?? "#f472b6")
    section.dataset.mode = entry.meta.theme?.mode ?? "neon"
    const card = el("div", "arcade-seed-card")
    const heading = el("div", "arcade-seed-heading")
    heading.append(
      el("div", "arcade-kicker", "SAME SEED"),
      el("h2", "arcade-seed-title", `${entry.meta.title} · ${mode.title}`),
      el("div", "arcade-seed-number", `Seed #${seed}`),
    )
    card.append(heading, el("span", "arcade-seed-badge", badgeText))
    if (notice) card.append(el("div", "arcade-seed-notice", notice))
    if (ghost && ghostCompatible && ghost.score) {
      const targetName = ghost.displayName ?? "That player"
      card.append(
        el(
          "div",
          "arcade-seed-target",
          `Target: ${targetName}'s run — ${formatScore(ghost.score, entry.meta)}`,
        ),
      )
    }
    card.append(
      el(
        "div",
        "arcade-seed-warning",
        signedOut
          ? "Sign in to play seed runs and keep your 1 ranked try on this seed."
          : statusFailed
            ? "Could not check your ranked try on this seed. The server will confirm when you start."
            : seedWarning(ranked),
      ),
    )

    const seedActions = el("div", "arcade-seed-actions")
    const copy = el("button", "arcade-btn", "Copy seed")
    copy.type = "button"
    copy.addEventListener("click", () => copySeed(seed))
    seedActions.append(copy)

    const preview = el("div", "arcade-seed-preview arcade-board-list")
    const entries = seedBoard.entries
    if (entries.length === 0) {
      preview.append(el("div", "arcade-empty", "No ranked runs yet on this seed. Be the first."))
    } else {
      entries.slice(0, 3).forEach((item, index) => {
        preview.append(
          renderBoardRow(item, index, entry.meta, auth?.playerId, "", formatBoardScore),
        )
      })
    }
    const fullList = el("div", "arcade-seed-full-list arcade-board-list")
    fullList.hidden = true
    if (entries.length > 3) {
      entries.forEach((item, index) => {
        fullList.append(
          renderBoardRow(item, index, entry.meta, auth?.playerId, "", formatBoardScore),
        )
      })
    }
    const seedBoardButton = el("button", "arcade-btn", "Seed leaderboard")
    seedBoardButton.type = "button"
    seedBoardButton.disabled = entries.length <= 3
    seedBoardButton.addEventListener("click", () => {
      if (entries.length <= 3) return
      const showingFull = !fullList.hidden
      preview.hidden = !showingFull
      fullList.hidden = showingFull
    })
    seedActions.append(seedBoardButton)
    card.append(
      el("div", "arcade-overlay-kicker", "TOP PLAYS ON THIS SEED"),
      preview,
      fullList,
      seedActions,
    )

    const cardActions = el("div", "arcade-overlay-actions")
    if (signedOut) {
      const signIn = el("button", "arcade-btn arcade-btn-primary", "Sign in to play seed")
      signIn.type = "button"
      signIn.addEventListener("click", openAuth)
      cardActions.append(signIn)
    } else {
      const start = el("button", "arcade-btn arcade-btn-primary", "Start run")
      start.type = "button"
      start.addEventListener("click", () => {
        void playGame(entry, mode.id, undefined, {
          seed,
          ...(ghostId ? { ghostId } : {}),
          ...(ghostCompatible && ghost?.displayName ? { targetName: ghost.displayName } : {}),
        })
      })
      cardActions.append(start)
    }
    const cancel = el("button", "arcade-btn", "Cancel")
    cancel.type = "button"
    cancel.addEventListener("click", returnToBoards)
    cardActions.append(cancel)
    card.append(cardActions)
    section.append(card)
    main.replaceChildren(section)
  }

  const startSeedFromRow = async (entry: GameEntry, item: BoardEntry): Promise<void> => {
    if (!item.ghostId || !host.ghost || !canPlaySeed) return
    const generation = playGeneration
    if (
      runInProgress &&
      typeof globalThis.confirm === "function" &&
      !globalThis.confirm(activeLeaveMessage())
    ) {
      return
    }
    try {
      const ghost = await host.ghost(item.ghostId)
      if (generation !== playGeneration) return
      if (ghost.gameId !== entry.meta.id) {
        host.toast("That run belongs to another cartridge.")
        return
      }
      const mode =
        entry.meta.modes.find((candidate) => candidate.id === ghost.modeId) ??
        entry.meta.modes.find((candidate) => candidate.ranked !== false)
      if (!mode) return
      const layoutCompatible = ghostLayoutMatches(
        entry.meta,
        entry.core,
        mode,
        ghost.seed,
        ghost.anchor,
      )
      const versionCompatible = ghost.versionMatch === true
      const matches = versionCompatible && layoutCompatible
      const notice = !versionCompatible
        ? ghost.gameVersion
          ? `Played on v${ghost.gameVersion}. This run starts fresh on the current version.`
          : "Older run (version unknown). This run starts fresh on the current version."
        : !layoutCompatible
          ? "That run used a different board layout for this seed. Target comparison is unavailable."
          : undefined
      await openPreStart({
        entry,
        modeId: mode.id,
        seed: ghost.seed,
        ...(matches ? { ghostId: ghost.ghostId } : {}),
        ghost,
        ...(notice ? { notice } : {}),
      })
    } catch (error) {
      host.toast(errorMessage(error))
    }
  }

  const playGame = async (
    entry: GameEntry,
    modeId: string,
    daily?: DailyChallenge,
    seedStart?: SeedStartOptions,
  ): Promise<void> => {
    const generation = ++playGeneration
    homeButton.hidden = false
    clearDailyUi()
    destroyActive()
    main.replaceChildren()
    main.append(el("div", "arcade-empty", "Starting…"))

    const mode = entry.meta.modes.find((item) => item.id === modeId) ?? entry.meta.modes[0]
    if (!mode) return

    const isRankedMode = mode.ranked !== false
    const isSeedRequest = seedStart !== undefined
    let session: {
      seed: number
      runId?: string
      anchor?: RunAnchor
      challengeId?: string
      attempt?: number
      attemptsLeft?: number
      seedKey?: string
      ranked?: boolean
      ghostId?: string
      targetName?: string
      isSeedRun?: boolean
    }
    try {
      if (daily) {
        if (!host.startDaily) throw new Error("The daily challenge is not available.")
        const started = await host.startDaily(daily.challengeId)
        const anchor = started.anchor ?? daily.anchor
        session = {
          seed: started.seed,
          runId: started.runId,
          challengeId: started.challengeId,
          attempt: started.attempt,
          attemptsLeft: started.attemptsLeft,
          ...(anchor ? { anchor } : {}),
        }
      } else if (seedStart) {
        if (!host.start) throw new Error("Same-seed play is not available.")
        const started = await host.start({
          gameId: entry.meta.id,
          modeId: mode.id,
          seed: seedStart.seed,
          ...(seedStart.ghostId ? { ghostId: seedStart.ghostId } : {}),
        })
        const anchor = started.anchor
        session = {
          seed: started.seed,
          ...(started.runId !== undefined ? { runId: started.runId } : {}),
          ...(started.seedKey !== undefined ? { seedKey: started.seedKey } : {}),
          ranked: started.ranked ?? true,
          isSeedRun: true,
          ...(seedStart.ghostId ? { ghostId: seedStart.ghostId } : {}),
          ...(seedStart.targetName ? { targetName: seedStart.targetName } : {}),
          ...(anchor ? { anchor } : {}),
          ...(started.attemptsLeft !== undefined ? { attemptsLeft: started.attemptsLeft } : {}),
        }
      } else if (!isRankedMode) {
        session = { seed: randomSeed() }
      } else {
        session = host.start
          ? await host.start({ gameId: entry.meta.id, modeId: mode.id })
          : { seed: randomSeed() }
      }
    } catch (error) {
      if (generation !== playGeneration) return
      if (daily || isSeedRequest) {
        const message = errorMessage(error)
        host.toast(message)
        if (/sign[- ]?in/i.test(message) && host.authState) openAuth()
        showLauncher()
        return
      }
      host.toast(
        authState && !authState.signedIn
          ? "Playing locally. Sign in to rank."
          : "Online unavailable; playing locally.",
      )
      session = { seed: randomSeed() }
    }

    if (generation !== playGeneration) return
    main.replaceChildren()

    const isDaily = Boolean(daily)
    activeRunDaily = isDaily
    const isSeedRun = Boolean(session.isSeedRun)
    const isRankedSeed = isSeedRun && session.ranked !== false
    if (isSeedRun) activeSeedRun = { seed: session.seed, ranked: isRankedSeed }
    const best = isDaily || isSeedRun || !isRankedMode ? undefined : host.best(entry.meta.id, mode.id)
    const bestLabel = isDaily ? "Daily best" : isSeedRun ? "Seed best" : scoreLabel(entry.meta)
    const section = el("section", "arcade-game")
    section.style.setProperty("--game-accent-dark", entry.meta.theme?.accent ?? "#22d3ee")
    section.style.setProperty("--game-accent-2-dark", entry.meta.theme?.accent2 ?? "#f472b6")
    section.dataset.mode = entry.meta.theme?.mode ?? "neon"

    const cartridge = el("div", "arcade-cartridge-marquee")
    const cartridgeBest = el(
      "div",
      "arcade-cartridge-score",
      isSeedRun
        ? `Same seed · #${session.seed}`
        : !isRankedMode
          ? "Unranked"
          : `${bestLabel}: ${best ? formatScore(best, entry.meta) : "—"}`,
    )
    cartridge.append(
      el("span", "arcade-cartridge-badge", "AA"),
      ...(daily
        ? [el("span", "arcade-cartridge-badge arcade-cartridge-daily", `DAILY ${session.attempt ?? 1}/3`)]
        : []),
      ...(isSeedRun
        ? [
            el(
              "span",
              `arcade-cartridge-badge${isRankedSeed ? " arcade-cartridge-daily" : ""}`,
              isRankedSeed ? "1 RANKED TRY" : "UNRANKED",
            ),
          ]
        : []),
      el("div", "arcade-cartridge-title", entry.meta.title),
      cartridgeBest,
    )

    const head = el("header", "arcade-game-head")
    const back = el("button", "arcade-btn arcade-btn-ghost", "← Lobby")
    back.title = "Back to the lobby"
    back.type = "button"
    back.addEventListener("click", () => {
      if (runInProgress && typeof globalThis.confirm === "function") {
        const leaveMessage = daily
          ? "Leave the daily? This consumes the attempt."
          : isSeedRun
            ? SEED_LEAVE_MESSAGE
            : undefined
        if (leaveMessage && !globalThis.confirm(leaveMessage)) return
      }
      showLauncher()
    })

    const titleWrap = el("div", "arcade-game-title")
    titleWrap.append(el("p", "", entry.meta.description))

    const actions = el("div", "arcade-game-actions")
    const variants = entry.meta.variants ?? []
    let modeHint: HTMLElement | undefined
    const chooseMode = (modeId: string): void => {
      rememberMode(entry, modeId)
      playGame(entry, modeId)
    }

    if (variants.length > 0) {
      const groups = modeGroups(entry)
      const currentGroup = mode.group ?? mode.id
      const currentVariant = mode.variant ?? variants[0]!.id
      let groupValue = currentGroup
      let variantValue = currentVariant

      const groupSelect = createSelect({
        label: "Difficulty",
        options: groups.map((group) => ({ value: group.key, label: group.title })),
        value: currentGroup,
        onChange: (value) => {
          groupValue = value
          const next = modeInGroup(entry, groupValue, variantValue)
          if (next) chooseMode(next.id)
        },
      })
      const variantSelect = createSelect({
        label: "Board type",
        options: variants.map((variant) => ({ value: variant.id, label: variant.title })),
        value: currentVariant,
        onChange: (value) => {
          variantValue = value
          const next = modeInGroup(entry, groupValue, variantValue)
          if (next) chooseMode(next.id)
        },
      })
      if (daily || isSeedRun) {
        groupSelect.setDisabled(true)
        variantSelect.setDisabled(true)
      }

      modeHint = el(
        "div",
        "arcade-mode-hint",
        variants.find((variant) => variant.id === currentVariant)?.description ?? "",
      )
      actions.append(groupSelect.root, variantSelect.root)
    } else {
      const modeSelect = createSelect({
        label: "Mode",
        options: entry.meta.modes.map((item) => ({ value: item.id, label: item.title })),
        value: mode.id,
        onChange: chooseMode,
      })
      if (daily || isSeedRun) modeSelect.setDisabled(true)
      actions.append(modeSelect.root)
    }

    const pause = el("button", "arcade-btn", "Pause")
    pause.type = "button"

    const restart = el("button", "arcade-btn", "Restart")
    restart.type = "button"

    const seedRestart: SeedStartOptions | undefined = isSeedRun
      ? {
          seed: session.seed,
          ...(session.ghostId ? { ghostId: session.ghostId } : {}),
          ...(session.targetName ? { targetName: session.targetName } : {}),
        }
      : undefined
    const restartRun = (): void => {
      if (typeof globalThis.confirm === "function") {
        if (daily && !globalThis.confirm("Restart the daily? This consumes another attempt.")) {
          return
        }
        if (
          isSeedRun &&
          !daily &&
          runInProgress &&
          !globalThis.confirm(SEED_RESTART_MESSAGE)
        ) {
          return
        }
      }
      void playGame(entry, mode.id, daily, seedRestart)
    }

    actions.append(pause, restart)
    if ((isRankedMode || isDaily || isSeedRun) && (host.board || (isDaily && host.dailyBoard))) {
      const boardButton = el("button", "arcade-btn", "Leaderboard")
      boardButton.type = "button"
      boardButton.addEventListener("click", () => {
        void showBoard()
      })
      actions.append(boardButton)
    }
    head.append(back, titleWrap, actions)

    const score = hudCell(
      entry.meta.score.unit === "moves"
        ? "Moves"
        : entry.meta.score.type === "lower"
          ? "Time"
          : "Score",
      "—",
    )
    const bestCell = hudCell(bestLabel, best ? formatScore(best, entry.meta) : "—")
    const time = hudCell(
      showsClock(entry.meta) ? "Elapsed" : "Status",
      showsClock(entry.meta) ? "0.0s" : "Playing",
    )
    const hud = el("div", "arcade-hud")
    hud.append(score.root, bestCell.root, time.root)

    if (host.loadBest && !isDaily && !isSeedRun && isRankedMode) {
      void host
        .loadBest(entry.meta.id, mode.id)
        .then((remote) => {
          if (generation !== playGeneration) return
          const local = host.best(entry.meta.id, mode.id)
          const best = remote && (!local || isBetter(remote, local)) ? remote : local
          if (!best) return
          const text = formatScore(best, entry.meta)
          bestCell.value.textContent = text
          cartridgeBest.textContent = `${scoreLabel(entry.meta)}: ${text}`
        })
        .catch(() => {
          // Offline; keep the cached best.
        })
    }

    if (daily && host.dailyBoard) {
      void host
        .dailyBoard(daily.challengeId)
        .then((entries) => {
          if (generation !== playGeneration) return
          const id = authState?.playerId
          const mine = id ? entries.find((item) => item.playerId === id) : undefined
          if (!mine) return
          const text = formatDailyScore(mine.score, entry.meta)
          bestCell.value.textContent = text
          cartridgeBest.textContent = `${bestLabel}: ${text}`
        })
        .catch(() => {
          // Offline or no previous daily run.
        })
    }

    const surface = el("div", "arcade-surface")
    surface.tabIndex = 0
    surface.setAttribute("aria-label", `${entry.meta.title} game surface`)

    const controls = el("footer", "arcade-controls")
    for (const control of entry.meta.controls) {
      const key = el("span", "arcade-key")
      key.append(el("b", "", control.keys), control.action)
      controls.append(key)
    }

    const overlay = el("div", "arcade-overlay")
    overlay.hidden = true

    section.append(
      cartridge,
      head,
      ...(modeHint ? [modeHint] : []),
      hud,
      surface,
      controls,
      overlay,
    )
    main.append(section)

    let overlayEpoch = 0
    let closeBoard: (() => void) | undefined

    const showOverlay = (build: () => HTMLElement): void => {
      overlayEpoch += 1
      closeBoard = undefined
      overlay.replaceChildren(build())
      overlay.hidden = false
    }

    const hideOverlay = (): void => {
      overlayEpoch += 1
      closeBoard = undefined
      overlay.hidden = true
      overlay.replaceChildren()
    }

    const overlayCard = (
      kicker: string,
      title: string,
      scoreText: string,
      detail: string,
      buttons: HTMLElement[],
    ): HTMLElement => {
      const card = el("div", "arcade-overlay-card")
      card.append(
        el("div", "arcade-overlay-kicker", kicker),
        el("h2", "arcade-overlay-title", title),
        el("div", "arcade-overlay-score", scoreText),
        el("div", "arcade-overlay-detail", detail),
      )
      const row = el("div", "arcade-overlay-actions")
      row.append(...buttons)
      card.append(row)
      return card
    }

    const button = (label: string, primary: boolean, run: () => void): HTMLButtonElement => {
      const node = el("button", `arcade-btn${primary ? " arcade-btn-primary" : ""}`, label)
      node.type = "button"
      node.addEventListener("click", run)
      return node
    }

    let runner!: GameRunner<any, any>
    let lastTicks = 0
    let boardPending = false
    let finished = false
    let reopenGameOver: (() => void) | undefined
    let elapsedTimer: ReturnType<typeof setInterval> | undefined

    const showPaused = (reason?: AgentAttentionReason): void => {
      const copy = pauseOverlayCopy(reason)
      showOverlay(() =>
        overlayCard(
          copy.kicker,
          entry.meta.title,
          formatScore(entry.core.score(runner.state(), { elapsedMs: runner.elapsedMs(), ticks: lastTicks }), entry.meta),
          copy.detail,
          [
            button("Resume", true, () => {
              runner.resume()
              hideOverlay()
              pause.textContent = "Pause"
            }),
            button("Restart", false, restartRun),
            button("Lobby", false, showLauncher),
          ],
        ),
      )
    }

    const pauseRun = (reason?: AgentAttentionReason): void => {
      if (!runner || runner.paused() || finished || pause.disabled) return
      runner.pause()
      pause.textContent = "Resume"
      showPaused(reason)
    }

    const togglePause = (): void => {
      if (reopenGameOver) {
        if (overlay.hidden) {
          reopenGameOver()
        } else {
          hideOverlay()
          pause.textContent = "Results"
          pause.disabled = false
        }
        return
      }
      if (!runner || finished || pause.disabled) return
      if (runner.paused()) {
        runner.resume()
        hideOverlay()
        pause.textContent = "Pause"
      } else {
        pauseRun()
      }
    }

    pause.addEventListener("click", togglePause)
    restart.addEventListener("click", restartRun)

    const onKey = (event: KeyboardEvent): void => {
      if (event.key === "Escape") {
        event.preventDefault()
        if (closeBoard) {
          closeBoard()
          return
        }
        togglePause()
      }
    }
    document.addEventListener("keydown", onKey)

    const onVisibility = (): void => {
      if (!document.hidden) return
      pauseRun()
    }
    document.addEventListener("visibilitychange", onVisibility)

    onAttentionPause = (event) => {
      pauseRun(event.reason)
    }

    const cleanup = (): void => {
      if (onAttentionPause) onAttentionPause = undefined
      if (elapsedTimer) {
        clearInterval(elapsedTimer)
        elapsedTimer = undefined
      }
      document.removeEventListener("keydown", onKey)
      document.removeEventListener("visibilitychange", onVisibility)
    }

    const showGameOver = (
      result: RunResult<any>,
      submit: SubmitResult,
      previousBest: Score | undefined,
    ): void => {
      const currentKey = submit.score?.detail?.rankKey
      const bestKey = submit.best?.detail?.rankKey
      const previousKey = previousBest?.detail?.rankKey
      const improved = daily
        ? typeof currentKey === "string" && currentKey === bestKey
        : typeof currentKey === "string" && typeof bestKey === "string"
          ? currentKey === bestKey && currentKey !== previousKey
          : submit.best !== undefined && isBetter(submit.best, previousBest)
      const seedRanked = session.ranked !== false
      const kicker = isSeedRun
        ? seedRanked
          ? "SAME SEED · RANKED"
          : "SAME SEED · UNRANKED"
        : daily
          ? `DAILY ATTEMPT ${session.attempt ?? 1}/3`
          : !result.score.ranked
            ? "UNRANKED RUN"
            : improved
              ? "NEW BEST"
              : "RUN COMPLETE"
      const title = result.score.won ? "You win." : "Run over."
      const detailParts: string[] = []

      if (isSeedRun) {
        if (!seedRanked || submit.ranked === false) {
          detailParts.push("Unranked run on this seed — no seed leaderboard entry or XP.")
        } else if (submit.ok) {
          detailParts.push("Same-seed leaderboard updated.")
        } else {
          detailParts.push(submit.reason ?? "Submission failed.")
        }
        if (submit.targetComparison) {
          detailParts.push(
            `${targetComparisonLabel(submit.targetComparison, session.targetName)}.`,
          )
        }
      } else if (daily) {
        detailParts.push(`Daily attempt ${session.attempt ?? 1} of 3.`)
        if (!result.score.ranked) {
          detailParts.push("This run is not eligible for the leaderboard.")
        } else if (submit.ok) {
          detailParts.push(
            improved ? "Daily best saved." : "Daily best stands.",
          )
        } else detailParts.push(submit.reason ?? "Submission failed.")
      } else if (!result.score.ranked) {
        detailParts.push("This run is not eligible for the leaderboard.")
      } else if (submit.ok) {
        detailParts.push(improved ? "Personal best saved." : "Personal best stands.")
      } else detailParts.push(submit.reason ?? "Submission failed.")

      if (submit.rank !== undefined) {
        detailParts.push(isSeedRun ? `Seed rank #${submit.rank}` : `Rank #${submit.rank}`)
      }
      if (submit.xp !== undefined && submit.xp > 0) detailParts.push(`+${submit.xp} XP`)
      const serverTimed = showsServerTime(entry.meta, Boolean(daily))
      if (daily && submit.score) {
        const detail = submit.score.detail ?? {}
        const elapsed = typeof detail.elapsedMs === "number" ? detail.elapsedMs : undefined
        const moves = typeof detail.moves === "number" ? detail.moves : undefined
        const attempt = typeof detail.attempt === "number" ? detail.attempt : (session.attempt ?? 1)
        if (elapsed !== undefined && moves !== undefined) {
          detailParts.push(
            `Attempt ${attempt} · server ${formatDuration(elapsed)} · ${moves} moves.`,
          )
        } else if (elapsed !== undefined && serverTimed) {
          detailParts.push(
            `Attempt ${attempt} · server ${formatDuration(elapsed)}.`,
          )
        }
      } else if (!daily && ranksByMoves(entry.meta)) {
        detailParts.push(`Time ${formatDuration(result.replay.durationMs)}.`)
      } else if (!daily && serverTimed) {
        const serverElapsed = submit.score?.detail?.elapsedMs
        detailParts.push(
          typeof serverElapsed === "number"
            ? `Server ${formatDuration(serverElapsed)}.`
            : `Time ${formatDuration(result.replay.durationMs)}.`,
        )
      }
      if (submit.best) {
        const bestText = daily
          ? formatDailyScore(submit.best, entry.meta)
          : formatScore(submit.best, entry.meta)
        bestCell.value.textContent = bestText
        if (!isSeedRun) cartridgeBest.textContent = `${bestLabel}: ${bestText}`
      }

      const again = button("Play again", true, restartRun)
      if (daily && (session.attemptsLeft ?? 0) <= 0) {
        again.disabled = true
        again.textContent = "Daily attempts used"
      }
      const backToGame = button("Back to game", false, () => {
        pause.textContent = "Results"
        pause.disabled = false
        hideOverlay()
      })
      const actions = [again, backToGame]
      if (isSeedRun && host.seedBoard) {
        actions.push(button("Copy seed", false, () => copySeed(session.seed)))
        actions.push(
          button("Seed leaderboard", false, () => {
            void showBoard({ seed: session.seed })
          }),
        )
      }
      if (host.board || (daily && host.dailyBoard)) {
        actions.push(
          button(daily ? "Daily leaderboard" : "Leaderboard", false, () => {
            void showBoard()
          }),
        )
      }
      actions.push(button("Lobby", false, showLauncher))
      if (allowReplayDownload) {
        actions.push(
          button("Download replay", false, () => {
            const blob = new Blob([JSON.stringify(result.replay, null, 2)], { type: "application/json" })
            const url = URL.createObjectURL(blob)
            const link = document.createElement("a")
            link.href = url
            link.download = `${entry.meta.id}-${result.modeId}-${Date.now()}.json`
            link.click()
            URL.revokeObjectURL(url)
          }),
        )
      }
      const displayScore = submit.ok && submit.score ? submit.score : result.score
      score.value.textContent = formatScore(displayScore, entry.meta)

      const openGameOver = (): void => {
        pause.textContent = "Results"
        pause.disabled = false
        showOverlay(() =>
          overlayCard(
            kicker,
            title,
            formatScore(displayScore, entry.meta),
            detailParts.join(" "),
            actions,
          ),
        )
      }
      reopenGameOver = openGameOver
      openGameOver()
    }

    const viewHost: GameHost = {
      name: host.name,
      storage: host.storage,
      audio: host.audio,
      best: (gameId, modeId) => host.best(gameId, modeId),
      submit: (run) => host.submit(run),
      toast: (message) => host.toast(message),
      ...(host.start ? { start: (input) => host.start!(input) } : {}),
      ...(host.loadBest ? { loadBest: (gameId, modeId) => host.loadBest!(gameId, modeId) } : {}),
      ...(host.board ? { board: (gameId, modeId) => host.board!(gameId, modeId) } : {}),
    }

    runner = createRunner({
      meta: entry.meta,
      core: entry.core,
      view: entry.view,
      host: viewHost,
      container: surface,
      mode,
      seed: session.seed,
      ...(session.runId !== undefined ? { runId: session.runId } : {}),
      ...(session.anchor ? { prelude: [session.anchor] } : {}),
      onTick(state, elapsedMs, ticks) {
        lastTicks = ticks
        const preview = entry.core.score(state, { elapsedMs, ticks })
        score.value.textContent = formatScore(preview, entry.meta)
        if (showsClock(entry.meta)) {
          time.value.textContent = formatDuration(elapsedMs)
        } else {
          time.value.textContent = entry.core.phase(state) === "playing" ? "Playing" : "Finished"
        }
      },
      onEnd(result) {
        finished = true
        runInProgress = false
        pause.disabled = true
        if (elapsedTimer) {
          clearInterval(elapsedTimer)
          elapsedTimer = undefined
        }
        if (hasTurnClock(entry.meta)) {
          time.value.textContent = formatDuration(result.replay.durationMs)
        } else if (entry.meta.kind === "turn") {
          time.value.textContent = result.score.won ? "Won" : "Lost"
        }
        const previousBest =
          isDaily || isSeedRun || !isRankedMode
            ? undefined
            : host.best(entry.meta.id, mode.id)
        if (!result.score.ranked) {
          showGameOver(
            result,
            {
              ok: false,
              reason: isSeedRun
                ? "This run is not eligible for the seed leaderboard."
                : "This run is not eligible for the leaderboard.",
            },
            previousBest,
          )
          return
        }
        void host
          .submit(result)
          .then((submit) => showGameOver(result, submit, previousBest))
          .catch((error: unknown) => {
            showGameOver(
              result,
              { ok: false, reason: errorMessage(error) },
              previousBest,
            )
          })
      },
    })

    const showBoard = async (
      seedView?: { readonly seed: number },
    ): Promise<void> => {
      if (boardPending) return
      const activeDaily = seedView ? undefined : daily
      const fetchBoard =
        seedView && host.seedBoard
          ? () =>
              host.seedBoard!({
                gameId: entry.meta.id,
                modeId: mode.id,
                seed: seedView.seed,
              })
          : activeDaily && host.dailyBoard
            ? () => host.dailyBoard!(activeDaily.challengeId)
            : host.board
              ? () => host.board!(entry.meta.id, mode.id)
              : undefined
      if (!fetchBoard) return
      boardPending = true

      const wasFinished = finished
      const wasRunning = !wasFinished && !runner.paused()
      const wasPaused = !wasFinished && runner.paused()
      if (wasRunning) {
        runner.pause()
        pause.textContent = "Resume"
      }

      const close = (): void => {
        boardPending = false
        if (wasFinished) {
          if (reopenGameOver) reopenGameOver()
          else hideOverlay()
        } else if (wasRunning) {
          hideOverlay()
          runner.resume()
          pause.textContent = "Pause"
        } else if (wasPaused) {
          showPaused()
        } else {
          hideOverlay()
        }
      }

      const closeToGame = (): void => {
        boardPending = false
        hideOverlay()
        if (wasFinished) {
          pause.textContent = "Results"
          pause.disabled = false
        }
      }

      const loadingClose = button(wasFinished ? "Results" : "Resume", true, close)
      showOverlay(() => {
        const card = el("div", "arcade-overlay-card")
        card.setAttribute("role", "dialog")
        card.setAttribute("aria-modal", "true")
        card.setAttribute("aria-label", "Leaderboard")
        const actions = el("div", "arcade-overlay-actions")
        actions.append(loadingClose)
        card.append(
          el("div", "arcade-overlay-kicker", "LEADERBOARD"),
          el("h2", "arcade-overlay-title", "Loading…"),
          actions,
        )
        return card
      })
      closeBoard = close
      loadingClose.focus()
      const token = overlayEpoch

      try {
        const [loaded, auth] = await Promise.all([
          fetchBoard(),
          host.authState ? host.authState().catch(() => undefined) : Promise.resolve(undefined),
        ])
        if (generation !== playGeneration || token !== overlayEpoch) return
        const entries: readonly BoardEntry[] = Array.isArray(loaded)
          ? (loaded as readonly BoardEntry[])
          : ((loaded as { entries?: readonly BoardEntry[] }).entries ?? [])

        const currentId = auth?.playerId ?? authState?.playerId
        const card = el("div", "arcade-overlay-card arcade-board")
        card.setAttribute("role", "dialog")
        card.setAttribute("aria-modal", "true")
        const titleId = `arcade-board-title-${generation}`
        card.setAttribute("aria-labelledby", titleId)

        const heading = el("h2", "arcade-overlay-title", entry.meta.title)
        heading.id = titleId
        const kicker = seedView
          ? `SEED LEADERBOARD · #${seedView.seed}`
          : activeDaily
            ? `LEADERBOARD · DAILY · ${activeDaily.date}`
            : "LEADERBOARD · ALL TIME"
        card.append(el("div", "arcade-overlay-kicker", kicker), heading)
        if (canPlaySeed) card.append(renderSeedLegend())

        if (entries.length === 0) {
          card.append(el("div", "arcade-overlay-detail", "No ranked runs yet. Be the first."))
        } else {
          const list = el("div", "arcade-board-list")
          entries.forEach((item, index) => {
            list.append(
              renderBoardRow(
                item,
                index,
                entry.meta,
                currentId,
                "",
                seedView
                  ? formatBoardScore
                  : activeDaily
                    ? formatDailyScore
                    : formatScore,
                canPlaySeed && host.ghost
                  ? (seedItem) => void startSeedFromRow(entry, seedItem)
                  : undefined,
              ),
            )
          })
          card.append(list)
        }

        const boardActions = el("div", "arcade-overlay-actions")
        const closeButton = button(
          wasFinished ? "Results" : wasRunning || wasPaused ? "Resume" : "Close",
          true,
          close,
        )
        boardActions.append(closeButton)
        if (wasFinished) {
          boardActions.append(button("Back to game", false, closeToGame))
        }
        boardActions.append(button("Play again", false, restartRun))
        card.append(boardActions)
        showOverlay(() => card)
        closeBoard = close
        closeButton.focus()
      } catch (error) {
        if (generation !== playGeneration || token !== overlayEpoch) return
        const closeButton = button(wasFinished ? "Results" : "Close", true, close)
        showOverlay(() =>
          overlayCard(
            "LEADERBOARD",
            "Offline",
            "—",
            errorMessage(error),
            [closeButton],
          ),
        )
        closeBoard = close
        closeButton.focus()
      } finally {
        boardPending = false
      }
    }

    if (hasTurnClock(entry.meta)) {
      elapsedTimer = setInterval(() => {
        if (runner && !runner.paused() && entry.core.phase(runner.state()) === "playing") {
          time.value.textContent = formatDuration(runner.elapsedMs())
        }
      }, 1000)
    }

    active = { runner, cleanup }
    runInProgress = true
    surface.focus()
  }

  showLauncher()

  return {
    destroy() {
      playGeneration += 1
      boardsState.epoch += 1
      unsubscribeAttention?.()
      closeAuth?.()
      clearDailyUi()
      destroyActive()
      root.classList.remove("arcade")
      root.replaceChildren()
    },
    showLauncher,
  }
}
