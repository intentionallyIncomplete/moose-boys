import type { RoomRole } from "@moose-boys/shared";
import type { Env } from "./env";

export interface Membership {
  role: RoomRole;
}

export async function getMembership(
  db: D1Database,
  roomId: string,
  userId: number
): Promise<Membership | null> {
  const row = await db
    .prepare("SELECT role FROM room_members WHERE room_id = ? AND user_id = ?")
    .bind(roomId, userId)
    .first<{ role: RoomRole }>();
  return row ? { role: row.role } : null;
}

export async function getRoom(
  db: D1Database,
  roomId: string
): Promise<{ id: string; name: string; created_by: number; created_at: number } | null> {
  return db
    .prepare("SELECT id, name, created_by, created_at FROM rooms WHERE id = ?")
    .bind(roomId)
    .first();
}

export async function isRoomBanned(
  db: D1Database,
  roomId: string,
  userId: number
): Promise<boolean> {
  const row = await db
    .prepare("SELECT 1 AS x FROM room_bans WHERE room_id = ? AND user_id = ?")
    .bind(roomId, userId)
    .first();
  return row !== null;
}

export function isModeratorRole(role: RoomRole | null | undefined): boolean {
  return role === "owner" || role === "moderator";
}

export function isRoomOwner(role: RoomRole | null | undefined): boolean {
  return role === "owner";
}

export async function roomStub(env: Env, roomId: string): Promise<DurableObjectStub> {
  return env.ROOM_DO.get(env.ROOM_DO.idFromName(roomId));
}

/** Forward a request to the RoomDO with the authenticated identity attached. */
export async function callRoom(
  env: Env,
  roomId: string,
  path: string,
  user: { id: number; username: string; displayName: string; role?: string },
  init?: { method?: string; body?: unknown }
): Promise<Response> {
  const stub = await roomStub(env, roomId);
  const headers = new Headers({
    "x-user-id": String(user.id),
    "x-user-name": user.username,
    "x-user-display": user.displayName
  });
  if (user.role) headers.set("x-user-role", user.role);
  let body: string | undefined;
  if (init?.body !== undefined) {
    headers.set("Content-Type", "application/json");
    body = JSON.stringify(init.body);
  }
  return stub.fetch(`https://room.internal/r/${encodeURIComponent(roomId)}${path}`, {
    method: init?.method ?? "GET",
    headers,
    body
  });
}
