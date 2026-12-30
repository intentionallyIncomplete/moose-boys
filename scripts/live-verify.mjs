#!/usr/bin/env node
/**
 * Live end-to-end verification against the deployed site.
 *
 *   ADMIN_USER=... ADMIN_PW=... node scripts/live-verify.mjs [baseUrl]
 *
 * Exercises: login cookie flags, invite -> register, room join, Drive playlist add,
 * /gdstream (401/403/400/HEAD/206 + Range), WebSocket hello/chat/playback, chat
 * history/search/delete, and cleanup of the throwaway room/accounts via the admin API.
 */
import WebSocket from "ws";

const BASE = (process.argv[2] ?? "https://badmovies.party").replace(/\/$/, "");
const ORIGIN = BASE;
const ADMIN_USER = process.env.ADMIN_USER;
const ADMIN_PW = process.env.ADMIN_PW;
const ROOM = "test-room";
const DRIVE_ID = "1YlTXbbTY6VCi_TOJwsgwvN0VAV9RuxOq";
const ADMIN_USER_2 = "tester";
const ADMIN_PW_2 = "TesterPassw0rd!";
const OUTSIDER_USER = "outsider";
const OUTSIDER_PW = "OutsiderPassw0rd!";

if (!ADMIN_USER || !ADMIN_PW) {
  console.error("Set ADMIN_USER and ADMIN_PW env vars.");
  process.exit(1);
}

