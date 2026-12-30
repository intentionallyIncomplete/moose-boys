import {
  COOKIE_NAME,
  SESSION_TTL_SECONDS,
  type SessionClaims,
  type SessionUser
} from "@moose-boys/shared";
import type { DbUser, Env, RequestUser } from "../env";
import { hmacSha256Hex, randomToken, sha256Hex } from "../crypto/encoding";
import { signSessionJwt, verifySessionJwt } from "../crypto/jwt";
import { clientIp } from "../http";

export interface AuthContext {
  user: RequestUser;
  jti: string;
  claims: SessionClaims;
}

export function parseCookies(header: string | null): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx === -1) continue;
    const name = part.slice(0, idx).trim();
    const value = part.slice(idx + 1).trim();
    if (name) out[name] = decodeURIComponent(value);
  }
  return out;
}

export function toRequestUser(row: DbUser): RequestUser {
  return {
    id: row.id,
    username: row.username,
    displayName: row.display_name,
    role: row.role === "admin" ? "admin" : "user",
    email: row.email,
    emailVerified: row.email_verified === 1,
    createdAt: row.created_at
  };
}

export function toSessionUser(user: RequestUser): SessionUser {
  return {
    id: user.id,
    username: user.username,
    displayName: user.displayName,
    role: user.role
  };
}

export function sessionCookie(jwt: string): string {
  return `${COOKIE_NAME}=${jwt}; Secure; HttpOnly; SameSite=Lax; Path=/; Max-Age=${SESSION_TTL_SECONDS}`;
}

export function clearSessionCookie(): string {
  return `${COOKIE_NAME}=; Secure; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`;
}

export async function issueSession(
  env: Env,
  request: Request,
  user: RequestUser
): Promise<{ jwt: string; jti: string; expiresAt: number }> {
  const nowSeconds = Math.floor(Date.now() / 1000);
  const jti = randomToken(16);
  const claims: SessionClaims = {
    sub: user.id,
    username: user.username,
    jti,
    iat: nowSeconds,
    exp: nowSeconds + SESSION_TTL_SECONDS
  };
  const jwt = await signSessionJwt(claims, env.SESSION_SECRET);
  const expiresAt = claims.exp * 1000;
  const ua = request.headers.get("User-Agent") ?? "";
  await env.DB.prepare(
    "INSERT INTO sessions (jti, user_id, created_at, expires_at, ua_hash, ip_hash) VALUES (?, ?, ?, ?, ?, ?)"
  )
    .bind(
      jti,
      user.id,
      Date.now(),
      expiresAt,
      await hmacSha256Hex(env.SESSION_SECRET, ua),
      await hmacSha256Hex(env.SESSION_SECRET, clientIp(request))
    )
    .run();
  return { jwt, jti, expiresAt };
}

/** Resolve the session cookie to a user. Checks signature, exp, the D1 jti row, and global ban. */
export async function getAuth(request: Request, env: Env): Promise<AuthContext | null> {
  const token = parseCookies(request.headers.get("Cookie"))[COOKIE_NAME];
  if (!token) return null;
  const claims = await verifySessionJwt(token, env.SESSION_SECRET);
  if (!claims) return null;
  const row = await env.DB.prepare(
    `SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.jti = ? AND s.user_id = ? AND s.expires_at > ?`
  )
    .bind(claims.jti, claims.sub, Date.now())
    .first<DbUser>();
  if (!row) return null;
  if (row.banned_at !== null) return null;
  return { user: toRequestUser(row), jti: claims.jti, claims };
}

export async function revokeSession(env: Env, jti: string): Promise<void> {
  await env.DB.prepare("DELETE FROM sessions WHERE jti = ?").bind(jti).run();
}

export async function revokeAllUserSessions(env: Env, userId: number): Promise<void> {
  await env.DB.prepare("DELETE FROM sessions WHERE user_id = ?").bind(userId).run();
  await env.DB.prepare("DELETE FROM sessions WHERE expires_at <= ?").bind(Date.now()).run();
}

export async function hashInviteCode(code: string): Promise<string> {
  return sha256Hex(code.trim());
}

export async function hashResetToken(token: string): Promise<string> {
  return sha256Hex(token);
}
