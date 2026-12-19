import { expect, test, type Locator, type Page } from "@playwright/test"

/**
 * Registry smoke: every cartridge and every mode, driven through the real
 * shell in Chrome. No per-game E2E specs — adding a cartridge to the launcher
 * automatically adds it here.
 */

function collectErrors(page: Page): string[] {
  const errors: string[] = []
  page.on("pageerror", (error) => errors.push(`pageerror: ${error.message}`))
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(`console.error: ${message.text()}`)
  })
  return errors
}

async function waitForFreshGame(page: Page): Promise<void> {
  await expect(page.locator(".arcade-game .arcade-surface")).toBeVisible()
  await expect(page.locator(".arcade-empty")).toHaveCount(0)
}

async function selectValue(select: Locator): Promise<string> {
  return (await select.getAttribute("data-value")) ?? ""
}

async function selectValues(select: Locator): Promise<string[]> {
  return select
    .locator("xpath=..")
    .locator('[role="option"]')
    .evaluateAll((options) =>
      options.map((option) => (option as HTMLElement).dataset.value ?? ""),
    )
}

async function changeGameSelect(page: Page, select: Locator, value: string): Promise<void> {
  if ((await selectValue(select)) === value) return
  await page.evaluate(() => {
    document.querySelector(".arcade-game")?.setAttribute("data-qa-stale", "1")
  })
  await select.click()
  await select
    .locator("xpath=..")
    .locator(`[role="option"][data-value="${value}"]`)
    .click()
  await page.waitForFunction(
    () => !document.querySelector(".arcade-game[data-qa-stale='1']"),
  )
}

async function exerciseActiveGame(page: Page, title: string, modeLabel: string): Promise<void> {
  await expect(page.locator(".arcade-game .arcade-cartridge-title")).toHaveText(title)
  await waitForFreshGame(page)

  const surface = page.locator(".arcade-game .arcade-surface")
  const content = await surface.evaluate((node) => ({
    html: node.innerHTML.length,
    canvas: node.querySelector("canvas") !== null,
  }))
  expect(
    content.canvas || content.html > 0,
    `${title} (${modeLabel}) should render a surface`,
  ).toBe(true)

  // One pointer press and one keyboard press exercise input dispatch without
  // assuming a game-specific control scheme.
  const box = await surface.boundingBox()
  expect(box, `${title} surface box`).not.toBeNull()
  if (box) {
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
  }
  await page.keyboard.press("Space")
  await page.waitForTimeout(30)

  const pause = page.locator(".arcade-game-actions button", { hasText: /^Pause$/ })
  if (await pause.isVisible()) {
    await pause.click()
    await expect(page.locator(".arcade-overlay")).toBeVisible()
    const resume = page.locator(".arcade-overlay button", { hasText: "Resume" })
    await expect(resume).toBeVisible()
    await resume.click()
    await expect(page.locator(".arcade-overlay")).toBeHidden()
  }
}

test("every cartridge and mode boots, accepts input, pauses, and returns to the lobby", async ({
  page,
}) => {
  const errors = collectErrors(page)
  await page.goto("/")
  await expect(page.locator(".arcade-grid")).toBeVisible()

  const titles = await page.locator(".arcade-card-title").allTextContents()
  expect(titles.length, "launcher cartridges").toBeGreaterThan(0)

  for (const title of titles) {
    const card = page
      .locator(".arcade-card")
      .filter({ has: page.getByRole("heading", { name: title, exact: true }) })
    await card.locator(".arcade-card-actions button", { hasText: "Play" }).click()
    await expect(page.locator(".arcade-game .arcade-cartridge-title")).toHaveText(title)

    const modeSelect = page.locator('.arcade-game-actions button[aria-label="Mode"]')
    const difficultySelect = page.locator('.arcade-game-actions button[aria-label="Difficulty"]')
    const variantSelect = page.locator('.arcade-game-actions button[aria-label="Board type"]')

    if (await difficultySelect.count()) {
      const groups = await selectValues(difficultySelect)
      const variants = await selectValues(variantSelect)
      for (const group of groups) {
        for (const variant of variants) {
          const currentGroup = await selectValue(difficultySelect)
          const currentVariant = await selectValue(variantSelect)
          if (currentGroup !== group || currentVariant !== variant) {
            await changeGameSelect(page, difficultySelect, group)
            if ((await selectValue(variantSelect)) !== variant) {
              await changeGameSelect(page, variantSelect, variant)
            }
          }
          await exerciseActiveGame(page, title, `${group}/${variant}`)
        }
      }
    } else {
      const modes = await selectValues(modeSelect)
      for (const mode of modes) {
        await changeGameSelect(page, modeSelect, mode)
        await exerciseActiveGame(page, title, mode)
      }
    }

    await page.locator(".arcade-game-head button", { hasText: "← Lobby" }).click()
    await expect(page.locator(".arcade-grid")).toBeVisible()
    expect(errors, `errors during ${title}`).toEqual([])
  }

  // The shared leaderboard hub is the other shell surface every cartridge relies on.
  await page.locator(".arcade-top-meta button", { hasText: "Leaderboards" }).click()
  await expect(page.locator(".arcade-boards")).toBeVisible()
  await page.locator(".arcade-boards-head button", { hasText: "← Lobby" }).click()
  await expect(page.locator(".arcade-grid")).toBeVisible()

  expect(errors, "console/page errors").toEqual([])
})
