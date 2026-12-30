import {
  PLAYLIST_TITLE_MAX_CHARS,
  extractDriveId,
  isValidHttpUrl,
  isValidRoomId,
  type PlaylistItem,
  type PlaylistKind,
  type RoomDetailResponse,
  type RoomMember,
  type RoomRole
} from "@moose-boys/shared";
import type { Env, RequestUser } from "../env";
import { callRoom, getMembership, isModeratorRole, isRoomBanned, isRoomOwner } from "../db";
import { getAuth } from "../auth/session";
import { json, readJson, withSecurityHeaders } from "../http";
import { probePlaylistItem } from "../media-probe";

type Membership = { role: RoomRole };

interface RoomRow {
  id: string;
  name: string;
  created_by: number;
  created_at: number;
}

interface PlaylistRow {
  id: number;
  room_id: string;
  position: number;
  kind: PlaylistKind;
  source: string;
  title: string;
  duration_s: number | null;
  added_by: number;
  added_at: number;
}

interface PlaybackRow {
  room_id: string;
  current_item_id: number | null;
  playing: number;
  position: number;
  updated_at: number;
  leader_user_id: number | null;
  state_seq: number;
}

export function mapPlaylistRow(row: PlaylistRow): PlaylistItem {
  return {
    id: row.id,
    roomId: row.room_id,
    position: row.position,
    kind: row.kind,
    source: row.source,
    title: row.title,
    durationS: row.duration_s,
    addedBy: row.added_by,
    addedAt: row.added_at
  };
}

export function mapPlaybackRow(row: PlaybackRow) {
  return {
    seq: row.state_seq,
    currentItemId: row.current_item_id,
    playing: row.playing === 1,
    position: row.position,
    updatedAt: row.updated_at,
    leaderUserId: row.leader_user_id
  };
}

export async function requireMember(
  env: Env,
  roomId: string,
  user: RequestUser
): Promise<Membership | Response> {
  if (await isRoomBanned(env.DB, roomId, user.id)) {
    return json({ error: "You are banned from this room." }, 403);
  }
  const membership = await getMembership(env.DB, roomId, user.id);
  if (!membership) return json({ error: "You are not a member of this room." }, 403);
  return membership;
}

export async function handleRooms(
  request: Request,
  env: Env,
  path: string,
  method: string
): Promise<Response | null> {
  const roomMatch = /^\/api\/rooms\/([^/]+)(\/.*)?$/.exec(path);
  if (!path.startsWith("/api/rooms")) return null;

  const auth = await getAuth(request, env);
  if (!auth) return json({ error: "Not authenticated." }, 401);
  const user = auth.user;

  // /api/rooms
  if (path === "/api/rooms") {
    if (method === "GET") return listRooms(env, user);
    if (method === "POST") return createRoom(request, env, user);
    return null;
  }

  if (!roomMatch) return null;
  const roomId = decodeURIComponent(roomMatch[1]!);
  const rest = roomMatch[2] ?? "";

  // /api/rooms/:id
  if (rest === "" && method === "GET") return roomDetail(env, roomId, user);

  if (rest === "/join" && method === "POST") return joinRoom(env, roomId, user);
  if (rest === "/leave" && method === "DELETE") return leaveRoom(env, roomId, user);
  if (rest === "/members" && method === "GET") return listMembers(env, roomId, user);

  const roleMatch = /^\/members\/(\d+)\/role$/.exec(rest);
  if (roleMatch && method === "POST") {
    return changeRole(request, env, roomId, user, Number(roleMatch[1]));
  }
  if (rest === "/transfer" && method === "POST") return transferOwner(request, env, roomId, user);

  if (rest === "/bans" && method === "POST") return banUser(request, env, roomId, user);
  const banMatch = /^\/bans\/(\d+)$/.exec(rest);
  if (banMatch && method === "DELETE") return unbanUser(env, roomId, user, Number(banMatch[1]));

  if (rest === "/playlist" && method === "POST") return addPlaylistItem(request, env, roomId, user);
  if (rest === "/playlist" && method === "PATCH")
    return reorderPlaylist(request, env, roomId, user);
  const itemMatch = /^\/playlist\/(\d+)$/.exec(rest);
  if (itemMatch && method === "DELETE") {
    return deletePlaylistItem(env, roomId, user, Number(itemMatch[1]));
  }
  if (itemMatch && method === "PATCH") {
    return patchPlaylistItem(request, env, roomId, user, Number(itemMatch[1]));
  }
  const playMatch = /^\/playlist\/(\d+)\/play$/.exec(rest);
  if (playMatch && method === "POST") {
    return playPlaylistItem(request, env, roomId, user, Number(playMatch[1]));
  }
  if (rest === "/playback" && method === "POST") {
    return playbackCommand(request, env, roomId, user);
  }
  return null;
}

