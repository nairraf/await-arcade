// The Psychoscript typecheck runs without DOM globals, while the shared
// contract file declares DOM-based game views. Only the attention event type
// crosses into the window half, so declare that slice here.
export interface AgentAttentionEvent {
  readonly reason: "reply" | "prompt"
}