let failures = 0;
function check(name, ok, evidence = "") {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${evidence ? `  — ${evidence}` : ""}`);
  if (!ok) failures++;
}

async function api(path, { method = "GET", body, cookie } = {}) {
  const headers = { Origin: ORIGIN, "X-Requested-With": "fetch" };
  if (cookie) headers.Cookie = cookie;
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined
  });
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }
  return { res, status: res.status, data, text };
}

function sessionCookie(res) {
  const sc = res.headers.get("set-cookie") ?? "";
  const m = /__Host-session=([^;]+)/.exec(sc);
  return m ? `__Host-session=${m[1]}` : "";
}

async function login(username, password) {
  const r = await api("/api/auth/login", { method: "POST", body: { username, password } });
  return { ...r, cookie: sessionCookie(r.res) };
}

async function registerOrLogin(username, password, inviteCode) {
  const reg = await api("/api/auth/register", {
    method: "POST",
    body: { username, password, inviteCode }
  });
  if (reg.status === 201) return { ...reg, cookie: sessionCookie(reg.res) };
  return login(username, password);
}

async function main() {
  console.log(`\n=== Live verification against ${BASE} ===\n`);

  // Security headers + SPA
  const html = await fetch(`${BASE}/`);
  check(
    "GET / serves the SPA (200 text/html)",
    html.status === 200 && (html.headers.get("content-type") ?? "").startsWith("text/html")
  );
  check("SPA fallback for /rooms", (await fetch(`${BASE}/rooms`)).status === 200);
  check(
    "CSP header present",
    (html.headers.get("content-security-policy") ?? "").includes("default-src 'self'")
  );
  check(
    "HSTS header present",
    (html.headers.get("strict-transport-security") ?? "").includes("max-age=31536000")
  );

  const anonMe = await api("/api/auth/me");
  check("/api/auth/me without session is 401", anonMe.status === 401);

  // CSRF check
  const csrf = await fetch(`${BASE}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: "https://evil.example" },
    body: JSON.stringify({ username: ADMIN_USER, password: ADMIN_PW })
  });
  check("cross-origin login is rejected (403)", csrf.status === 403);

  // Admin login
  const admin = await login(ADMIN_USER, ADMIN_PW);
  const adminSc = admin.res.headers.get("set-cookie") ?? "";
  check("admin login 200", admin.status === 200);
  check(
    "session cookie flags __Host-session; Secure; HttpOnly; SameSite=Lax; Path=/",
    /__Host-session=/.test(adminSc) &&
      /Secure/.test(adminSc) &&
      /HttpOnly/.test(adminSc) &&
      /SameSite=Lax/.test(adminSc) &&
      /Path=\//.test(adminSc),
    adminSc.replace(/__Host-session=[^;]+/, "__Host-session=<redacted>")
  );

  // Invites
  const inviteA = await api("/api/admin/invites", {
    method: "POST",
    body: { maxUses: 1 },
    cookie: admin.cookie
  });
  const inviteB = await api("/api/admin/invites", {
    method: "POST",
    body: { maxUses: 1 },
    cookie: admin.cookie
  });
  check(
    "admin creates invite code (201)",
    inviteA.status === 201 && typeof inviteA.data?.code === "string",
    `code length ${inviteA.data?.code?.length ?? 0}`
  );

  const tester = await registerOrLogin(ADMIN_USER_2, ADMIN_PW_2, inviteA.data?.code ?? "");
  const outsider = await registerOrLogin(OUTSIDER_USER, OUTSIDER_PW, inviteB.data?.code ?? "");
  check(
    "register with invite -> 201 + session cookie",
    Boolean(tester.cookie) && Boolean(outsider.cookie)
  );

  // Dedicated fresh code so this check is deterministic across repeated runs.
  const inviteC = await api("/api/admin/invites", {
    method: "POST",
    body: { maxUses: 1 },
    cookie: admin.cookie
  });
  const reuseUser = `reuse${Date.now() % 1000000}`;
  const fresh = await api("/api/auth/register", {
    method: "POST",
    body: { username: reuseUser, password: "ReusePassw0rd!", inviteCode: inviteC.data?.code ?? "" }
  });
  check("register with a fresh invite code (201)", fresh.status === 201);
  const reuse = await api("/api/auth/register", {
    method: "POST",
    body: {
      username: `x${reuseUser}`,
      password: "ReusePassw0rd!",
      inviteCode: inviteC.data?.code ?? ""
    }
  });
  check("spent invite code is rejected (400)", reuse.status === 400);

  // Room
  const roomCreate = await api("/api/rooms", {
    method: "POST",
    body: { id: ROOM, name: "Test Room" },
    cookie: admin.cookie
  });
  check(
    "admin creates room (201 or already exists 409)",
    [201, 409].includes(roomCreate.status),
    `status ${roomCreate.status}`
  );

  const join = await api(`/api/rooms/${ROOM}/join`, { method: "POST", cookie: tester.cookie });
  check("tester joins room (200)", join.status === 200);

  // Playlist (Drive)
  const add = await api(`/api/rooms/${ROOM}/playlist`, {
    method: "POST",
    body: { kind: "gd", source: DRIVE_ID },
    cookie: admin.cookie
  });
  const added = add.data?.item;
  check(
    "add Drive item to playlist (201/409 dedupe)",
    [201, 409].includes(add.status),
    `status ${add.status}, title="${added?.title ?? "?"}"`
  );
  const roomDetail = await api(`/api/rooms/${ROOM}`, { cookie: admin.cookie });
  const item = roomDetail.data?.playlist?.find((p) => p.source === DRIVE_ID);
  check(
    "Drive metadata probe resolved a title",
    Boolean(item?.title) && item.title !== DRIVE_ID,
    `title="${item?.title}"`
  );

  // gdstream
  const gdNoSession = await fetch(`${BASE}/gdstream/${DRIVE_ID}`);
  check("/gdstream without session -> 401", gdNoSession.status === 401);

  const gdBadId = await fetch(`${BASE}/gdstream/not$valid`, { headers: { Cookie: tester.cookie } });
  check("/gdstream with invalid id chars -> 400", gdBadId.status === 400);

  const gdOutsider = await fetch(`${BASE}/gdstream/${DRIVE_ID}`, {
    headers: { Cookie: outsider.cookie }
  });
  check("/gdstream as non-member (id not in their playlists) -> 403", gdOutsider.status === 403);

  const gdHead = await fetch(`${BASE}/gdstream/${DRIVE_ID}`, {
    method: "HEAD",
    headers: { Cookie: tester.cookie }
  });
  check(
    "/gdstream HEAD with member session -> 200 video/mp4 (no content-length)",
    gdHead.status === 200 &&
      (gdHead.headers.get("content-type") ?? "").startsWith("video/") &&
      gdHead.headers.get("content-length") === null,
    `status ${gdHead.status}, type ${gdHead.headers.get("content-type")}`
  );

  const gdRange = await fetch(`${BASE}/gdstream/${DRIVE_ID}`, {
    headers: { Cookie: tester.cookie, Range: "bytes=0-1023" }
  });
  const rangeBody = new Uint8Array(await gdRange.arrayBuffer());
  check(
    "/gdstream Range bytes=0-1023 -> 206 video/mp4 with Content-Range",
    gdRange.status === 206 &&
      (gdRange.headers.get("content-type") ?? "").startsWith("video/") &&
      /^bytes 0-1023\/\d+$/.test(gdRange.headers.get("content-range") ?? "") &&
      rangeBody.byteLength === 1024,
    `status ${gdRange.status}, ${gdRange.headers.get("content-type")}, Content-Range: ${gdRange.headers.get("content-range")}, accept-ranges: ${gdRange.headers.get("accept-ranges")}, bytes ${rangeBody.byteLength}`
  );

  // WebSocket: chat + playback
  const wsMessages = [];
  const ws = new WebSocket(`wss://${new URL(BASE).host}/ws/rooms/${ROOM}`, {
    headers: { Cookie: tester.cookie, Origin: ORIGIN }
  });
  const wsOpen = new Promise((resolve, reject) => {
    ws.on("open", resolve);
    ws.on("error", reject);
  });
  ws.on("message", (data) => {
    try {
      wsMessages.push(JSON.parse(String(data)));
    } catch {
      /* ignore */
    }
  });
  await wsOpen;
  check("WebSocket connects with session cookie", ws.readyState === WebSocket.OPEN);

  const waitFor = (predicate, timeoutMs = 5000) =>
    new Promise((resolve) => {
      const started = Date.now();
      const timer = setInterval(() => {
        const found = wsMessages.find(predicate);
        if (found || Date.now() - started > timeoutMs) {
          clearInterval(timer);
          resolve(found ?? null);
        }
      }, 50);
    });

  const hello = await waitFor((m) => m.type === "hello");
  check(
    "WS hello snapshot received",
    Boolean(hello) && hello?.room?.id === ROOM,
    `playlist=${hello?.playlist?.length}, chatCursor=${hello?.chatCursor}`
  );

  ws.send(JSON.stringify({ type: "ping", t0: Date.now() }));
  const pong = await waitFor((m) => m.type === "pong");
  check("WS ping/pong carries serverNow", Boolean(pong) && typeof pong?.serverNow === "number");

  const SECRET = `live-verify-${Date.now()}`;
  ws.send(JSON.stringify({ type: "chat_send", tempId: "tmp-1", text: SECRET }));
  const chatMsg = await waitFor((m) => m.type === "chat_message" && m.message?.text === SECRET);
  check("WS chat_send -> chat_message broadcast", Boolean(chatMsg), `seq=${chatMsg?.message?.seq}`);

  const hist = await api(`/api/rooms/${ROOM}/messages?limit=10`, { cookie: tester.cookie });
  check(
    "REST history returns decrypted message",
    hist.status === 200 && hist.data?.messages?.some((m) => m.text === SECRET)
  );
  const search = await api(`/api/rooms/${ROOM}/search?q=${encodeURIComponent(SECRET)}&limit=10`, {
    cookie: tester.cookie
  });
  check(
    "REST search finds the message (blind index)",
    search.status === 200 && search.data?.messages?.some((m) => m.text === SECRET)
  );

  // Playback: owner plays the item, tester's socket should receive a playback state.
  const playRest = await api(`/api/rooms/${ROOM}/playlist/${item?.id}/play`, {
    method: "POST",
    body: {},
    cookie: admin.cookie
  });
  check("owner starts playback via REST (200)", playRest.status === 200);
  const pb = await waitFor((m) => m.type === "playback" && m.currentItemId === item?.id);
  check(
    "WS playback broadcast with seq + serverNow",
    Boolean(pb) && typeof pb?.seq === "number" && typeof pb?.serverNow === "number",
    `seq=${pb?.seq}`
  );

  // Non-leader cannot issue commands (silently ignored over WS; REST returns 403).
  const denied = await api(`/api/rooms/${ROOM}/playback`, {
    method: "POST",
    body: { command: "pause" },
    cookie: tester.cookie
  });
  check("non-leader playback command rejected over REST (403)", denied.status === 403);

  // Delete own message over REST; expect chat_deleted broadcast and empty history.
  const del = await api(`/api/rooms/${ROOM}/messages/${chatMsg?.message?.id}`, {
    method: "DELETE",
    cookie: tester.cookie
  });
  check("author deletes message (200)", del.status === 200);
  const delEvent = await waitFor((m) => m.type === "chat_deleted" && m.id === chatMsg?.message?.id);
  check("chat_deleted broadcast received", Boolean(delEvent));
  const histAfter = await api(`/api/rooms/${ROOM}/messages?limit=10`, { cookie: tester.cookie });
  check(
    "deleted message gone from history",
    !histAfter.data?.messages?.some((m) => m.id === chatMsg?.message?.id)
  );

  ws.close();

  // Logout invalidates the session
  const logout = await api("/api/auth/logout", { method: "POST", cookie: outsider.cookie });
  check("logout 200", logout.status === 200);
  const afterLogout = await api("/api/auth/me", { cookie: outsider.cookie });
  check("logged-out cookie rejected (401)", afterLogout.status === 401);

  // Cleanup: delete the throwaway room (crypto-shreds chat state).
  const roomDel = await api(`/api/admin/rooms/${ROOM}`, { method: "DELETE", cookie: admin.cookie });
  check("admin deletes test room (200)", roomDel.status === 200);

  console.log(`\n${failures === 0 ? "ALL CHECKS PASSED" : `${failures} CHECK(S) FAILED`}\n`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error("Verification crashed:", err);
  process.exit(1);
});
