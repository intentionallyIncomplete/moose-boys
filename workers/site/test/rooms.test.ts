import { env } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { randomToken } from "../src/crypto/encoding";
import { signSessionJwt } from "../src/crypto/jwt";
import { siteFetch, testEnv } from "./worker-client";
import { seedRoom, seedUser } from "./helpers";

const db = (env as unknown as { DB: D1Database }).DB;

async function cookieFor(userId: number, username: string): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const jti = randomToken(16);
  const jwt = await signSessionJwt(
    { sub: userId, username, jti, iat: now, exp: now + 3600 },
    testEnv.SESSION_SECRET
  );
  await db
    .prepare("INSERT INTO sessions (jti, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)")
    .bind(jti, userId, Date.now(), (now + 3600) * 1000)
    .run();
  return `__Host-session=${jwt}`;
}

let ownerCookie = "";
let memberCookie = "";
let modCookie = "";
let outsiderCookie = "";
let adminCookie = "";

beforeAll(async () => {
  await seedUser(db, 1, "alice");
  await seedUser(db, 2, "bob");
  await seedUser(db, 3, "carol");
  await seedUser(db, 4, "dave");
  await seedUser(db, 5, "root", "admin");
  ownerCookie = await cookieFor(1, "alice");
  memberCookie = await cookieFor(2, "bob");
  modCookie = await cookieFor(3, "carol");
  outsiderCookie = await cookieFor(4, "dave");
  adminCookie = await cookieFor(5, "root");
  await seedRoom(db, "roomx", 1);
  await db
    .prepare(
      "INSERT INTO room_members (room_id, user_id, role, joined_at) VALUES ('roomx', 2, 'member', ?)"
    )
    .bind(Date.now())
    .run();
  await db
    .prepare(
      "INSERT INTO room_members (room_id, user_id, role, joined_at) VALUES ('roomx', 3, 'moderator', ?)"
    )
    .bind(Date.now())
    .run();
});

