import type {
  BoardEntry,
  DailyChallenge,
  GameEntry,
  GameHost,
  Mode,
} from "@await-arcade/contract"
import { el } from "@await-arcade/framework"
import { createSelect } from "./select"
import { formatBoardScore, formatDailyScore, scoreLabel } from "./format"
import { rankingHint } from "./ranking"
import {
  applyRank,
  errorMessage,
  parseSeedInput,
  renderBoardRow,
  renderSeedLegend,
  xpSummaryNote,
} from "./ui"

export interface BoardsState {
  gameId: string
  modeId: string
  epoch: number
  daily?: DailyChallenge | undefined
}

export interface ShowBoardsOptions {
  readonly main: HTMLElement
  readonly host: GameHost
  readonly games: readonly GameEntry[]
  readonly state: BoardsState
  readonly gameId?: string | undefined
  readonly modeId?: string | undefined
  readonly daily?: DailyChallenge | undefined
  readonly isActive: (epoch: number, section: HTMLElement) => boolean
  readonly onPrepare: () => void
  readonly onShowLauncher: () => void
  readonly onRememberMode: (entry: GameEntry, modeId: string) => void
  readonly onPlayGame: (entry: GameEntry, modeId: string, daily?: DailyChallenge) => void
  readonly onPlaySeed: (entry: GameEntry, modeId: string, seed: number) => void
  readonly onStartPractice: (entry: GameEntry, item: BoardEntry) => void
  readonly onOpenAuth: () => void
  readonly onNavigate: (gameId?: string, modeId?: string, daily?: DailyChallenge) => void
}