async function listRooms(env: Env, user: RequestUser): Promise<Response> {
  const rows = await env.DB.prepare(
    `SELECT r.id, r.name, r.created_by, r.created_at FROM rooms r
     JOIN room_members m ON m.room_id = r.id WHERE m.user_id = ? ORDER BY r.created_at ASC`
  )
    .bind(user.id)
    .all<RoomRow>();
  return json(
    (rows.results ?? []).map((r) => ({
      id: r.id,
      name: r.name,
      createdBy: r.created_by,
      createdAt: r.created_at
    }))
  );
}

async function createRoom(request: Request, env: Env, user: RequestUser): Promise<Response> {
  if (user.role !== "admin") return json({ error: "Only site admins can create rooms." }, 403);
  const body = await readJson<{ id?: string; name?: string }>(request);
  const roomId = typeof body?.id === "string" ? body.id.trim().toLowerCase() : "";
  const name = typeof body?.name === "string" ? body.name.trim() : "";
  if (!isValidRoomId(roomId)) {
    return json({ error: "Room id must be 2–40 lowercase letters, digits or hyphens." }, 400);
  }
  if (!name || name.length > 80)
    return json({ error: "Room name is required (max 80 chars)." }, 400);
  const existing = await env.DB.prepare("SELECT id FROM rooms WHERE id = ?").bind(roomId).first();
  if (existing) return json({ error: "A room with that id already exists." }, 409);
  const now = Date.now();
  await env.DB.batch([
    env.DB.prepare("INSERT INTO rooms (id, name, created_by, created_at) VALUES (?, ?, ?, ?)").bind(
      roomId,
      name,
      user.id,
      now
    ),
    env.DB.prepare(
      "INSERT INTO room_members (room_id, user_id, role, joined_at) VALUES (?, ?, 'owner', ?)"
    ).bind(roomId, user.id, now),
    env.DB.prepare(
      "INSERT INTO room_playback (room_id, current_item_id, playing, position, updated_at, leader_user_id, state_seq) VALUES (?, NULL, 0, 0, ?, ?, 0)"
    ).bind(roomId, now, user.id)
  ]);
  return json({ id: roomId, name, createdBy: user.id, createdAt: now }, 201);
}

async function roomDetail(env: Env, roomId: string, user: RequestUser): Promise<Response> {
  const room = await env.DB.prepare(
    "SELECT id, name, created_by, created_at FROM rooms WHERE id = ?"
  )
    .bind(roomId)
    .first<RoomRow>();
  if (!room) return json({ error: "Room not found." }, 404);
  const membership = await requireMember(env, roomId, user);
  if (membership instanceof Response) return membership;
  const members = await fetchMembers(env, roomId);
  const playlistRows = await env.DB.prepare(
    "SELECT * FROM playlist_items WHERE room_id = ? ORDER BY position ASC, id ASC"
  )
    .bind(roomId)
    .all<PlaylistRow>();
  const playbackRow = await env.DB.prepare("SELECT * FROM room_playback WHERE room_id = ?")
    .bind(roomId)
    .first<PlaybackRow>();
  const now = Date.now();
  const payload: RoomDetailResponse = {
    room: { id: room.id, name: room.name, createdBy: room.created_by, createdAt: room.created_at },
    members,
    playlist: (playlistRows.results ?? []).map(mapPlaylistRow),
    playback: playbackRow
      ? mapPlaybackRow(playbackRow)
      : {
          seq: 0,
          currentItemId: null,
          playing: false,
          position: 0,
          updatedAt: now,
          leaderUserId: null
        },
    role: membership.role
  };
  return json(payload);
}