describe("ADR §14 — rooms, roles, playlist, playback", () => {
  it("only admins create rooms; the creator becomes owner", async () => {
    const forbidden = await siteFetch("/api/rooms", {
      method: "POST",
      body: { id: "nope-room", name: "Nope" },
      cookie: ownerCookie
    });
    expect(forbidden.status).toBe(403);

    const created = await siteFetch("/api/rooms", {
      method: "POST",
      body: { id: "movie-night", name: "Movie Night" },
      cookie: adminCookie
    });
    expect(created.status).toBe(201);
    const member = await db
      .prepare("SELECT role FROM room_members WHERE room_id = 'movie-night' AND user_id = 5")
      .first<{ role: string }>();
    expect(member?.role).toBe("owner");
  });

  it("join works for authenticated non-banned users; banned users cannot join", async () => {
    const join = await siteFetch("/api/rooms/roomx/join", {
      method: "POST",
      cookie: outsiderCookie
    });
    expect(join.status).toBe(200);
    await db.prepare("DELETE FROM room_members WHERE room_id = 'roomx' AND user_id = 4").run();

    await db
      .prepare(
        "INSERT INTO room_bans (room_id, user_id, banned_by, reason, created_at) VALUES ('roomx', 4, 1, 'test', ?)"
      )
      .bind(Date.now())
      .run();
    const banned = await siteFetch("/api/rooms/roomx/join", {
      method: "POST",
      cookie: outsiderCookie
    });
    expect(banned.status).toBe(403);
    const bannedDetail = await siteFetch("/api/rooms/roomx", { cookie: outsiderCookie });
    expect(bannedDetail.status).toBe(403);
  });

  it("roles: owner promotes/demotes mods; non-owner cannot; transfer moves ownership", async () => {
    const promote = await siteFetch("/api/rooms/roomx/members/2/role", {
      method: "POST",
      body: { role: "moderator" },
      cookie: ownerCookie
    });
    expect(promote.status).toBe(200);
    expect(
      (
        await db
          .prepare("SELECT role FROM room_members WHERE room_id = 'roomx' AND user_id = 2")
          .first<{ role: string }>()
      )?.role
    ).toBe("moderator");

    const notOwner = await siteFetch("/api/rooms/roomx/members/2/role", {
      method: "POST",
      body: { role: "member" },
      cookie: modCookie
    });
    expect(notOwner.status).toBe(403);

    // Transfer ownership to bob; alice becomes moderator.
    const transfer = await siteFetch("/api/rooms/roomx/transfer", {
      method: "POST",
      body: { userId: 2 },
      cookie: ownerCookie
    });
    expect(transfer.status).toBe(200);
    const roles = await db
      .prepare("SELECT user_id, role FROM room_members WHERE room_id = 'roomx' ORDER BY user_id")
      .all<{ user_id: number; role: string }>();
    expect(roles.results?.find((r) => r.user_id === 2)?.role).toBe("owner");
    expect(roles.results?.find((r) => r.user_id === 1)?.role).toBe("moderator");

    // Transfer ownership back to alice through the API (keeps the DO's leader in sync),
    // then demote bob to member for the remaining tests.
    const transferBack = await siteFetch("/api/rooms/roomx/transfer", {
      method: "POST",
      body: { userId: 1 },
      cookie: memberCookie
    });
    expect(transferBack.status).toBe(200);
    const demote = await siteFetch("/api/rooms/roomx/members/2/role", {
      method: "POST",
      body: { role: "member" },
      cookie: ownerCookie
    });
    expect(demote.status).toBe(200);
  });

  it("playlist: add, duplicate 409, reorder by mod, delete by adder/mod, play by leader/mod", async () => {
    const add = await siteFetch("/api/rooms/roomx/playlist", {
      method: "POST",
      body: { kind: "file", source: "https://example.com/a/video.mp4" },
      cookie: memberCookie
    });
    expect(add.status).toBe(201);
    const added = (await add.json()) as { item: { id: number; title: string; position: number } };
    expect(added.item.title).toBe("video.mp4");
    expect(added.item.position).toBe(1000);

    const dup = await siteFetch("/api/rooms/roomx/playlist", {
      method: "POST",
      body: { kind: "file", source: "https://example.com/a/video.mp4" },
      cookie: memberCookie
    });
    expect(dup.status).toBe(409);

    const second = await siteFetch("/api/rooms/roomx/playlist", {
      method: "POST",
      body: { kind: "file", source: "https://example.com/b/other.mp4", title: "Other" },
      cookie: memberCookie
    });
    expect(second.status).toBe(201);
    const secondId = ((await second.json()) as { item: { id: number } }).item.id;

    const badUrl = await siteFetch("/api/rooms/roomx/playlist", {
      method: "POST",
      body: { kind: "file", source: "javascript:alert(1)" },
      cookie: memberCookie
    });
    expect(badUrl.status).toBe(400);

    const reorderByMember = await siteFetch("/api/rooms/roomx/playlist", {
      method: "PATCH",
      body: { order: [secondId, added.item.id] },
      cookie: memberCookie
    });
    expect(reorderByMember.status).toBe(403);

    const reorder = await siteFetch("/api/rooms/roomx/playlist", {
      method: "PATCH",
      body: { order: [secondId, added.item.id] },
      cookie: modCookie
    });
    expect(reorder.status).toBe(200);
    const ordered = ((await reorder.json()) as { playlist: { id: number }[] }).playlist.map(
      (p) => p.id
    );
    expect(ordered).toEqual([secondId, added.item.id]);

    const memberPlays = await siteFetch(`/api/rooms/roomx/playlist/${added.item.id}/play`, {
      method: "POST",
      cookie: memberCookie
    });
    expect(memberPlays.status).toBe(403);
    const ownerPlays = await siteFetch(`/api/rooms/roomx/playlist/${added.item.id}/play`, {
      method: "POST",
      cookie: ownerCookie
    });
    expect(ownerPlays.status).toBe(200);
    const pb = await db
      .prepare(
        "SELECT current_item_id, playing, state_seq FROM room_playback WHERE room_id = 'roomx'"
      )
      .first<{ current_item_id: number; playing: number; state_seq: number }>();
    expect(pb?.current_item_id).toBe(added.item.id);
    expect(pb?.playing).toBe(1);

    const byOtherMember = await siteFetch(`/api/rooms/roomx/playlist/${secondId}`, {
      method: "DELETE",
      cookie: modCookie
    });
    expect(byOtherMember.status).toBe(200);

    const delOwn = await siteFetch(`/api/rooms/roomx/playlist/${added.item.id}`, {
      method: "DELETE",
      cookie: memberCookie
    });
    expect(delOwn.status).toBe(200);
    const oneLeft = await db
      .prepare("SELECT COUNT(*) AS c FROM playlist_items WHERE room_id = 'roomx'")
      .first<{ c: number }>();
    expect(oneLeft?.c).toBe(0);
  });

  it("playback commands: leader/mod only, state persisted to D1 with monotonic state_seq", async () => {
    const add = await siteFetch("/api/rooms/roomx/playlist", {
      method: "POST",
      body: { kind: "file", source: "https://example.com/c/third.mp4", cookie: ownerCookie },
      cookie: ownerCookie
    });
    expect(add.status).toBe(201);
    const itemId = ((await add.json()) as { item: { id: number } }).item.id;
    await siteFetch(`/api/rooms/roomx/playlist/${itemId}/play`, {
      method: "POST",
      cookie: ownerCookie
    });

    const before = await db
      .prepare("SELECT state_seq FROM room_playback WHERE room_id = 'roomx'")
      .first<{ state_seq: number }>();

    const denied = await siteFetch("/api/rooms/roomx/playback", {
      method: "POST",
      body: { command: "pause" },
      cookie: memberCookie
    });
    expect(denied.status).toBe(403);

    const paused = await siteFetch("/api/rooms/roomx/playback", {
      method: "POST",
      body: { command: "pause", position: 42 },
      cookie: ownerCookie
    });
    expect(paused.status).toBe(200);
    const after = await db
      .prepare("SELECT playing, position, state_seq FROM room_playback WHERE room_id = 'roomx'")
      .first<{ playing: number; position: number; state_seq: number }>();
    expect(after?.playing).toBe(0);
    expect(after?.position).toBe(42);
    expect(after!.state_seq).toBeGreaterThan(before!.state_seq);

    const seek = await siteFetch("/api/rooms/roomx/playback", {
      method: "POST",
      body: { command: "seek", position: 7 },
      cookie: modCookie
    });
    expect(seek.status).toBe(200);
    const setLeaderDenied = await siteFetch("/api/rooms/roomx/playback", {
      method: "POST",
      body: { command: "set_leader", userId: 2 },
      cookie: memberCookie
    });
    expect(setLeaderDenied.status).toBe(403);
    const setLeader = await siteFetch("/api/rooms/roomx/playback", {
      method: "POST",
      body: { command: "set_leader", userId: 2 },
      cookie: modCookie
    });
    expect(setLeader.status).toBe(200);
    expect(
      (
        await db
          .prepare("SELECT leader_user_id FROM room_playback WHERE room_id = 'roomx'")
          .first<{ leader_user_id: number }>()
      )?.leader_user_id
    ).toBe(2);
  });

  it("admin reset link: admin-only, single-use, and the link resets the password", async () => {
    const nonAdmin = await siteFetch("/api/admin/users/4/reset-link", {
      method: "POST",
      cookie: ownerCookie
    });
    expect(nonAdmin.status).toBe(403);
    const missing = await siteFetch("/api/admin/users/999999/reset-link", {
      method: "POST",
      cookie: adminCookie
    });
    expect(missing.status).toBe(404);

    const created = await siteFetch("/api/admin/users/4/reset-link", {
      method: "POST",
      cookie: adminCookie
    });
    expect(created.status).toBe(200);
    const body = (await created.json()) as { url: string; expiresAt: number };
    expect(body.url).toContain("/reset?token=");
    expect(body.expiresAt).toBeGreaterThan(Date.now());
    const token = new URL(body.url).searchParams.get("token") ?? "";
    expect(token.length).toBeGreaterThan(20);

    const reset = await siteFetch("/api/auth/reset", {
      method: "POST",
      body: { token, password: "resetviaadmin1" }
    });
    expect(reset.status).toBe(200);
    const reuse = await siteFetch("/api/auth/reset", {
      method: "POST",
      body: { token, password: "resetviaadmin2" }
    });
    expect(reuse.status).toBe(400);
  });

  it("room detail returns members, playlist and playback for members only", async () => {
    const res = await siteFetch("/api/rooms/roomx", { cookie: memberCookie });
    expect(res.status).toBe(200);
    const detail = (await res.json()) as {
      role: string;
      members: unknown[];
      playlist: unknown[];
      playback: { seq: number };
    };
    expect(detail.role).toBe("member");
    expect(detail.members.length).toBeGreaterThan(0);
    expect(Array.isArray(detail.playlist)).toBe(true);
    expect(typeof detail.playback.seq).toBe("number");

    const notMember = await siteFetch("/api/rooms/roomx", { cookie: await cookieFor(4, "dave") });
    expect(notMember.status).toBe(403);
  });
});
