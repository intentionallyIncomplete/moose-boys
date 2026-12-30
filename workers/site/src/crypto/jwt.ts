import type { SessionClaims } from "@moose-boys/shared";
import {
  base64UrlEncodeString,
  base64UrlToBytes,
  bytesToBase64Url,
  constantTimeEqual,
  parseSecretBytes,
  utf8
} from "./encoding";

/** HS256 JWT for session cookies. Rejects anything that is not exactly alg=HS256. */

export async function signSessionJwt(claims: SessionClaims, secret: string): Promise<string> {
  const key = parseSecretBytes(secret);
  if (!key) throw new Error("SESSION_SECRET must be 32 random bytes (base64 or hex)");
  const header = base64UrlEncodeString(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const payload = base64UrlEncodeString(JSON.stringify(claims));
  const signingInput = `${header}.${payload}`;
  const sig = await crypto.subtle.sign("HMAC", await hmacKey(key), utf8(signingInput));
  return `${signingInput}.${bytesToBase64Url(new Uint8Array(sig))}`;
}

export async function verifySessionJwt(
  token: string,
  secret: string,
  now: number = Date.now()
): Promise<SessionClaims | null> {
  const key = parseSecretBytes(secret);
  if (!key) throw new Error("SESSION_SECRET must be 32 random bytes (base64 or hex)");
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [headerPart, payloadPart, sigPart] = parts as [string, string, string];
  const headerBytes = base64UrlToBytes(headerPart);
  const payloadBytes = base64UrlToBytes(payloadPart);
  const sigBytes = base64UrlToBytes(sigPart);
  if (!headerBytes || !payloadBytes || !sigBytes) return null;

  let header: { alg?: unknown; typ?: unknown };
  try {
    header = JSON.parse(new TextDecoder().decode(headerBytes)) as { alg?: unknown; typ?: unknown };
  } catch {
    return null;
  }
  if (header.alg !== "HS256") return null;

  const expected = new Uint8Array(
    await crypto.subtle.sign("HMAC", await hmacKey(key), utf8(`${headerPart}.${payloadPart}`))
  );
  if (!constantTimeEqual(expected, sigBytes)) return null;

  let claims: SessionClaims;
  try {
    claims = JSON.parse(new TextDecoder().decode(payloadBytes)) as SessionClaims;
  } catch {
    return null;
  }
  if (
    typeof claims.sub !== "number" ||
    typeof claims.username !== "string" ||
    typeof claims.jti !== "string" ||
    typeof claims.iat !== "number" ||
    typeof claims.exp !== "number"
  ) {
    return null;
  }
  if (claims.exp * 1000 <= now) return null;
  if (claims.iat * 1000 > now + 60_000) return null;
  return claims;
}

async function hmacKey(bytes: Uint8Array): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    "raw",
    bytes as BufferSource,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
}