async function fetchMembers(env: Env, roomId: string): Promise<RoomMember[]> {
  const rows = await env.DB.prepare(
    `SELECT m.room_id, m.user_id, u.username, u.display_name, m.role, m.joined_at
     FROM room_members m JOIN users u ON u.id = m.user_id
     WHERE m.room_id = ? ORDER BY m.joined_at ASC`
  )
    .bind(roomId)
    .all<{
      room_id: string;
      user_id: number;
      username: string;
      display_name: string;
      role: RoomRole;
      joined_at: number;
    }>();
  return (rows.results ?? []).map((r) => ({
    roomId: r.room_id,
    userId: r.user_id,
    username: r.username,
    displayName: r.display_name,
    role: r.role,
    joinedAt: r.joined_at
  }));
}

async function joinRoom(env: Env, roomId: string, user: RequestUser): Promise<Response> {
  const room = await env.DB.prepare("SELECT id FROM rooms WHERE id = ?").bind(roomId).first();
  if (!room) return json({ error: "Room not found." }, 404);
  if (await isRoomBanned(env.DB, roomId, user.id)) {
    return json({ error: "You are banned from this room." }, 403);
  }
  await env.DB.prepare(
    "INSERT OR IGNORE INTO room_members (room_id, user_id, role, joined_at) VALUES (?, ?, 'member', ?)"
  )
    .bind(roomId, user.id, Date.now())
    .run();
  return json({ ok: true, roomId });
}

async function leaveRoom(env: Env, roomId: string, user: RequestUser): Promise<Response> {
  const membership = await getMembership(env.DB, roomId, user.id);
  if (!membership) return json({ ok: true });
  if (membership.role === "owner") {
    return json({ error: "Transfer ownership before leaving the room." }, 400);
  }
  await env.DB.prepare("DELETE FROM room_members WHERE room_id = ? AND user_id = ?")
    .bind(roomId, user.id)
    .run();
  return json({ ok: true });
}

async function listMembers(env: Env, roomId: string, user: RequestUser): Promise<Response> {
  const membership = await requireMember(env, roomId, user);
  if (membership instanceof Response) return membership;
  return json(await fetchMembers(env, roomId));
}

async function changeRole(
  request: Request,
  env: Env,
  roomId: string,
  user: RequestUser,
  targetUserId: number
): Promise<Response> {
  const membership = await getMembership(env.DB, roomId, user.id);
  if (!membership) return json({ error: "Not a member." }, 403);
  if (membership.role !== "owner")
    return json({ error: "Only the room owner can change roles." }, 403);
  const body = await readJson<{ role?: string }>(request);
  if (body?.role !== "moderator" && body?.role !== "member") {
    return json({ error: "Role must be 'moderator' or 'member'." }, 400);
  }
  const target = await getMembership(env.DB, roomId, targetUserId);
  if (!target) return json({ error: "User is not a member of this room." }, 404);
  if (target.role === "owner")
    return json({ error: "Transfer ownership to change the owner's role." }, 400);
  await env.DB.prepare("UPDATE room_members SET role = ? WHERE room_id = ? AND user_id = ?")
    .bind(body.role, roomId, targetUserId)
    .run();
  return json({ ok: true, userId: targetUserId, role: body.role });
}

async function transferOwner(
  request: Request,
  env: Env,
  roomId: string,
  user: RequestUser
): Promise<Response> {
  const membership = await getMembership(env.DB, roomId, user.id);
  if (!membership) return json({ error: "Not a member." }, 403);
  if (membership.role !== "owner")
    return json({ error: "Only the owner can transfer ownership." }, 403);
  const body = await readJson<{ userId?: number }>(request);
  const newOwnerId = typeof body?.userId === "number" ? body.userId : NaN;
  const target = await getMembership(env.DB, roomId, newOwnerId);
  if (!target) return json({ error: "User is not a member of this room." }, 404);
  if (newOwnerId === user.id) return json({ error: "You already own this room." }, 400);
  await env.DB.batch([
    env.DB.prepare(
      "UPDATE room_members SET role = 'moderator' WHERE room_id = ? AND user_id = ?"
    ).bind(roomId, user.id),
    env.DB.prepare("UPDATE room_members SET role = 'owner' WHERE room_id = ? AND user_id = ?").bind(
      roomId,
      newOwnerId
    ),
    env.DB.prepare(
      "UPDATE room_playback SET leader_user_id = ?, state_seq = state_seq + 1, updated_at = ? WHERE room_id = ?"
    ).bind(newOwnerId, Date.now(), roomId)
  ]);
  const res = await callRoom(env, roomId, "/playback/command", user, {
    method: "POST",
    body: { command: "set_leader", userId: newOwnerId }
  });
  if (!res.ok) {
    return json({ error: "Could not update the room leader." }, 502);
  }
  return json({ ok: true, ownerId: newOwnerId });
}