export async function renderBoardsView(options: ShowBoardsOptions): Promise<void> {
  const {
    main,
    host,
    games,
    state,
    gameId,
    modeId,
    daily,
    isActive,
    onPrepare,
    onShowLauncher,
    onRememberMode,
    onPlayGame,
    onPlaySeed,
    onStartPractice,
    onOpenAuth,
    onNavigate,
  } = options

  const loadBoard = host.board?.bind(host)
  if (!loadBoard) return
  const canPlaySeed = Boolean(host.start && host.seedBoard && host.name !== "local")

  onPrepare()
  state.daily = daily
  main.replaceChildren()

  const entry =
    games.find((candidate) => candidate.meta.id === (daily?.gameId ?? gameId)) ??
    games.find((candidate) => candidate.meta.id === state.gameId) ??
    games[0]!
  const rankedModes = entry.meta.modes.filter((candidate) => candidate.ranked !== false)
  const availableModes = rankedModes.length > 0 ? rankedModes : entry.meta.modes
  const mode =
    availableModes.find((candidate) => candidate.id === (daily?.modeId ?? modeId)) ??
    availableModes.find((candidate) => candidate.id === state.modeId) ??
    availableModes[0]!
  state.gameId = entry.meta.id
  state.modeId = mode.id

  const epoch = ++state.epoch
  const section = el("section", "arcade-boards")
  section.style.setProperty("--game-accent-dark", entry.meta.theme?.accent ?? "#22d3ee")
  section.style.setProperty("--game-accent-2-dark", entry.meta.theme?.accent2 ?? "#f472b6")
  section.dataset.mode = entry.meta.theme?.mode ?? "neon"

  const back = el("button", "arcade-btn arcade-btn-ghost", "← Lobby")
  back.type = "button"
  back.addEventListener("click", onShowLauncher)

  const heading = el("div", "arcade-boards-heading")
  heading.append(
    el(
      "div",
      "arcade-kicker",
      daily
        ? `DAILY · ${daily.date}`
        : host.name === "local"
          ? "LOCAL · THIS MACHINE"
          : "ALL TIME · TOP 50",
    ),
    el("h1", "arcade-hero-title", daily ? "Daily leaderboard" : "Leaderboards"),
    el(
      "p",
      "arcade-hero-sub",
      daily
        ? "One fixed seed, three attempts, best of three. Everyone plays the same board."
        : host.name === "local"
          ? "Your local scores on this machine. Ranked boards need a signed-in host app."
          : "Verified runs from every player. Pick a cartridge and mode.",
    ),
  )
  const head = el("header", "arcade-boards-head")
  head.append(back, heading)

  const tabs = el("div", "arcade-boards-tabs")
  if (host.daily) {
    const allTime = el(
      "button",
      `arcade-tab${daily ? "" : " arcade-tab-active"}`,
      "All time",
    )
    allTime.type = "button"
    allTime.addEventListener("click", () => {
      onNavigate(entry.meta.id, mode.id)
    })

    const dailyTab = el(
      "button",
      `arcade-tab${daily ? " arcade-tab-active" : ""}`,
      "Daily",
    )
    dailyTab.type = "button"
    dailyTab.addEventListener("click", () => {
      const atEpoch = state.epoch
      void host
        .daily!()
        .then((challenge) => {
          if (!isActive(atEpoch, section)) return
          onNavigate(challenge.gameId, challenge.modeId, challenge)
        })
        .catch((error: unknown) => {
          host.toast(errorMessage(error))
        })
    })
    tabs.append(allTime, dailyTab)
  }

  const controls = el("div", "arcade-boards-controls")
  const gameSelect = createSelect({
    label: "Game",
    options: games.map((candidate) => ({
      value: candidate.meta.id,
      label: candidate.meta.title,
    })),
    value: entry.meta.id,
    onChange: (value) => {
      const next = games.find((candidate) => candidate.meta.id === value)
      const nextRanked = next?.meta.modes.filter((candidate) => candidate.ranked !== false)
      const nextModeId = (nextRanked && nextRanked.length > 0 ? nextRanked[0] : next?.meta.modes[0])?.id
      onNavigate(value, nextModeId)
    },
  })
  if (daily) gameSelect.setDisabled(true)

  const variants = entry.meta.variants ?? []
  let modeHint: HTMLElement | undefined

  if (variants.length > 0) {
    const groups = new Map<string, Mode[]>()
    for (const candidate of availableModes) {
      const key = candidate.group ?? candidate.id
      const list = groups.get(key) ?? []
      list.push(candidate)
      groups.set(key, list)
    }
    const currentGroup = mode.group ?? mode.id
    const currentVariant = mode.variant ?? variants[0]!.id
    let groupValue = currentGroup
    let variantValue = currentVariant

    const groupSelect = createSelect({
      label: "Difficulty",
      options: [...groups].map(([key, list]) => {
        const primary =
          list.find((candidate) => candidate.variant === variants[0]?.id) ?? list[0]!
        return { value: key, label: primary.title }
      }),
      value: currentGroup,
      onChange: (value) => {
        groupValue = value
        choose(variantValue)
      },
    })
    const variantSelect = createSelect({
      label: "Board type",
      options: variants.map((variant) => ({ value: variant.id, label: variant.title })),
      value: currentVariant,
      onChange: (value) => {
        variantValue = value
        choose(variantValue)
      },
    })
    if (daily) {
      groupSelect.setDisabled(true)
      variantSelect.setDisabled(true)
    }

    function choose(variantId: string): void {
      const list = groups.get(groupValue) ?? []
      const next =
        list.find((candidate) => (candidate.variant ?? variants[0]!.id) === variantId) ??
        list[0]
      if (next) onNavigate(entry.meta.id, next.id, daily)
    }

    modeHint = el(
      "div",
      "arcade-mode-hint",
      variants.find((variant) => variant.id === currentVariant)?.description ?? "",
    )
    controls.append(gameSelect.root, groupSelect.root, variantSelect.root)
  } else {
    const modeSelect = createSelect({
      label: "Mode",
      options: availableModes.map((candidate) => ({
        value: candidate.id,
        label: candidate.title,
      })),
      value: mode.id,
      onChange: (value) => {
        onNavigate(entry.meta.id, value)
      },
    })
    if (daily) modeSelect.setDisabled(true)
    controls.append(gameSelect.root, modeSelect.root)
  }

  const play = el(
    "button",
    "arcade-btn arcade-btn-primary",
    daily ? "Play daily" : "Play",
  )
  play.type = "button"
  play.addEventListener("click", () => {
    if (daily) onPlayGame(entry, mode.id, daily)
    else {
      onRememberMode(entry, mode.id)
      onPlayGame(entry, mode.id)
    }
  })

  const refresh = el("button", "arcade-btn", "Refresh")
  refresh.type = "button"
  refresh.addEventListener("click", () => {
    onNavigate(entry.meta.id, mode.id, daily)
  })

  controls.append(play, refresh)

  if (!daily && canPlaySeed) {
    const seedEntry = el("div", "arcade-seed-entry")
    seedEntry.append(el("span", "arcade-seed-entry-label", "Seed #"))
    const seedInput = el("input", "arcade-seed-input")
    seedInput.type = "text"
    seedInput.inputMode = "numeric"
    seedInput.placeholder = "0 - 4294967295"
    seedInput.setAttribute("aria-label", "Seed number")
    const seedGo = el("button", "arcade-btn", "Play seed")
    seedGo.type = "button"
    const submitSeed = (): void => {
      const seed = parseSeedInput(seedInput.value)
      if (seed === undefined) {
        host.toast("Enter a seed between 0 and 4294967295.")
        return
      }
      onPlaySeed(entry, mode.id, seed)
    }
    seedGo.addEventListener("click", submitSeed)
    seedInput.addEventListener("keydown", (event) => {
      if ((event as KeyboardEvent).key === "Enter") submitSeed()
    })
    seedEntry.append(seedInput, seedGo)
    controls.append(seedEntry)
  }

  const seedLegend = canPlaySeed ? renderSeedLegend() : undefined
  const scoringHintText = rankingHint(entry.meta, Boolean(daily))
  const scoringHint = scoringHintText
    ? el("div", "arcade-mode-hint", scoringHintText)
    : undefined

  const you = el("div", "arcade-boards-you")
  // Local hosts report no rank, so the "your rank" card would only ever say "—".
  you.hidden = host.playerBest === undefined
  const youLabel = el("div", "arcade-boards-you-label", "YOUR RANK")
  const youRank = el("div", "arcade-boards-you-rank", "—")
  const youScore = el("div", "arcade-boards-you-score", "")
  you.append(youLabel, youRank, youScore)

  const list = el("div", "arcade-board-list arcade-boards-list")
  list.append(el("div", "arcade-empty", "Loading…"))

  section.append(
    head,
    tabs,
    controls,
    ...(modeHint ? [modeHint] : []),
    ...(scoringHint ? [scoringHint] : []),
    ...(seedLegend ? [seedLegend] : []),
    you,
    list,
  )
  main.append(section)

  try {
    const loadEntries =
      daily && host.dailyBoard
        ? host.dailyBoard(daily.challengeId)
        : loadBoard(entry.meta.id, mode.id)
    const [entries, mineResult, auth, freshDaily] = await Promise.all([
      loadEntries,
      !daily && host.playerBest
        ? host.playerBest(entry.meta.id, mode.id).then(
            (value) => ({ ok: true as const, value }),
            () => ({ ok: false as const }),
          )
        : Promise.resolve({ ok: true as const, value: undefined }),
      host.authState ? host.authState().catch(() => undefined) : Promise.resolve(undefined),
      daily && host.daily ? host.daily().catch(() => undefined) : Promise.resolve(undefined),
    ])
    if (!isActive(epoch, section)) return
    if (!Array.isArray(entries)) throw new Error("The host returned an invalid leaderboard.")

    const mine = mineResult.ok ? mineResult.value : undefined
    const playerId = mine?.playerId ?? auth?.playerId
    const dailyIndex =
      daily && playerId
        ? entries.findIndex((item) => item.playerId === playerId)
        : -1

    if (daily) {
      youLabel.textContent = auth?.signedIn
        ? `YOUR DAILY · ${auth.displayName ?? `@${auth.githubLogin ?? "player"}`}`
        : "YOUR DAILY"
      if (dailyIndex >= 0) {
        const entryAt = entries[dailyIndex]!
        applyRank(youRank, dailyIndex + 1)
        youScore.textContent = `${formatDailyScore(entryAt.score, entry.meta)}${xpSummaryNote(entryAt.xpLevel, entryAt.xpRank)}`
      } else if (auth && !auth.signedIn) {
        applyRank(youRank)
        youScore.textContent = "Sign in with GitHub to play the daily."
      } else {
        applyRank(youRank)
        youScore.textContent = `No daily run yet. ${freshDaily?.attemptsLeft ?? daily.attemptsLeft} of 3 attempts left.`
      }
    } else if (auth?.signedIn) {
      youLabel.textContent = `YOUR RANK · ${auth.displayName ?? `@${auth.githubLogin ?? "player"}`}`
    }

    if (!daily) {
      if (!mineResult.ok) {
        applyRank(youRank)
        youScore.textContent = "Rank unavailable. Refresh to retry."
      } else if (mine?.rank !== undefined) {
        applyRank(youRank, mine.rank)
        youScore.textContent = mine.score
          ? `${scoreLabel(entry.meta)}: ${formatBoardScore(mine.score, entry.meta)}${xpSummaryNote(mine.xpLevel, mine.xpRank)}`
          : ""
      } else if (auth && !auth.signedIn) {
        applyRank(youRank)
        youScore.textContent = "Sign in with GitHub to rank on this board."
      } else {
        applyRank(youRank)
        youScore.textContent = "No ranked run yet. Play to set one."
      }
    }

    if (auth && !auth.signedIn) {
      const signIn = el("button", "arcade-btn arcade-btn-ghost arcade-boards-signin", "Sign in")
      signIn.type = "button"
      signIn.addEventListener("click", onOpenAuth)
      you.append(signIn)
    }

    list.replaceChildren()
    if (entries.length === 0) {
      const empty = el(
        "div",
        "arcade-empty",
        daily
          ? "No daily runs yet. Be the first."
          : host.name === "local"
            ? "No local score yet for this cartridge. Play a run and it lands here."
            : "No ranked runs yet. Be the first.",
      )
      const first = el("button", "arcade-btn arcade-btn-primary", "Play now")
      first.type = "button"
      first.addEventListener("click", () => {
        if (daily) onPlayGame(entry, mode.id, daily)
        else onPlayGame(entry, mode.id)
      })
      empty.append(first)
      list.append(empty)
      return
    }

    entries.forEach((item, index) => {
      list.append(
        renderBoardRow(
          item,
          index,
          entry.meta,
          playerId,
          "arcade-boards-row",
          daily ? formatDailyScore : formatBoardScore,
          canPlaySeed && host.ghost
            ? (ghostItem) => onStartPractice(entry, ghostItem)
            : undefined,
        ),
      )
    })
  } catch (error) {
    if (!isActive(epoch, section)) return
    const empty = el("div", "arcade-empty", errorMessage(error))
    const retry = el("button", "arcade-btn", "Retry")
    retry.type = "button"
    retry.addEventListener("click", () => {
      onNavigate(entry.meta.id, mode.id, daily)
    })
    empty.append(retry)
    list.replaceChildren(empty)
  }
}
