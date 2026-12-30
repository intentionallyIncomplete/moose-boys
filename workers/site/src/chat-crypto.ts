import {
  BLIND_INDEX_SEPARATOR,
  MESSAGE_PAYLOAD_VERSION,
  TOKEN_MAX_LENGTH,
  TOKEN_MAX_PER_MESSAGE
} from "@moose-boys/shared";
import {
  base64ToBytes,
  bytesToBase64,
  parseSecretBytes,
  randomBytes,
  utf8
} from "./crypto/encoding";

/**
 * Chat encryption-at-rest primitives (ARD §4.2, §5.5). Runs only in the RoomDO.
 * The root Worker Secret is never used directly as an encryption key.
 */

export interface DerivedKeys {
  wrapKey: CryptoKey;
  searchKey: CryptoKey;
}

const ZERO_SALT = new Uint8Array(0);

export async function deriveKeys(masterKey: string): Promise<DerivedKeys> {
  const root = parseSecretBytes(masterKey);
  if (!root) throw new Error("CHAT_MASTER_KEY must be 32 random bytes (base64 or hex)");
  const hkdf = await crypto.subtle.importKey("raw", root as BufferSource, "HKDF", false, [
    "deriveKey",
    "deriveBits"
  ]);
  const wrapKey = await crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: ZERO_SALT, info: utf8("chat:wrap:v1") },
    hkdf,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"]
  );
  const searchBits = await crypto.subtle.deriveBits(
    { name: "HKDF", hash: "SHA-256", salt: ZERO_SALT, info: utf8("chat:search:v1") },
    hkdf,
    256
  );
  const searchKey = await crypto.subtle.importKey(
    "raw",
    searchBits,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  return { wrapKey, searchKey };
}

export function generateDek(): Uint8Array {
  return randomBytes(32);
}

export interface WrappedDek {
  wrappedDek: string;
  wrapIv: string;
}

export async function wrapDek(
  wrapKey: CryptoKey,
  dek: Uint8Array,
  roomId: string
): Promise<WrappedDek> {
  const iv = randomBytes(12);
  const wrapped = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv: iv as BufferSource, additionalData: utf8(roomId) },
    wrapKey,
    dek as BufferSource
  );
  return { wrappedDek: bytesToBase64(new Uint8Array(wrapped)), wrapIv: bytesToBase64(iv) };
}

export async function unwrapDek(
  wrapKey: CryptoKey,
  wrappedDek: string,
  wrapIv: string,
  roomId: string
): Promise<Uint8Array> {
  const iv = base64ToBytes(wrapIv);
  const wrapped = base64ToBytes(wrappedDek);
  if (!iv || !wrapped) throw new Error("Invalid wrapped room key");
  const dek = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: iv as BufferSource, additionalData: utf8(roomId) },
    wrapKey,
    wrapped as BufferSource
  );
  return new Uint8Array(dek);
}

export interface EncryptedMessage {
  iv: Uint8Array;
  ciphertext: Uint8Array;
}

function messageAad(roomId: string, messageId: string, senderId: string): Uint8Array {
  return utf8(`${roomId}:${messageId}:${senderId}`);
}

export async function encryptMessage(
  dek: Uint8Array,
  roomId: string,
  messageId: string,
  senderId: string,
  text: string
): Promise<EncryptedMessage> {
  const dekKey = await crypto.subtle.importKey(
    "raw",
    dek as BufferSource,
    { name: "AES-GCM" },
    false,
    ["encrypt", "decrypt"]
  );
  const payload = utf8(JSON.stringify({ v: MESSAGE_PAYLOAD_VERSION, text }));
  const iv = randomBytes(12);
  const ciphertext = await crypto.subtle.encrypt(
    {
      name: "AES-GCM",
      iv: iv as BufferSource,
      additionalData: messageAad(roomId, messageId, senderId)
    },
    dekKey,
    payload as BufferSource
  );
  return { iv, ciphertext: new Uint8Array(ciphertext) };
}

export async function decryptMessage(
  dek: Uint8Array,
  roomId: string,
  messageId: string,
  senderId: string,
  iv: Uint8Array,
  ciphertext: Uint8Array
): Promise<string> {
  const dekKey = await crypto.subtle.importKey(
    "raw",
    dek as BufferSource,
    { name: "AES-GCM" },
    false,
    ["encrypt", "decrypt"]
  );
  const plaintext = await crypto.subtle.decrypt(
    {
      name: "AES-GCM",
      iv: iv as BufferSource,
      additionalData: messageAad(roomId, messageId, senderId)
    },
    dekKey,
    ciphertext as BufferSource
  );
  const parsed = JSON.parse(new TextDecoder().decode(plaintext)) as { v?: unknown; text?: unknown };
  if (parsed.v !== MESSAGE_PAYLOAD_VERSION || typeof parsed.text !== "string") {
    throw new Error("Malformed message payload");
  }
  return parsed.text;
}

/** Shared tokenizer for both index and query paths: NFKC → lowercase → split on non-alphanumeric. */
export function tokenize(text: string): string[] {
  const normalized = text.normalize("NFKC").toLowerCase();
  const tokens: string[] = [];
  const seen = new Set<string>();
  for (const part of normalized.split(/[^\p{L}\p{N}]+/u)) {
    if (!part) continue;
    if (part.length > TOKEN_MAX_LENGTH) continue;
    if (seen.has(part)) continue;
    seen.add(part);
    tokens.push(part);
    if (tokens.length >= TOKEN_MAX_PER_MESSAGE) break;
  }
  return tokens;
}

export async function blindIndexToken(
  searchKey: CryptoKey,
  roomId: string,
  token: string
): Promise<Uint8Array> {
  const roomBytes = utf8(roomId);
  const tokenBytes = utf8(token);
  const input = new Uint8Array(roomBytes.length + 1 + tokenBytes.length);
  input.set(roomBytes, 0);
  input[roomBytes.length] = BLIND_INDEX_SEPARATOR;
  input.set(tokenBytes, roomBytes.length + 1);
  const digest = await crypto.subtle.sign("HMAC", searchKey, input as BufferSource);
  return new Uint8Array(digest);
}

export async function blindIndexTokens(
  searchKey: CryptoKey,
  roomId: string,
  tokens: string[]
): Promise<Uint8Array[]> {
  return Promise.all(tokens.map((token) => blindIndexToken(searchKey, roomId, token)));
}