async function banUser(
  request: Request,
  env: Env,
  roomId: string,
  user: RequestUser
): Promise<Response> {
  const membership = await getMembership(env.DB, roomId, user.id);
  if (!membership) return json({ error: "Not a member." }, 403);
  if (!isModeratorRole(membership.role))
    return json({ error: "Only mods or the owner can ban." }, 403);
  const body = await readJson<{ userId?: number; reason?: string }>(request);
  const targetId = typeof body?.userId === "number" ? body.userId : NaN;
  if (!Number.isInteger(targetId)) return json({ error: "A userId is required." }, 400);
  const targetRole = await getMembership(env.DB, roomId, targetId);
  const targetGlobal = await env.DB.prepare("SELECT role FROM users WHERE id = ?")
    .bind(targetId)
    .first<{ role: string }>();
  if (!targetGlobal) return json({ error: "User not found." }, 404);
  if (targetId === user.id) return json({ error: "You cannot ban yourself." }, 400);
  if (targetRole?.role === "owner") return json({ error: "You cannot ban the room owner." }, 403);
  if (membership.role === "moderator" && targetRole?.role === "moderator") {
    return json({ error: "Moderators cannot ban other moderators." }, 403);
  }
  if (targetGlobal.role === "admin" && membership.role !== "owner") {
    return json({ error: "Only the room owner can ban a site admin." }, 403);
  }
  const reason = typeof body?.reason === "string" ? body.reason.slice(0, 200) : null;
  await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO room_bans (room_id, user_id, banned_by, reason, created_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(room_id, user_id) DO UPDATE SET banned_by = excluded.banned_by, reason = excluded.reason, created_at = excluded.created_at"
    ).bind(roomId, targetId, user.id, reason, Date.now()),
    env.DB.prepare("DELETE FROM room_members WHERE room_id = ? AND user_id = ?").bind(
      roomId,
      targetId
    )
  ]);
  return json({ ok: true, userId: targetId });
}

async function unbanUser(
  env: Env,
  roomId: string,
  user: RequestUser,
  targetUserId: number
): Promise<Response> {
  const membership = await getMembership(env.DB, roomId, user.id);
  if (!membership) return json({ error: "Not a member." }, 403);
  if (!isModeratorRole(membership.role))
    return json({ error: "Only mods or the owner can unban." }, 403);
  await env.DB.prepare("DELETE FROM room_bans WHERE room_id = ? AND user_id = ?")
    .bind(roomId, targetUserId)
    .run();
  return json({ ok: true, userId: targetUserId });
}

async function addPlaylistItem(
  request: Request,
  env: Env,
  roomId: string,
  user: RequestUser
): Promise<Response> {
  const membership = await requireMember(env, roomId, user);
  if (membership instanceof Response) return membership;
  const body = await readJson<{ kind?: string; source?: string; title?: string }>(request);
  const kind = body?.kind;
  if (kind !== "gd" && kind !== "file") return json({ error: "kind must be 'gd' or 'file'." }, 400);
  const rawSource = typeof body?.source === "string" ? body.source.trim() : "";
  // Accept a raw Drive id or a full Drive share link for `gd`.
  const source = kind === "gd" ? (extractDriveId(rawSource) ?? "") : rawSource;
  if (kind === "gd" && !source) {
    return json({ error: "Invalid Drive file id or link." }, 400);
  }
  if (kind === "file" && !isValidHttpUrl(source)) {
    return json({ error: "Only http(s) video URLs are allowed." }, 400);
  }

  const dup = await env.DB.prepare("SELECT id FROM playlist_items WHERE room_id = ? AND source = ?")
    .bind(roomId, source)
    .first();
  if (dup) return json({ error: "That item is already in the playlist." }, 409);

  const probe = await probePlaylistItem(kind, source);
  if (!probe.ok) return json({ error: probe.reason }, probe.status);
  const title =
    typeof body?.title === "string" && body.title.trim()
      ? body.title.trim().slice(0, PLAYLIST_TITLE_MAX_CHARS)
      : probe.title.slice(0, PLAYLIST_TITLE_MAX_CHARS);

  const res = await callRoom(env, roomId, "/playlist/add", user, {
    method: "POST",
    body: { kind, source, title }
  });
  return withSecurityHeaders(res);
}

