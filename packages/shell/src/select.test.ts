// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vitest"
import { createSelect } from "./select"

const options = [
  { value: "easy", label: "Easy" },
  { value: "hard", label: "Hard" },
  { value: "expert", label: "Expert" },
]

afterEach(() => {
  document.body.innerHTML = ""
})

describe("arcade select", () => {
  it("opens on click and chooses an option with the pointer", () => {
    const changes: string[] = []
    const select = createSelect({
      label: "Mode",
      options,
      value: "easy",
      onChange: (value) => changes.push(value),
    })
    document.body.append(select.root)

    expect(select.button.getAttribute("aria-expanded")).toBe("false")
    select.button.click()
    expect(select.button.getAttribute("aria-expanded")).toBe("true")
    expect((select.root.querySelector(".arcade-select-menu") as HTMLElement).hidden).toBe(false)

    const hard = select.root.querySelector<HTMLButtonElement>(
      '.arcade-select-option[data-value="hard"]',
    )
    expect(hard).not.toBeNull()
    hard!.click()

    expect(changes).toEqual(["hard"])
    expect(select.value()).toBe("hard")
    expect(select.button.dataset.value).toBe("hard")
    expect(select.button.getAttribute("aria-expanded")).toBe("false")
    expect(hard!.getAttribute("aria-selected")).toBe("true")
  })

  it("supports keyboard open, arrow navigation, choose, and escape", () => {
    const changes: string[] = []
    const select = createSelect({
      label: "Mode",
      options,
      value: "easy",
      onChange: (value) => changes.push(value),
    })
    document.body.append(select.root)

    const press = (key: string): void => {
      select.button.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }))
    }

    press("Enter")
    expect(select.button.getAttribute("aria-expanded")).toBe("true")
    press("ArrowDown")
    press("Enter")
    expect(changes).toEqual(["hard"])
    expect(select.value()).toBe("hard")

    press("Enter")
    press("Escape")
    expect(select.button.getAttribute("aria-expanded")).toBe("false")
  })

  it("closes on outside pointerdown and respects disabled", () => {
    const changes: string[] = []
    const select = createSelect({
      label: "Mode",
      options,
      value: "easy",
      onChange: (value) => changes.push(value),
    })
    document.body.append(select.root)

    select.button.click()
    document.body.dispatchEvent(new Event("pointerdown", { bubbles: true }))
    expect(select.button.getAttribute("aria-expanded")).toBe("false")

    select.setDisabled(true)
    expect(select.button.disabled).toBe(true)
    select.button.click()
    expect(changes).toEqual([])
  })
})
