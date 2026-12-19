import { describe, expect, it } from "vitest"
import { createAttentionTracker, type SessionSnapshot } from "./attention"

function session(
  overrides: Partial<SessionSnapshot> & Pick<SessionSnapshot, "id" | "serverId" | "busy">,
): SessionSnapshot {
  return { ...overrides }
}

const ROUTED = session({ id: "session-1", serverId: "local", busy: true, status: "busy" })
const IDLE = session({ id: "session-1", serverId: "local", busy: false, status: "idle" })

describe("attention tracker", () => {
  it("emits a reply when the routed session goes busy -> idle", () => {
    const tracker = createAttentionTracker()
    tracker.syncRouted({ ...ROUTED })
    expect(tracker.onSessionChanged({ ...IDLE })).toEqual({ reason: "reply" })
    expect(tracker.onSessionChanged({ ...IDLE })).toBeNull()
  })

  it("emits a prompt for waiting-permission and waiting-question", () => {
    const permission = createAttentionTracker()
    permission.syncRouted({ ...ROUTED })
    expect(
      permission.onSessionChanged({ ...ROUTED, status: "waiting-permission" }),
    ).toEqual({ reason: "prompt" })

    const question = createAttentionTracker()
    question.syncRouted({ ...ROUTED })
    expect(
      question.onSessionChanged({ ...ROUTED, status: "waiting-question" }),
    ).toEqual({ reason: "prompt" })
  })

  it("does not double-fire while a prompt is still waiting", () => {
    const tracker = createAttentionTracker()
    tracker.syncRouted({ ...ROUTED })
    expect(
      tracker.onSessionChanged({ ...ROUTED, busy: true, status: "waiting-permission" }),
    ).toEqual({ reason: "prompt" })
    expect(
      tracker.onSessionChanged({ ...ROUTED, busy: true, status: "waiting-permission" }),
    ).toBeNull()
    expect(
      tracker.onSessionChanged({ ...ROUTED, busy: true, status: "waiting-question" }),
    ).toBeNull()
  })

  it("emits prompt then reply across waiting-permission -> busy -> idle", () => {
    const tracker = createAttentionTracker()
    tracker.syncRouted({ ...ROUTED })
    expect(
      tracker.onSessionChanged({ ...ROUTED, busy: true, status: "waiting-permission" }),
    ).toEqual({ reason: "prompt" })
    expect(tracker.onSessionChanged({ ...ROUTED, busy: true, status: "busy" })).toBeNull()
    expect(tracker.onSessionChanged({ ...IDLE })).toEqual({ reason: "reply" })
  })

  it("resets the baseline on tab switch without emitting", () => {
    const tracker = createAttentionTracker()
    tracker.syncRouted({ ...ROUTED })

    const otherIdle = session({ id: "session-2", serverId: "local", busy: false, status: "idle" })
    tracker.syncRouted(otherIdle)
    expect(tracker.onSessionChanged(otherIdle)).toBeNull()

    const otherBusy = session({ id: "session-2", serverId: "local", busy: true, status: "busy" })
    expect(tracker.onSessionChanged(otherBusy)).toBeNull()
    expect(
      tracker.onSessionChanged({ ...otherBusy, busy: false, status: "idle" }),
    ).toEqual({ reason: "reply" })
  })

  it("ignores events for non-routed sessions", () => {
    const tracker = createAttentionTracker()
    tracker.syncRouted({ ...ROUTED })

    const unroutedBusy = session({ id: "other", serverId: "local", busy: true, status: "busy" })
    const unroutedIdle = session({ id: "other", serverId: "local", busy: false, status: "idle" })
    expect(tracker.onSessionChanged(unroutedBusy)).toBeNull()
    expect(tracker.onSessionChanged(unroutedIdle)).toBeNull()

    // The routed baseline is still intact.
    expect(tracker.onSessionChanged({ ...IDLE })).toEqual({ reason: "reply" })
  })

  it("clears state when no session is routed", () => {
    const tracker = createAttentionTracker()
    tracker.syncRouted({ ...ROUTED })
    tracker.syncRouted(null)
    expect(tracker.onSessionChanged({ ...IDLE })).toBeNull()
    tracker.syncRouted({ ...ROUTED })
    expect(tracker.onSessionChanged({ ...IDLE })).toEqual({ reason: "reply" })
  })
})
