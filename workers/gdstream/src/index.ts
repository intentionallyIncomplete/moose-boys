import { COOKIE_NAME, DRIVE_ID_RE } from "@moose-boys/shared";

export interface Env {
  DB: D1Database;
  SITE_ORIGIN: string;
  SESSION_SECRET: string;
}

interface SessionClaims {
  sub: number;
  username: string;
  jti: string;
  iat: number;
  exp: number;
}

const UPSTREAM = "https://drive.usercontent.google.com/download";

/**
 * Google Drive media proxy: GET|HEAD /gdstream/:id
 * Requires a valid site session (same SESSION_SECRET + D1 sessions.jti lookup as the
 * site Worker) AND that the Drive id is in a playlist of a room the user belongs to.
 */
export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const match = /^\/gdstream\/([^/]+)$/.exec(url.pathname);
    if (!match) return plain(404, "Not found.");
    const method = request.method.toUpperCase();
    if (method !== "GET" && method !== "HEAD") return plain(405, "Method not allowed.");
    const id = decodeURIComponent(match[1]!);
    if (!DRIVE_ID_RE.test(id)) return plain(400, "Invalid file id.");

    const auth = await authenticate(request, env);
    if (!auth) return plain(401, "Authentication required.");

    const allowed = await env.DB.prepare(
      `SELECT 1 AS x FROM playlist_items p
       JOIN room_members m ON m.room_id = p.room_id
       WHERE p.kind = 'gd' AND p.source = ? AND m.user_id = ? LIMIT 1`
    )
      .bind(id, auth.userId)
      .first();
    if (!allowed) return plain(403, "This file is not in one of your room playlists.");

    const upstreamUrl = `${UPSTREAM}?id=${encodeURIComponent(id)}&export=download&confirm=t`;

    // HEAD: Google answers HEAD with 200 text/html — probe with a ranged GET instead.
    if (method === "HEAD") {
      let probe: Response;
      try {
        probe = await fetch(upstreamUrl, {
          method: "GET",
          headers: { Range: "bytes=0-0" },
          signal: request.signal
        });
      } catch {
        return plain(502, "Could not reach Google Drive.");
      }
      const ct = mediaType(probe.headers.get("content-type"));
      try {
        await probe.body?.cancel();
      } catch {
        // ignore
      }
      if ((probe.status !== 200 && probe.status !== 206) || !isMediaType(ct)) {
        return plain(404, "File is not a playable video.");
      }
      return new Response(null, {
        status: 200,
        headers: {
          "Content-Type": probe.headers.get("content-type") ?? "video/mp4",
          "Cache-Control": "no-store"
        }
      });
    }

    const range = request.headers.get("Range");
    const upstreamHeaders: Record<string, string> = {};
    if (range) upstreamHeaders["Range"] = range;

    let upstream: Response;
    try {
      upstream = await fetch(upstreamUrl, {
        method: "GET",
        headers: upstreamHeaders,
        redirect: "follow",
        signal: request.signal
      });
    } catch {
      return plain(502, "Could not reach Google Drive.");
    }

    const ct = mediaType(upstream.headers.get("content-type"));
    if (upstream.status !== 200 && upstream.status !== 206) {
      try {
        await upstream.body?.cancel();
      } catch {
        // ignore
      }
      return plain(
        upstream.status === 404 ? 404 : 502,
        "File is no longer available on Google Drive."
      );
    }
    if (!isMediaType(ct)) {
      // Never stream HTML (e.g. the virus-scan interstitial or a "not shared" page) into <video>.
      try {
        await upstream.body?.cancel();
      } catch {
        // ignore
      }
      return plain(404, "File is not a playable video.");
    }

    const headers = new Headers();
    headers.set("Content-Type", upstream.headers.get("content-type") ?? "video/mp4");
    headers.set("Cache-Control", "no-store");
    for (const name of ["content-length", "content-range", "accept-ranges", "last-modified"]) {
      const value = upstream.headers.get(name);
      if (value !== null) headers.set(name, value);
    }
    // Return upstream.body untouched (native passthrough — no JS stream wrapping).
    // request.signal aborts the upstream fetch if the client disconnects mid-range.
    return new Response(upstream.body, { status: upstream.status, headers });
  }
} satisfies ExportedHandler<Env>;

function mediaType(value: string | null): string {
  return (value ?? "").split(";")[0]!.trim().toLowerCase();
}

function isMediaType(type: string): boolean {
  return type.startsWith("video/") || type.startsWith("audio/");
}

function plain(status: number, message: string): Response {
  return new Response(message, {
    status,
    headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" }
  });
}

async function authenticate(request: Request, env: Env): Promise<{ userId: number } | null> {
  const token = parseCookie(request.headers.get("Cookie"), COOKIE_NAME);
  if (!token) return null;
  const claims = await verifyJwt(token, env.SESSION_SECRET);
  if (!claims) return null;
  const row = await env.DB.prepare(
    `SELECT s.jti FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.jti = ? AND s.user_id = ? AND s.expires_at > ? AND u.banned_at IS NULL`
  )
    .bind(claims.jti, claims.sub, Date.now())
    .first();
  if (!row) return null;
  return { userId: claims.sub };
}

function parseCookie(header: string | null, name: string): string | null {
  if (!header) return null;
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx === -1) continue;
    if (part.slice(0, idx).trim() === name) return decodeURIComponent(part.slice(idx + 1).trim());
  }
  return null;
}

function b64UrlToBytes(value: string): Uint8Array | null {
  const padded = value.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((value.length + 3) % 4);
  try {
    const bin = atob(padded);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

function parseSecret(secret: string | undefined): Uint8Array | null {
  if (!secret) return null;
  const trimmed = secret.trim();
  if (/^[0-9a-fA-F]+$/.test(trimmed) && trimmed.length === 64) {
    const out = new Uint8Array(32);
    for (let i = 0; i < 32; i++) out[i] = parseInt(trimmed.slice(i * 2, i * 2 + 2), 16);
    return out;
  }
  try {
    const bin = atob(trimmed);
    if (bin.length !== 32) return null;
    const out = new Uint8Array(32);
    for (let i = 0; i < 32; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

async function verifyJwt(token: string, secret: string): Promise<SessionClaims | null> {
  const keyBytes = parseSecret(secret);
  if (!keyBytes) return null;
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [headerPart, payloadPart, sigPart] = parts as [string, string, string];
  const headerBytes = b64UrlToBytes(headerPart);
  const payloadBytes = b64UrlToBytes(payloadPart);
  const sigBytes = b64UrlToBytes(sigPart);
  if (!headerBytes || !payloadBytes || !sigBytes) return null;
  let header: { alg?: unknown };
  try {
    header = JSON.parse(new TextDecoder().decode(headerBytes)) as { alg?: unknown };
  } catch {
    return null;
  }
  if (header.alg !== "HS256") return null;
  const key = await crypto.subtle.importKey(
    "raw",
    keyBytes as BufferSource,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["verify"]
  );
  const valid = await crypto.subtle.verify(
    "HMAC",
    key,
    sigBytes as BufferSource,
    new TextEncoder().encode(`${headerPart}.${payloadPart}`)
  );
  if (!valid) return null;
  let claims: SessionClaims;
  try {
    claims = JSON.parse(new TextDecoder().decode(payloadBytes)) as SessionClaims;
  } catch {
    return null;
  }
  if (
    typeof claims.sub !== "number" ||
    typeof claims.jti !== "string" ||
    typeof claims.exp !== "number"
  ) {
    return null;
  }
  if (claims.exp * 1000 <= Date.now()) return null;
  return claims;
}
