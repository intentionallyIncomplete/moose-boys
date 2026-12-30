import { describe, expect, it } from "vitest";
import {
  blindIndexTokens,
  decryptMessage,
  deriveKeys,
  encryptMessage,
  generateDek,
  tokenize,
  unwrapDek,
  wrapDek
} from "../src/chat-crypto";

const MASTER = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
const ROOM = "r-test";
const MSG = "4c1d5c7e-1111-4222-8333-944455556666";
const SENDER = "7";

async function freshDek(): Promise<Uint8Array> {
  return generateDek();
}

describe("ARD §9 — chat crypto", () => {
  it("rejects a missing or short CHAT_MASTER_KEY", async () => {
    await expect(deriveKeys("")).rejects.toThrow();
    await expect(deriveKeys("abcd")).rejects.toThrow();
    await expect(deriveKeys(btoa("short"))).rejects.toThrow();
  });

  it("round-trip: ciphertext does not contain the plaintext", async () => {
    const dek = await freshDek();
    const text = "attack at dawn — secret phrase";
    const enc = await encryptMessage(dek, ROOM, MSG, SENDER, text);
    const haystack = new TextDecoder().decode(enc.ciphertext);
    expect(haystack).not.toContain("attack at dawn");
    expect(new TextDecoder().decode(enc.iv)).not.toContain("attack");
    const dec = await decryptMessage(dek, ROOM, MSG, SENDER, enc.iv, enc.ciphertext);
    expect(dec).toBe(text);
  });

  it("AAD binding: changing room, message or sender id fails authentication", async () => {
    const dek = await freshDek();
    const enc = await encryptMessage(dek, ROOM, MSG, SENDER, "bound");
    await expect(
      decryptMessage(dek, "other-room", MSG, SENDER, enc.iv, enc.ciphertext)
    ).rejects.toThrow();
    await expect(
      decryptMessage(
        dek,
        ROOM,
        "4c1d5c7e-9999-4222-8333-944455556666",
        SENDER,
        enc.iv,
        enc.ciphertext
      )
    ).rejects.toThrow();
    await expect(decryptMessage(dek, ROOM, MSG, "8", enc.iv, enc.ciphertext)).rejects.toThrow();
  });

  it("IV uniqueness: 200 encrypts never repeat a 12-byte IV", async () => {
    const dek = await freshDek();
    const seen = new Set<string>();
    for (let i = 0; i < 200; i++) {
      const enc = await encryptMessage(dek, ROOM, crypto.randomUUID(), SENDER, "same text");
      expect(enc.iv.byteLength).toBe(12);
      const key = Array.from(enc.iv).join(",");
      expect(seen.has(key)).toBe(false);
      seen.add(key);
    }
  });

  it("key wrapping round-trips with room AAD; wrong room AAD fails", async () => {
    const { wrapKey } = await deriveKeys(MASTER);
    const dek = await freshDek();
    const wrapped = await wrapDek(wrapKey, dek, ROOM);
    const unwrapped = await unwrapDek(wrapKey, wrapped.wrappedDek, wrapped.wrapIv, ROOM);
    expect(Array.from(unwrapped)).toEqual(Array.from(dek));
    await expect(
      unwrapDek(wrapKey, wrapped.wrappedDek, wrapped.wrapIv, "other-room")
    ).rejects.toThrow();
  });

  it("key rotation path: re-wrapping the same DEK keeps old messages decryptable", async () => {
    const { wrapKey } = await deriveKeys(MASTER);
    const dek = await freshDek();
    const enc = await encryptMessage(dek, ROOM, MSG, SENDER, "before rotation");
    const wrappedV1 = await wrapDek(wrapKey, dek, ROOM);
    // Simulate a key_version bump: unwrap with current wrap key, re-wrap again (what rotation does).
    const rotated = await unwrapDek(wrapKey, wrappedV1.wrappedDek, wrappedV1.wrapIv, ROOM);
    const wrappedV2 = await wrapDek(wrapKey, rotated, ROOM);
    const dek2 = await unwrapDek(wrapKey, wrappedV2.wrappedDek, wrappedV2.wrapIv, ROOM);
    const dec = await decryptMessage(dek2, ROOM, MSG, SENDER, enc.iv, enc.ciphertext);
    expect(dec).toBe("before rotation");
  });

  it("tokenizer: NFKC, lowercase, punctuation split, dedupe, caps", () => {
    expect(tokenize("Hello, WORLD! café")).toEqual(["hello", "world", "café"]);
    expect(tokenize("a a A aa")).toEqual(["a", "aa"]);
    expect(tokenize("   !!! ...   ")).toEqual([]);
    expect(tokenize("x".repeat(41))).toEqual([]);
    const many = Array.from({ length: 250 }, (_, i) => `t${i}`).join(" ");
    expect(tokenize(many).length).toBe(200);
  });

  it("blind index: deterministic per room, distinct across rooms, and not the raw token", async () => {
    const { searchKey } = await deriveKeys(MASTER);
    const [a1, a2, b1] = await Promise.all([
      blindIndexTokens(searchKey, ROOM, ["hello"]),
      blindIndexTokens(searchKey, ROOM, ["hello"]),
      blindIndexTokens(searchKey, "other-room", ["hello"])
    ]);
    expect(Array.from(a1[0]!)).toEqual(Array.from(a2[0]!));
    expect(Array.from(a1[0]!)).not.toEqual(Array.from(b1[0]!));
    expect(a1[0]!.byteLength).toBe(32);
    expect(new TextDecoder().decode(a1[0]!)).not.toContain("hello");
  });
});
