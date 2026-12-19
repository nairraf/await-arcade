## What does this PR do?

<!-- One paragraph. -->

## Type

- [ ] New game
- [ ] Game change
- [ ] Framework change
- [ ] Host change
- [ ] Docs/tooling

## Game checklist

- [ ] `core.ts` is pure and deterministic.
- [ ] No `Math.random`, `Date.now`, `window`, `document`, `fetch` in core.
- [ ] Tests cover determinism, win, and loss.
- [ ] A `fixtures/<mode>.json` replay verifies for every ranked mode.
- [ ] `qa/bot.ts` provides a deterministic QA policy for every ranked mode.
- [ ] `meta.version` bumped if rules/scoring changed.
- [ ] Keyboard playable, pause, mute, reduced motion.
- [ ] Original or CC0/CC-BY assets; `LICENSES.md` if needed.
- [ ] Trademark-safe name/art.
- [ ] `npm run check` and `npm run qa` pass.

## Notes for reviewers

<!-- Anything tricky, fun, or intentionally out of scope. -->
