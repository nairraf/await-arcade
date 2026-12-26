import { describe, expect, it } from "vitest"
import {
  ALLOWED_RPC_METHODS,
  MAX_CLIPBOARD_BYTES,
  MAX_STORAGE_KEYS,
  MAX_STORAGE_VALUE_BYTES,
  isPlainObject,
  isRpcMethod,
  isSafeExternalUrl,
  isValidClipboardText,
  isValidStorageKey,
  isValidStorageValue,
  sanitiseStorageSnapshot,
  utf8ByteLength,
} from "./protocol"

describe("bridge protocol", () => {
  it("exposes a unique allowlist of the 19 arcade RPC methods", () => {
    expect(ALLOWED_RPC_METHODS).toHaveLength(19)
    expect(new Set(ALLOWED_RPC_METHODS).size).toBe(ALLOWED_RPC_METHODS.length)
    for (const method of ALLOWED_RPC_METHODS) expect(isRpcMethod(method)).toBe(true)
    expect(isRpcMethod("seedBoard")).toBe(true)
    expect(isRpcMethod("seedStatus")).toBe(true)
    expect(isRpcMethod("status")).toBe(false)
    expect(isRpcMethod("deletePlayer")).toBe(false)
    expect(isRpcMethod(42)).toBe(false)
    expect(isRpcMethod(undefined)).toBe(false)
  })

  it("identifies plain objects only", () => {
    expect(isPlainObject({})).toBe(true)
    expect(isPlainObject(Object.create(null))).toBe(true)
    expect(isPlainObject({ a: 1 })).toBe(true)
    expect(isPlainObject([])).toBe(false)
    expect(isPlainObject(null)).toBe(false)
    expect(isPlainObject(new Date())).toBe(false)
    expect(isPlainObject(() => undefined)).toBe(false)
    expect(isPlainObject("object")).toBe(false)
  })

  it("accepts only safe https external URLs", () => {
    expect(isSafeExternalUrl("https://github.com/login/device")).toBe(true)
    expect(isSafeExternalUrl("https://example.com")).toBe(true)
    expect(isSafeExternalUrl("https://example.com:443/path?q=1&x=2#frag")).toBe(true)
    expect(isSafeExternalUrl("https://sub.example.co.uk/a/b-c_d")).toBe(true)

    expect(isSafeExternalUrl("http://github.com/login/device")).toBe(false)
    expect(isSafeExternalUrl("javascript:alert(1)")).toBe(false)
    expect(isSafeExternalUrl("file:///etc/passwd")).toBe(false)
    expect(isSafeExternalUrl("data:text/html,hi")).toBe(false)
    expect(isSafeExternalUrl("ftp://example.com/file")).toBe(false)
    expect(isSafeExternalUrl("https://example.com/a b")).toBe(false)
    expect(isSafeExternalUrl("https://example.com/a\nb")).toBe(false)
    expect(isSafeExternalUrl("https://example.com/\u0000")).toBe(false)
    expect(isSafeExternalUrl("https://user:pass@example.com/")).toBe(false)
    expect(isSafeExternalUrl("https://user@example.com")).toBe(false)
    expect(isSafeExternalUrl("https://")).toBe(false)
    expect(isSafeExternalUrl("https://.example.com")).toBe(false)
    expect(isSafeExternalUrl("https://example..com")).toBe(false)
    expect(isSafeExternalUrl(`https://example.com/${"a".repeat(2048)}`)).toBe(false)
    expect(isSafeExternalUrl(null)).toBe(false)
  })

  it("guards storage keys", () => {
    expect(isValidStorageKey("ui.theme")).toBe(true)
    expect(isValidStorageKey("best.brickstorm.classic")).toBe(true)
    expect(isValidStorageKey("k".repeat(128))).toBe(true)

    expect(isValidStorageKey("")).toBe(false)
    expect(isValidStorageKey("k".repeat(129))).toBe(false)
    expect(isValidStorageKey("__proto__")).toBe(false)
    expect(isValidStorageKey("constructor")).toBe(false)
    expect(isValidStorageKey("prototype")).toBe(false)
    expect(isValidStorageKey("ui.theme\n")).toBe(false)
    expect(isValidStorageKey(123)).toBe(false)
  })

  it("guards storage values and clipboard text by size", () => {
    expect(isValidStorageValue("")).toBe(true)
    expect(isValidStorageValue("x".repeat(MAX_STORAGE_VALUE_BYTES))).toBe(true)
    expect(isValidStorageValue("x".repeat(MAX_STORAGE_VALUE_BYTES + 1))).toBe(false)
    expect(isValidStorageValue("é".repeat(MAX_STORAGE_VALUE_BYTES / 2 + 1))).toBe(false)
    expect(isValidStorageValue(1)).toBe(false)

    expect(isValidClipboardText("ABCD-1234")).toBe(true)
    expect(isValidClipboardText("x".repeat(MAX_CLIPBOARD_BYTES))).toBe(true)
    expect(isValidClipboardText("x".repeat(MAX_CLIPBOARD_BYTES + 1))).toBe(false)
    expect(isValidClipboardText(null)).toBe(false)

    expect(utf8ByteLength("abc")).toBe(3)
    expect(utf8ByteLength("é")).toBe(2)
    expect(utf8ByteLength("😀")).toBe(4)
  })

  it("sanitises persisted storage snapshots and enforces the key cap", () => {
    const raw: Record<string, unknown> = {
      "ui.theme": JSON.stringify("dark"),
      "audio.muted": "true",
      __proto__: "nope",
      empty: 1,
      huge: "x".repeat(MAX_STORAGE_VALUE_BYTES + 1),
    }
    Object.defineProperty(raw, "__proto__", { value: "nope", enumerable: true })
    const clean = sanitiseStorageSnapshot(raw)
    expect(clean).toEqual({
      "ui.theme": JSON.stringify("dark"),
      "audio.muted": "true",
    })

    const many: Record<string, string> = {}
    for (let index = 0; index < MAX_STORAGE_KEYS + 20; index += 1) many[`key.${index}`] = "1"
    expect(Object.keys(sanitiseStorageSnapshot(many))).toHaveLength(MAX_STORAGE_KEYS)
    expect(sanitiseStorageSnapshot(null)).toEqual({})
    expect(sanitiseStorageSnapshot([])).toEqual({})
  })
})
