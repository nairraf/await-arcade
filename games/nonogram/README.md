# Nonogram

A deterministic logic-grid puzzle. Every row and column clue describes the runs
of filled cells in that line; fill the grid to match all of them. `easy` is a
6 × 6 board at roughly 55% fill, `hard` is 10 × 10 at roughly 50%, and `expert`
is 12 × 12 at roughly 50% gated so the line solver needs at least seven passes.
All three modes are ranked on a win and get their own board.

Generated puzzles are guaranteed to be solvable by pure line logic — no
guessing, no backtracking — and the logic solution is the only grid the clues
can describe. If 200 seeded candidates are rejected, the game falls back to a
pre-verified puzzle for the mode, so `create()` always returns a playable board.
Every mode must ship a same-size fallback: the module refuses to load without
one rather than serving a board whose clues cannot fit its grid.

## Files

- `src/meta.ts` — id, modes, score bounds, controls, DOM surface, accent.
- `src/generate.ts` — seeded candidate drawing, per-mode acceptance gates, clue
  derivation, the pure line solver, and the fallback bank. No DOM, no network, no
  wall-clock time, no unseeded randomness.
- `src/core.ts` — pure game rules: coordinate cell marks, checks, score, and
  serialization.
- `src/view.ts` — DOM grid, clue rails, overlap scratchpad, pointer/drag/touch
  and keyboard input, light/dark themes, and audio cues.
- `src/core.test.ts` — solver unit cases, generator quality over 40 seeds per
  mode, win/fail/loss paths, input hardening, serialization, and the replay
  fixture.
- `fixtures/{easy,hard,expert}.json` — verified wins for all three modes
  (hard is the 3,400-point run that fails one check before solving).
- `arcade.config.ts` — tells `aa sync` where the three parts live.

## Controls

| Input | Action |
| --- | --- |
| Click / Drag | Paint or erase using the active tool (`Fill`, `Cross ×`, `Note 1`, `Note 2`) |
| Right-click / Drag | Cross or uncross cells directly without switching tools |
| `←` / `→` / `↑` / `↓` | Move the cell cursor (wraps at the edges) |
| `Space` | Toggle filled at the cursor |
| `X` | Toggle crossed at the cursor |
| `1` / `2` | Toggle temporary `Note 1` / `Note 2` on an empty cell |
| `P` / **Promote** | Commit all `Note 1` + `Note 2` overlap cells (`◆`) as filled and clear notes |
| `C` / **Clear notes** | Clear all temporary notes |
| **Clear board** | Click twice to erase all filled and crossed marks (keeps check count) |
| `Enter` / **Check** | Check the board |

Crosses are a player’s own notes. They are never part of the solution check, so
a crossed cell is treated like an empty one. Keys are scoped to the cartridge
surface, modifier combinations are left alone, and held mutating keys never
repeat a move.

## Overlap Notes

Temporary notes (`Note 1` and `Note 2`) live strictly in the view as a thinking
aid for left-most / right-most line overlap techniques and are never written to
replays. Each cell stores the two note layers independently so painting `Note 2`
over `Note 1` highlights the intersection (`◆`) without erasing either pass.
Notes apply only to empty cells and clear automatically when a cell is filled or
crossed, or when you trigger **Promote** (`P`) or **Clear notes** (`C`).

## Scoring

A win is the only ranked result:

- **Complexity ceiling (`base`)**: derived deterministically from board size,
  line-solver depth (`iterations`), and total clue runs (`15 × cells +
  (120 or 160) × iterations + 25 × runs`).
- **Precision deductions**: `-100` per failed check on easy and `-250` on hard or
  expert before the winning check,
  `-25` per undone or overwritten filled cell, and `-100` per **Clear board**
  reset (plus any filled cells wiped), clamped at a 100-point floor. Toggling
  `Cross ×`, `Note 1`, and `Note 2` is free.
- **No time in the score.** The ranked value is the base minus deductions, so
  the same replay always verifies to the same number and a pause — an agent
  answering a turn, or you walking away — costs nothing. Elapsed time appears
  only at the end of the board `rankKey` as a tiebreak between identical scores,
  the way Mineflag's daily board orders moves then server time. A run longer than
  `meta.maxDurationMs` (two hours; turn-based wall clock includes auto-pauses and
  agent turns, and a first 12 × 12 run measured 38 minutes) is still rejected
  outright at submit — the cap guards replay size, not speed — so finish or
  restart within that window. Five
  failed checks on the 6 × 6 board, ten on 10 × 10, or twelve on 12 × 12 lose the
  run and score `0`, unranked. Failed checks only report “not solved yet”; on a
  loss the wrongly filled (`✕`) and missed (`□`) cells are revealed.

## Rules

`create(seed, mode)` draws candidates from `createRng(seed)` at the mode’s
density, rejects empty or solid boards and any board with an empty outer row or
column, derives the clues, and accepts only puzzles the line solver finishes
with the original grid. Rejections continue on the same stream up to a hard cap
of 200. A mode may also declare `minIterations`: Expert rejects any candidate the
solver finishes in fewer than seven passes, so its boards take six productive
row+column sweeps and are not the easy/hard class with extra cells. The solver
is pure and deterministic: for each line it enumerates every legal block
placement and keeps only the cells that are filled in every placement or empty
in every placement.

Bump `meta.version` when the rules, scoring, or generator acceptance change so
old replays are rejected instead of silently scoring under new rules.
