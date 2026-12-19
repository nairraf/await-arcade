import { el } from "@await-arcade/framework"

export interface SelectOption {
  readonly value: string
  readonly label: string
}

export interface SelectOptions {
  readonly label: string
  readonly options: readonly SelectOption[]
  readonly value: string
  readonly onChange: (value: string) => void
}

export interface ArcadeSelect {
  readonly root: HTMLElement
  readonly button: HTMLButtonElement
  value(): string
  setValue(value: string): void
  setDisabled(disabled: boolean): void
  close(): void
}

let serial = 0
let closeOpen: (() => void) | undefined

/**
 * A DOM-only dropdown for the shell. Native <select> popups are not reliable
 * inside the isolated OpenCode embed (keyboard works, pointer option clicks do
 * not), so every shell picker uses this small accessible listbox instead.
 */
export function createSelect(config: SelectOptions): ArcadeSelect {
  const uid = `arcade-select-${++serial}`
  const root = el("div", "arcade-select-wrap")
  const button = el("button", "arcade-select")
  button.type = "button"
  button.setAttribute("aria-label", config.label)
  button.setAttribute("aria-haspopup", "listbox")
  button.setAttribute("aria-expanded", "false")
  button.setAttribute("aria-controls", `${uid}-menu`)

  const valueNode = el("span", "arcade-select-value")
  const chevron = el("span", "arcade-select-chevron")
  chevron.setAttribute("aria-hidden", "true")
  button.append(valueNode, chevron)

  const menu = el("div", "arcade-select-menu")
  menu.id = `${uid}-menu`
  menu.hidden = true
  menu.setAttribute("role", "listbox")
  menu.setAttribute("aria-label", config.label)

  let selected = config.options.some((option) => option.value === config.value)
    ? config.value
    : (config.options[0]?.value ?? config.value)
  let disabled = false
  let open = false
  let activeIndex = Math.max(
    0,
    config.options.findIndex((option) => option.value === selected),
  )

  const optionButtons = config.options.map((option, index) => {
    const node = el("button", "arcade-select-option", option.label)
    node.type = "button"
    node.id = `${uid}-option-${index}`
    node.dataset.value = option.value
    node.setAttribute("role", "option")
    node.setAttribute("aria-selected", "false")
    node.tabIndex = -1
    node.addEventListener("click", (event) => {
      event.preventDefault()
      event.stopPropagation()
      choose(option.value)
      close(true)
    })
    menu.append(node)
    return node
  })

  const syncValue = (): void => {
    const option = config.options.find((candidate) => candidate.value === selected)
    valueNode.textContent = option?.label ?? selected
    button.dataset.value = selected
    for (const node of optionButtons) {
      node.setAttribute("aria-selected", String(node.dataset.value === selected))
    }
  }

  const syncActive = (): void => {
    for (let index = 0; index < optionButtons.length; index += 1) {
      optionButtons[index]!.classList.toggle("arcade-select-active", index === activeIndex)
    }
    const active = optionButtons[activeIndex]
    if (open && active) button.setAttribute("aria-activedescendant", active.id)
    else button.removeAttribute("aria-activedescendant")
  }

  function choose(value: string): void {
    if (disabled) return
    if (value !== selected) {
      selected = value
      syncValue()
      config.onChange(value)
    } else {
      syncValue()
    }
  }

  const onDocumentPointer = (event: PointerEvent): void => {
    const target = event.target
    if (open && target instanceof Node && !root.contains(target)) close(false)
  }

  function close(focusButton: boolean): void {
    if (!open) return
    open = false
    menu.hidden = true
    button.setAttribute("aria-expanded", "false")
    button.removeAttribute("aria-activedescendant")
    document.removeEventListener("pointerdown", onDocumentPointer, true)
    if (closeOpen === closeSelf) closeOpen = undefined
    if (focusButton) button.focus()
  }

  const closeSelf = (): void => close(false)

  const openMenu = (): void => {
    if (disabled || open || optionButtons.length === 0) return
    if (closeOpen && closeOpen !== closeSelf) closeOpen()
    open = true
    closeOpen = closeSelf
    menu.hidden = false
    button.setAttribute("aria-expanded", "true")
    activeIndex = Math.max(
      0,
      optionButtons.findIndex((node) => node.dataset.value === selected),
    )
    syncActive()
    document.addEventListener("pointerdown", onDocumentPointer, true)
  }

  button.addEventListener("click", (event) => {
    event.preventDefault()
    if (open) close(true)
    else openMenu()
  })

  button.addEventListener("keydown", (event) => {
    if (disabled) return
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault()
      if (!open) {
        openMenu()
        return
      }
      const delta = event.key === "ArrowDown" ? 1 : -1
      activeIndex = (activeIndex + delta + optionButtons.length) % optionButtons.length
      syncActive()
      return
    }
    if (event.key === "Home" || event.key === "End") {
      if (!open) return
      event.preventDefault()
      activeIndex = event.key === "Home" ? 0 : optionButtons.length - 1
      syncActive()
      return
    }
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault()
      if (!open) {
        openMenu()
        return
      }
      const active = optionButtons[activeIndex]
      if (active?.dataset.value !== undefined) choose(active.dataset.value)
      close(true)
      return
    }
    if (event.key === "Escape") {
      if (open) {
        event.preventDefault()
        close(true)
      }
      return
    }
    if (event.key === "Tab" && open) close(false)
  })

  root.append(button, menu)
  syncValue()

  return {
    root,
    button,
    value: () => selected,
    setValue(value: string): void {
      if (!config.options.some((option) => option.value === value)) return
      selected = value
      syncValue()
    },
    setDisabled(value: boolean): void {
      disabled = value
      button.disabled = disabled
      if (disabled) close(false)
    },
    close(): void {
      close(false)
    },
  }
}
