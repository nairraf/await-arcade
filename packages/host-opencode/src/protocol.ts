import type { AgentAttentionEvent } from "@await-arcade/contract"

/**
 * Shared bridge protocol between the OpenCode window half and the embedded
 * arcade page. This module stays plain ES2021 with zero DOM or Node globals so
 * it compiles for both the Psychoscript window half and the browser embed.
 */

export const ALLOWED_RPC_METHODS = [
  "start",
  "submit",
  "best",
  "board",
  "playerBest",
  "daily",
  "dailyStart",
  "dailyBoard",
  "ghost",
  "seedBoard",
  "seedStatus",
  "profile",
  "authStatus",
  "authStart",
  "authPoll",
  "authSignOut",
  "deleteAccount",
  "updateName",
  "nameAvailable",
] as const

export type RpcMethod = (typeof ALLOWED_RPC_METHODS)[number]

export const MAX_STORAGE_KEYS = 500
export const MAX_STORAGE_VALUE_BYTES = 65536
export const MAX_CLIPBOARD_BYTES = 4096
export const MAX_EXTERNAL_URL_LENGTH = 2048

export type EmbedToHostMessage =
  | { readonly type: "embed:hello" }
  | { readonly type: "embed:heartbeat" }
  | {
      readonly type: "rpc:req"
      readonly id: number
      readonly method: RpcMethod
      readonly input: Record<string, unknown>
    }
  | { readonly type: "storage:set"; readonly key: string; readonly value: string }
  | { readonly type: "storage:remove"; readonly key: string }
  | { readonly type: "system:openExternal"; readonly url: string }
  | { readonly type: "system:copyText"; readonly text: string }

export type HostToEmbedMessage =
  | { readonly type: "host:init"; readonly storage: Record<string, string> }
  | { readonly type: "rpc:res"; readonly id: number; readonly ok: true; readonly result: unknown }
  | { readonly type: "rpc:res"; readonly id: number; readonly ok: false; readonly error: string }
  | { readonly type: "attention"; readonly event: AgentAttentionEvent }

const RPC_METHOD_SET: ReadonlySet<string> = new Set(ALLOWED_RPC_METHODS)

const RESERVED_STORAGE_KEYS: ReadonlySet<string> = new Set(["__proto__", "constructor", "prototype"])

// Host + optional port + optional path. No scheme other than https, no
// whitespace or control characters, no credentials before the first slash.
const SAFE_EXTERNAL_URL = /^https:\/\/[A-Za-z0-9.-]+(?::\d{1,5})?(?:\/[^\s]*)?$/
const CONTROL_OR_WHITESPACE = /[\u0000-\u0020\u007f-\u009f]/

export function isRpcMethod(value: unknown): value is RpcMethod {
  return typeof value === "string" && RPC_METHOD_SET.has(value)
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

export function isSafeExternalUrl(value: unknown): value is string {
  if (typeof value !== "string") return false
  if (value.length === 0 || value.length > MAX_EXTERNAL_URL_LENGTH) return false
  if (CONTROL_OR_WHITESPACE.test(value)) return false
  if (!SAFE_EXTERNAL_URL.test(value)) return false
  const authority = value.slice("https://".length).split("/", 1)[0] ?? ""
  if (!authority || authority.includes("@")) return false
  if (authority.startsWith(".") || authority.includes("..")) return false
  return true
}

export function isValidStorageKey(value: unknown): value is string {
  if (typeof value !== "string") return false
  if (value.length === 0 || value.length > 128) return false
  if (RESERVED_STORAGE_KEYS.has(value)) return false
  if (CONTROL_OR_WHITESPACE.test(value)) return false
  return true
}

export function utf8ByteLength(value: string): number {
  let bytes = 0
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index)
    if (code < 0x80) {
      bytes += 1
    } else if (code < 0x800) {
      bytes += 2
    } else if (code >= 0xd800 && code <= 0xdbff && index + 1 < value.length) {
      const next = value.charCodeAt(index + 1)
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4
        index += 1
      } else {
        bytes += 3
      }
    } else {
      bytes += 3
    }
  }
  return bytes
}

export function isValidStorageValue(value: unknown): value is string {
  return typeof value === "string" && utf8ByteLength(value) <= MAX_STORAGE_VALUE_BYTES
}

export function isValidClipboardText(value: unknown): value is string {
  return typeof value === "string" && value.length <= MAX_CLIPBOARD_BYTES
}

/** Filter a persisted store snapshot down to well-formed storage entries. */
export function sanitiseStorageSnapshot(value: unknown): Record<string, string> {
  const clean: Record<string, string> = {}
  if (!isPlainObject(value)) return clean
  let count = 0
  for (const [key, entry] of Object.entries(value)) {
    if (count >= MAX_STORAGE_KEYS) break
    if (!isValidStorageKey(key) || !isValidStorageValue(entry)) continue
    clean[key] = entry
    count += 1
  }
  return clean
}