async function deletePlaylistItem(
  env: Env,
  roomId: string,
  user: RequestUser,
  itemId: number
): Promise<Response> {
  const membership = await requireMember(env, roomId, user);
  if (membership instanceof Response) return membership;
  const res = await callRoom(env, roomId, `/playlist/${itemId}`, user, { method: "DELETE" });
  return withSecurityHeaders(res);
}

async function patchPlaylistItem(
  request: Request,
  env: Env,
  roomId: string,
  user: RequestUser,
  itemId: number
): Promise<Response> {
  const membership = await getMembership(env.DB, roomId, user.id);
  if (!membership) return json({ error: "Not a member." }, 403);
  if (!isModeratorRole(membership.role))
    return json({ error: "Only mods or the owner can reorder." }, 403);
  const body = await readJson<{ position?: number }>(request);
  if (typeof body?.position !== "number" || !Number.isFinite(body.position)) {
    return json({ error: "A numeric position is required." }, 400);
  }
  const res = await callRoom(env, roomId, `/playlist/${itemId}`, user, {
    method: "PATCH",
    body: { position: body.position }
  });
  return withSecurityHeaders(res);
}

async function reorderPlaylist(
  request: Request,
  env: Env,
  roomId: string,
  user: RequestUser
): Promise<Response> {
  const membership = await getMembership(env.DB, roomId, user.id);
  if (!membership) return json({ error: "Not a member." }, 403);
  if (!isModeratorRole(membership.role))
    return json({ error: "Only mods or the owner can reorder." }, 403);
  const body = await readJson<{ order?: unknown }>(request);
  if (!Array.isArray(body?.order) || !body.order.every((v) => Number.isInteger(v))) {
    return json({ error: "order must be an array of item ids." }, 400);
  }
  const res = await callRoom(env, roomId, "/playlist/reorder", user, {
    method: "POST",
    body: { order: body.order }
  });
  return withSecurityHeaders(res);
}

async function playPlaylistItem(
  request: Request,
  env: Env,
  roomId: string,
  user: RequestUser,
  itemId: number
): Promise<Response> {
  const membership = await getMembership(env.DB, roomId, user.id);
  if (!membership) return json({ error: "Not a member." }, 403);
  const isLeader = await isLeaderOrMod(env, roomId, user.id, membership.role);
  if (!isLeader)
    return json({ error: "Only the leader, a mod or the owner can change playback." }, 403);
  const body = (await readJson<{ position?: number }>(request)) ?? {};
  const res = await callRoom(env, roomId, `/playlist/${itemId}/play`, user, {
    method: "POST",
    body: { position: typeof body.position === "number" ? body.position : 0 }
  });
  return withSecurityHeaders(res);
}

async function playbackCommand(
  request: Request,
  env: Env,
  roomId: string,
  user: RequestUser
): Promise<Response> {
  const membership = await getMembership(env.DB, roomId, user.id);
  if (!membership) return json({ error: "Not a member." }, 403);
  const body = await readJson<Record<string, unknown>>(request);
  if (!body || typeof body.command !== "string")
    return json({ error: "command is required." }, 400);
  const res = await callRoom(env, roomId, "/playback/command", user, {
    method: "POST",
    body
  });
  return withSecurityHeaders(res);
}

export async function isLeaderOrMod(
  env: Env,
  roomId: string,
  userId: number,
  role: RoomRole | null
): Promise<boolean> {
  if (isModeratorRole(role) || isRoomOwner(role)) return true;
  const row = await env.DB.prepare("SELECT leader_user_id FROM room_playback WHERE room_id = ?")
    .bind(roomId)
    .first<{ leader_user_id: number | null }>();
  return row?.leader_user_id === userId;
}
