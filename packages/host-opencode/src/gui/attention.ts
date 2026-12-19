import type { AgentAttentionEvent } from "@await-arcade/contract"

export type SessionAttentionStatus =
  | "idle"
  | "busy"
  | "waiting-permission"
  | "waiting-question"
  | "error"
  | undefined

export interface SessionSnapshot {
  readonly id: string
  readonly serverId: string
  readonly busy: boolean
  readonly status?: SessionAttentionStatus
}

export interface AttentionTracker {
  /** Reset the baseline to the routed session without emitting anything. */
  syncRouted(session: SessionSnapshot | null | undefined): void
  /** Evaluate a session change, emitting only for the routed session. */
  onSessionChanged(session: SessionSnapshot): AgentAttentionEvent | null
}

function isWaitingStatus(status: SessionAttentionStatus): boolean {
  return status === "waiting-permission" || status === "waiting-question"
}

function sessionKey(session: SessionSnapshot): string {
  return `${session.serverId}\n${session.id}`
}

export function createAttentionTracker(): AttentionTracker {
  let lastKey: string | undefined
  let lastBusy = false
  let lastStatus: SessionAttentionStatus

  return {
    syncRouted(session) {
      if (!session) {
        lastKey = undefined
        lastBusy = false
        lastStatus = undefined
        return
      }
      lastKey = sessionKey(session)
      lastBusy = session.busy
      lastStatus = session.status
    },

    onSessionChanged(session) {
      const key = sessionKey(session)
      if (key !== lastKey) return null

      const isWaiting = isWaitingStatus(session.status)
      const wasWaiting = isWaitingStatus(lastStatus)

      let event: AgentAttentionEvent | null = null
      if (isWaiting && !wasWaiting) {
        event = { reason: "prompt" }
      } else if (lastBusy && !session.busy && !isWaiting) {
        event = { reason: "reply" }
      }

      lastBusy = session.busy
      lastStatus = session.status
      return event
    },
  }
}
