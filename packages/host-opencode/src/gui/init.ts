import plugin from "@opencode/plugin"
import ui from "@opencode/ui"
import { apiId, commandId, displayName, pluginId } from "../profile.js"
import { MAX_STORAGE_KEYS, sanitiseStorageSnapshot, type HostToEmbedMessage } from "../protocol"
import { createAttentionTracker, type SessionSnapshot } from "./attention"
import { createBridgeHandler } from "./bridge"
import embedHtml from "./embed-html.js"

const PANEL_ID = "main"

function toSnapshot(session: Session | null | undefined): SessionSnapshot | null {
  if (!session) return null
  return {
    id: session.id,
    serverId: session.serverId,
    busy: session.busy,
    status: session.status,
  }
}

export default plugin.defineWindow((ctx) => {
  const Layout = ctx.GetService("Layout")
  const Sessions = ctx.GetService("Sessions")
  const Server = ctx.GetService("Server")
  const Embeds = ctx.GetService("Embeds")
  const Store = ctx.GetService("Store")
  const System = ctx.GetService("System")

  const storageStore = Store.Value<Record<string, string>>("storage", {})

  const storageSnapshot = (): Record<string, string> => sanitiseStorageSnapshot(storageStore.Get())

  const storageSet = (key: string, value: string): void => {
    const current = storageSnapshot()
    if (!Object.prototype.hasOwnProperty.call(current, key) && Object.keys(current).length >= MAX_STORAGE_KEYS) {
      return
    }
    storageStore.Set({ ...current, [key]: value })
  }

  const storageRemove = (key: string): void => {
    const current = storageSnapshot()
    if (!Object.prototype.hasOwnProperty.call(current, key)) return
    const next: Record<string, string> = {}
    for (const [entryKey, entryValue] of Object.entries(current)) {
      if (entryKey !== key) next[entryKey] = entryValue
    }
    storageStore.Set(next)
  }

  let embedId: string | null = null
  let creating = false
  let createError: string | null = null
  let disposed = false
  const changed = ctx.CreateSignal()

  const sendInit = (id: string): void => {
    Embeds.PostMessage(id, { type: "host:init", storage: storageSnapshot() })
  }

  const ensureEmbed = (): void => {
    if (disposed || embedId || creating || !Embeds.Available()) return
    creating = true
    createError = null
    task.spawn(async () => {
      try {
        const id = await Embeds.CreateAsync({
          html: embedHtml,
          title: displayName,
          backgroundColor: "bg-base",
        })
        if (disposed) {
          Embeds.Close(id)
          return
        }
        embedId = id
        creating = false
        sendInit(id)
        changed.Fire()
      } catch (error) {
        creating = false
        createError = error instanceof Error ? error.message : String(error)
        changed.Fire()
      }
    })
  }

  const recreateEmbed = (): void => {
    if (embedId) {
      Embeds.Close(embedId)
      embedId = null
    }
    createError = null
    ensureEmbed()
    changed.Fire()
  }

  Embeds.Changed.Connect((id) => {
    if (id !== embedId) return
    const state = Embeds.State(id)
    if (state.status === "ready") sendInit(id)
    changed.Fire()
  })

  let bridge: { id: string; handler: ReturnType<typeof createBridgeHandler> } | undefined

  const bridgeFor = (id: string): ReturnType<typeof createBridgeHandler> => {
    if (bridge?.id === id) return bridge.handler
    const handler = createBridgeHandler({
      apiId,
      rpc: (rpcId, method, input, options) => Server.RpcAsync(rpcId, method, input, options),
      storage: {
        snapshot: storageSnapshot,
        set: storageSet,
        remove: storageRemove,
      },
      openExternal: (url) => {
        System.OpenExternal(url)
      },
      copyText: (text) => {
        System.CopyText(text)
      },
      send: (message: HostToEmbedMessage): void => {
        if (disposed || embedId !== id) return
        Embeds.PostMessage(id, message)
      },
    })
    bridge = { id, handler }
    return handler
  }

  Embeds.Message.Connect((id, payload) => {
    if (id !== embedId) return
    const handler = bridgeFor(id)
    task.spawn(async () => {
      await handler(payload)
    })
  })

  ctx.Disposing.Connect(() => {
    disposed = true
    if (embedId) {
      Embeds.Close(embedId)
      embedId = null
    }
  })

  let titlebar: Contribution | null = null

  const toggle = (): void => {
    if (!Sessions.Routed()) return
    if (Layout.PanelState(PANEL_ID) === "visible") {
      Layout.HidePanel(PANEL_ID)
    } else {
      Layout.OpenPanel(PANEL_ID)
    }
    titlebar?.Refresh()
  }

  ctx.AddPanel({
    id: PANEL_ID,
    title: displayName,
    description: "A tiny deterministic arcade for the wait.",
    icon: "status",
    pane: "side",
    wide: true,
    launcher: true,
    mobile: { title: displayName, order: 46, kind: "menu", icon: "status", cached: true },
    list: () => [
      {
        instance: PANEL_ID,
        title: displayName,
        pinned: true,
        draggable: false,
        icon: "status",
      },
    ],
    render: (view) => {
      // Register the script signal read so a fire redraws the panel; the host
      // memoizes the whole surface render on its dependencies.
      changed.Version()

      const avail = Embeds.Available()
      if (avail && !embedId && !creating && !createError) {
        task.defer(() => ensureEmbed())
      }
      const state = embedId ? Embeds.State(embedId) : null
      const status = !avail ? "unavailable" : createError ? "create-error" : state ? state.status : "loading"

      // Keep a plain `ui.col` as the panel root so the body always fills the
      // panel, and put the native embed inside a full-height stack cell.
      if (embedId && (status === "ready" || status === "loading")) {
        return ui.col(
          { key: "arcade-panel-root", w: "full", h: "full", grow: 1, minH: 0, fill: "bg-base" },
          [
            ui.embed({
              key: "arcade-embed",
              embed: embedId,
              w: "full",
              h: "full",
              grow: 1,
              minH: 0,
              label: displayName,
            }),
          ],
        )
      }
      if (status === "unavailable") {
        return ui.col({ key: "arcade-panel-root", center: true, gap: 8, pad: 24, grow: 1, w: "full", h: "full" }, [
          ui.text(
            "Await Arcade requires OpenCode Desktop's embedded web engine, which is unavailable on this build.",
            {
              color: "text-weak",
              size: 13,
              textAlign: "center",
              wrap: true,
            },
          ),
        ])
      }
      if (status === "loading") {
        return ui.col({ key: "arcade-panel-root", center: true, gap: 8, pad: 24, grow: 1, w: "full", h: "full" }, [
          ui.text("Loading Await Arcade…", {
            color: "text-weak",
            size: 13,
            textAlign: "center",
          }),
        ])
      }
      const message = createError ?? state?.error ?? "Arcade view disconnected."
      return ui.col({ key: "arcade-panel-root", center: true, gap: 10, pad: 24, grow: 1, w: "full", h: "full" }, [
        ui.text(message, { color: "text-weak", size: 13, textAlign: "center", wrap: true }),
        ui.button({
          text: "Reload Arcade",
          variant: "primary",
          onPress: view.Handler(() => {
            recreateEmbed()
          }),
        }),
      ])
    },
  })

  ctx.AddCommand({
    id: commandId,
    title: displayName,
    description: `Open ${displayName}`,
    keywords: "arcade game brickstorm light cycles mergegrid mineflag lockstep codebreaker nonogram tilechain router crates",
    group: displayName,
    section: "navigation",
    requiresSession: true,
    enabled: () => Sessions.Routed() !== null,
    run: toggle,
  })

  titlebar = ctx.AddTitlebarItem({
    id: pluginId,
    show: () =>
      Sessions.Routed()
        ? {
            label: displayName,
            icon: "status",
            pressed: Layout.PanelState(PANEL_ID) === "visible",
          }
        : null,
    run: toggle,
  })

  const attention = createAttentionTracker()
  attention.syncRouted(toSnapshot(Sessions.Routed()))

  Sessions.RoutedChanged.Connect((session) => {
    attention.syncRouted(toSnapshot(session))
    titlebar?.Refresh()
  })

  Sessions.Changed.Connect((session) => {
    const snapshot = toSnapshot(session)
    if (!snapshot) return
    const event = attention.onSessionChanged(snapshot)
    if (event && embedId) {
      Embeds.PostMessage(embedId, { type: "attention", event })
    }
  })
})
