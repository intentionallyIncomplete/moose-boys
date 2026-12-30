import { env } from "cloudflare:test";
import type { Env } from "../src/env";

export interface Identity {
  id: number;
  username?: string;
  displayName?: string;
}

export async function seedUser(
  db: D1Database,
  id: number,
  username: string,
  role = "user"
): Promise<void> {
  await db
    .prepare(
      "INSERT INTO users (id, username, display_name, password_hash, password_salt, password_iters, role, created_at) VALUES (?, ?, ?, 'x', 'x', 1, ?, ?)"
    )
    .bind(id, username, username, role, Date.now())
    .run();
}

export async function seedRoom(
  db: D1Database,
  roomId: string,
  ownerId: number,
  name = "Test Room"
): Promise<void> {
  const now = Date.now();
  await db
    .prepare("INSERT INTO rooms (id, name, created_by, created_at) VALUES (?, ?, ?, ?)")
    .bind(roomId, name, ownerId, now)
    .run();
  await db
    .prepare(
      "INSERT INTO room_members (room_id, user_id, role, joined_at) VALUES (?, ?, 'owner', ?)"
    )
    .bind(roomId, ownerId, now)
    .run();
  await db
    .prepare(
      "INSERT INTO room_playback (room_id, current_item_id, playing, position, updated_at, leader_user_id, state_seq) VALUES (?, NULL, 0, 0, ?, ?, 0)"
    )
    .bind(roomId, now, ownerId)
    .run();
}

export async function addMember(
  db: D1Database,
  roomId: string,
  userId: number,
  role = "member"
): Promise<void> {
  await db
    .prepare("INSERT INTO room_members (room_id, user_id, role, joined_at) VALUES (?, ?, ?, ?)")
    .bind(roomId, userId, role, Date.now())
    .run();
}

export function roomStub(roomId: string): DurableObjectStub {
  return (env as unknown as Env).ROOM_DO.get((env as unknown as Env).ROOM_DO.idFromName(roomId));
}

export function roomFetch(
  roomId: string,
  path: string,
  user: Identity | null,
  init: { method?: string; body?: unknown } = {}
): Promise<Response> {
  const headers = new Headers();
  if (user) {
    headers.set("x-user-id", String(user.id));
    headers.set("x-user-name", user.username ?? `user${user.id}`);
    headers.set("x-user-display", user.displayName ?? user.username ?? `user${user.id}`);
  }
  let body: string | undefined;
  if (init.body !== undefined) {
    headers.set("Content-Type", "application/json");
    body = JSON.stringify(init.body);
  }
  return roomStub(roomId).fetch(`https://room.internal/r/${roomId}${path}`, {
    method: init.method ?? "GET",
    headers,
    body
  });
}
