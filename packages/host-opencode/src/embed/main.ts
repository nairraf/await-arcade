import { createArcade } from "@await-arcade/shell"
import { games } from "@await-arcade/shell/registry"
import { displayName } from "../profile.js"
import { isSafeExternalUrl, isValidClipboardText } from "../protocol"
import { OpenCodeEmbedHost } from "./host"

type BridgeWindow = Window & { opencode?: { postMessage?: unknown } }

function hasHostBridge(): boolean {
  const bridge = (window as BridgeWindow).opencode
  return !!bridge && typeof bridge.postMessage === "function"
}

function installExternalLinkBridge(root: HTMLElement, host: OpenCodeEmbedHost): void {
  root.addEventListener(
    "click",
    (event) => {
      const target = event.target
      if (!target || typeof (target as Element).closest !== "function") return
      const anchor = (target as Element).closest('a[target="_blank"][href]')
      if (!anchor) return
      event.preventDefault()
      const href = anchor.getAttribute("href")
      if (href && isSafeExternalUrl(href)) host.openExternal(href)
    },
    true,
  )
}

function installClipboardBridge(host: OpenCodeEmbedHost): void {
  if (typeof navigator === "undefined") return
  const nativeClipboard = navigator.clipboard as Clipboard | undefined
  const nativeWrite = nativeClipboard?.writeText?.bind(nativeClipboard)

  const writeText = (text: string): Promise<void> => {
    if (isValidClipboardText(text)) {
      host.copyText(text)
      return Promise.resolve()
    }
    if (nativeWrite) return nativeWrite(text)
    return Promise.reject(new Error("Clipboard is unavailable"))
  }

  try {
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    })
    return
  } catch {
    // Fall through to patching the existing Clipboard object.
  }

  try {
    if (nativeClipboard) {
      Object.defineProperty(nativeClipboard, "writeText", {
        configurable: true,
        writable: true,
        value: writeText,
      })
    }
  } catch {
    // Keep the native clipboard when it cannot be patched.
  }
}

const root = document.querySelector<HTMLElement>("#arcade")
if (!root) throw new Error("Await Arcade: missing #arcade root")

const host = new OpenCodeEmbedHost()
installExternalLinkBridge(root, host)
installClipboardBridge(host)

let mounted = false
let fallbackTimer: ReturnType<typeof setTimeout> | undefined
let helloTimer: ReturnType<typeof setInterval> | undefined

// OpenCode 2.6.6 drains Embeds.Message with a long-poll CDP call whose
// awaitPromise can outlive the browser engine's 5s answer deadline. Posting a
// tiny heartbeat below that deadline keeps the engine healthy while the panel
// is open. The plugin bridge ignores the unknown message type.
const EMBED_HEARTBEAT_MS = 2000
const heartbeatTimer = setInterval(() => {
  if (hasHostBridge()) host.heartbeat()
}, EMBED_HEARTBEAT_MS)
if (typeof window !== "undefined") {
  window.addEventListener("pagehide", () => clearInterval(heartbeatTimer), { once: true })
}

const clearTimers = (): void => {
  if (fallbackTimer !== undefined) {
    clearTimeout(fallbackTimer)
    fallbackTimer = undefined
  }
  if (helloTimer !== undefined) {
    clearInterval(helloTimer)
    helloTimer = undefined
  }
}

const mount = (storage?: Record<string, string>): void => {
  if (mounted) return
  mounted = true
  clearTimers()
  if (storage) host.hydrateStorage(storage)
  createArcade({
    root,
    games,
    host,
    title: displayName,
    injectStyles: true,
  })
}

host.onInit((storage) => {
  mount(storage)
})

let helloSent = false
const sendHello = (): boolean => {
  if (helloSent) return true
  const bridge = (window as BridgeWindow).opencode
  if (!bridge || typeof bridge.postMessage !== "function") return false
  helloSent = true
  host.hello()
  return true
}

if (!sendHello()) {
  helloTimer = setInterval(() => {
    if (sendHello() && helloTimer !== undefined) {
      clearInterval(helloTimer)
      helloTimer = undefined
    }
  }, 25)
}

// A standalone preview has no window-opencode bridge; mount after a short wait
// so the page still renders. When the bridge exists we are inside OpenCode
// Desktop and must wait for the real host:init snapshot instead.
fallbackTimer = setTimeout(() => {
  fallbackTimer = undefined
  if (!mounted && !hasHostBridge()) mount()
}, 600)
