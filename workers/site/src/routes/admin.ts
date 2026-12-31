import { INVITE_CODE_BYTES, RESET_TOKEN_BYTES, RESET_TOKEN_TTL_MS } from "@moose-boys/shared";
import type { Env, RequestUser } from "../env";
import { callRoom } from "../db";
import { getAuth, hashInviteCode, hashResetToken } from "../auth/session";
import { randomToken } from "../crypto/encoding";
import { json, readJson } from "../http";

export async function handleAdmin(
  request: Request,
  env: Env,
  path: string,
  method: string
): Promise<Response | null> {
  if (!path.startsWith("/api/admin/")) return null;
  const auth = await getAuth(request, env);
  if (!auth) return json({ error: "Not authenticated." }, 401);
  if (auth.user.role !== "admin") return json({ error: "Admin only." }, 403);
  const user = auth.user;

  if (path === "/api/admin/invites" && method === "POST") return createInvite(request, env, user);

  const banMatch = /^\/api\/admin\/users\/(\d+)\/(ban|unban)$/.exec(path);
  if (banMatch && method === "POST") {
    const targetId = Number(banMatch[1]);
    return banMatch[2] === "ban"
      ? banGlobalUser(request, env, user, targetId)
      : unbanGlobalUser(env, user, targetId);
  }

  const resetMatch = /^\/api\/admin\/users\/(\d+)\/reset-link$/.exec(path);
  if (resetMatch && method === "POST") return createResetLink(env, Number(resetMatch[1]));

  const roomMatch = /^\/api\/admin\/rooms\/([^/]+)$/.exec(path);
  if (roomMatch && method === "DELETE")
    return deleteRoom(env, user, decodeURIComponent(roomMatch[1]!));

  return null;
}

async function createInvite(request: Request, env: Env, user: RequestUser): Promise<Response> {
  const body =
    (await readJson<{ maxUses?: number; expiresAt?: number; roomId?: string }>(request)) ?? {};
  const maxUses = body.maxUses === undefined ? 1 : Number(body.maxUses);
  if (!Number.isInteger(maxUses) || maxUses < 1 || maxUses > 100) {
    return json({ error: "maxUses must be an integer between 1 and 100." }, 400);
  }
  let expiresAt: number | null = null;
  if (body.expiresAt !== undefined && body.expiresAt !== null) {
    if (typeof body.expiresAt !== "number" || body.expiresAt <= Date.now()) {
      return json({ error: "expiresAt must be a future epoch-ms timestamp." }, 400);
    }
    expiresAt = body.expiresAt;
  }
  let roomId: string | null = null;
  if (body.roomId !== undefined && body.roomId !== null) {
    if (typeof body.roomId !== "string") return json({ error: "Invalid roomId." }, 400);
    const room = await env.DB.prepare("SELECT id FROM rooms WHERE id = ?")
      .bind(body.roomId)
      .first();
    if (!room) return json({ error: "Room not found." }, 404);
    roomId = body.roomId;
  }
  const code = randomToken(INVITE_CODE_BYTES);
  const now = Date.now();
  await env.DB.prepare(
    "INSERT INTO invite_codes (code_hash, created_by, created_at, expires_at, max_uses, uses, room_id) VALUES (?, ?, ?, ?, ?, 0, ?)"
  )
    .bind(await hashInviteCode(code), user.id, now, expiresAt, maxUses, roomId)
    .run();
  // The plaintext code is returned exactly once and stored only as a SHA-256 hash.
  return json({ code, maxUses, expiresAt, roomId }, 201);
}

/**
 * Admin-assisted recovery: issue a one-time /reset?token=… link for a user and return it once.
 * Works without email delivery; the plaintext token is never stored (SHA-256 hash only).
 */
async function createResetLink(env: Env, targetId: number): Promise<Response> {
  const target = await env.DB.prepare("SELECT id FROM users WHERE id = ?").bind(targetId).first();
  if (!target) return json({ error: "User not found." }, 404);
  const now = Date.now();
  const token = randomToken(RESET_TOKEN_BYTES);
  const expiresAt = now + RESET_TOKEN_TTL_MS;
  await env.DB.prepare(
    "INSERT INTO password_resets (token_hash, user_id, created_at, expires_at, used_at) VALUES (?, ?, ?, ?, NULL)"
  )
    .bind(await hashResetToken(token), targetId, now, expiresAt)
    .run();
  return json({
    url: `${env.SITE_ORIGIN}/reset?token=${encodeURIComponent(token)}`,
    expiresAt
  });
}

async function banGlobalUser(
  request: Request,
  env: Env,
  user: RequestUser,
  targetId: number
): Promise<Response> {
  if (targetId === user.id) return json({ error: "You cannot ban yourself." }, 400);
  const target = await env.DB.prepare("SELECT id, role FROM users WHERE id = ?")
    .bind(targetId)
    .first<{ id: number; role: string }>();
  if (!target) return json({ error: "User not found." }, 404);
  if (target.role === "admin") return json({ error: "Cannot ban a site admin." }, 403);
  const body = (await readJson<{ reason?: string }>(request)) ?? {};
  const reason = typeof body.reason === "string" ? body.reason.slice(0, 200) : null;
  const now = Date.now();
  await env.DB.batch([
    env.DB.prepare("UPDATE users SET banned_at = ?, banned_reason = ? WHERE id = ?").bind(
      now,
      reason,
      targetId
    ),
    env.DB.prepare("DELETE FROM sessions WHERE user_id = ?").bind(targetId)
  ]);
  return json({ ok: true, userId: targetId });
}

async function unbanGlobalUser(env: Env, _user: RequestUser, targetId: number): Promise<Response> {
  await env.DB.prepare("UPDATE users SET banned_at = NULL, banned_reason = NULL WHERE id = ?")
    .bind(targetId)
    .run();
  return json({ ok: true, userId: targetId });
}

async function deleteRoom(env: Env, user: RequestUser, roomId: string): Promise<Response> {
  const room = await env.DB.prepare("SELECT id FROM rooms WHERE id = ?").bind(roomId).first();
  if (!room) return json({ error: "Room not found." }, 404);
  // Crypto-shred chat state (wrapped DEK, messages, index, alarm) before deleting D1 rows.
  const res = await callRoom(env, roomId, "/rooms/crypto-shred", user, { method: "DELETE" });
  if (!res.ok) {
    return json({ error: "Could not clear the room's chat state." }, 502);
  }
  await env.DB.batch([
    env.DB.prepare("DELETE FROM room_members WHERE room_id = ?").bind(roomId),
    env.DB.prepare("DELETE FROM room_bans WHERE room_id = ?").bind(roomId),
    env.DB.prepare("DELETE FROM playlist_items WHERE room_id = ?").bind(roomId),
    env.DB.prepare("DELETE FROM room_playback WHERE room_id = ?").bind(roomId),
    env.DB.prepare("DELETE FROM rooms WHERE id = ?").bind(roomId)
  ]);
  return json({ ok: true });
}
