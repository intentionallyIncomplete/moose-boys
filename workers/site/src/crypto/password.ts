import { PBKDF2_ITERATIONS, PASSWORD_SALT_BYTES } from "@moose-boys/shared";
import { base64ToBytes, bytesToBase64, constantTimeEqual, randomBytes, utf8 } from "./encoding";

export interface PasswordHash {
  hash: string;
  salt: string;
  iterations: number;
}

/**
 * Workers WebCrypto rejects PBKDF2 iteration counts above 100,000
 * ("iteration counts above 100000 are not supported"), so a 600,000-iteration
 * PBKDF2-HMAC-SHA256 is implemented as chained 100,000-iteration passes over the
 * previous output (each round uses salt || roundByte). iterations <= 100,000 is a
 * single standard PBKDF2 call.
 */
const MAX_ITERATIONS_PER_CALL = 100_000;

export async function hashPassword(
  password: string,
  iterations: number = PBKDF2_ITERATIONS
): Promise<PasswordHash> {
  const salt = randomBytes(PASSWORD_SALT_BYTES);
  const bits = await deriveBits(password, salt, iterations);
  return { hash: bytesToBase64(bits), salt: bytesToBase64(salt), iterations };
}

export async function verifyPassword(
  password: string,
  expectedHash: string,
  saltBase64: string,
  iterations: number
): Promise<boolean> {
  const salt = base64ToBytes(saltBase64);
  if (!salt) return false;
  const bits = await deriveBits(password, salt, iterations);
  const expected = base64ToBytes(expectedHash);
  if (!expected) return false;
  return constantTimeEqual(bits, expected);
}

async function deriveBits(
  password: string,
  salt: Uint8Array,
  iterations: number
): Promise<Uint8Array> {
  const rounds = Math.max(1, Math.ceil(iterations / MAX_ITERATIONS_PER_CALL));
  let passwordBytes: Uint8Array = utf8(password);
  let saltBytes: Uint8Array = salt;
  let derived = new Uint8Array(0);
  for (let round = 0; round < rounds; round++) {
    const roundIterations = Math.min(
      MAX_ITERATIONS_PER_CALL,
      iterations - round * MAX_ITERATIONS_PER_CALL
    );
    const keyMaterial = await crypto.subtle.importKey(
      "raw",
      passwordBytes as BufferSource,
      "PBKDF2",
      false,
      ["deriveBits"]
    );
    const bits = await crypto.subtle.deriveBits(
      {
        name: "PBKDF2",
        hash: "SHA-256",
        salt: saltBytes as BufferSource,
        iterations: roundIterations
      },
      keyMaterial,
      256
    );
    derived = new Uint8Array(bits);
    if (round + 1 < rounds) {
      passwordBytes = derived;
      const nextSalt = new Uint8Array(salt.length + 1);
      nextSalt.set(salt, 0);
      nextSalt[salt.length] = round + 1;
      saltBytes = nextSalt;
    }
  }
  return derived;
}
