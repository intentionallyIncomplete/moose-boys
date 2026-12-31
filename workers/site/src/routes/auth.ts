import {
  AUTH_FAILURE_LIMIT,
  AUTH_FAILURE_PAUSE_MS,
  AUTH_FAILURE_WINDOW_MS,
  AUTH_RATE_LIMIT_PER_MINUTE,
  RESET_TOKEN_BYTES,
  RESET_TOKEN_TTL_MS,
  checkPassword,
  isValidEmail,
  isValidUsername,
  type LoginResponse,
  type MeResponse,
  type Profile,
  type Room
} from "@moose-boys/shared";
import type { DbUser, Env, RequestUser } from "../env";
import { hashPassword, verifyPassword } from "../crypto/password";
import { randomToken, hmacSha256Hex } from "../crypto/encoding";
import { json, readJson, clientIp } from "../http";
import {
  clearSessionCookie,
  getAuth,
  hashInviteCode,
  hashResetToken,
  issueSession,
  revokeAllUserSessions,
  revokeSession,
  sessionCookie,
  toRequestUser,
  toSessionUser
} from "../auth/session";

async function underRateLimit(env: Env, request: Request, route: string): Promise<boolean> {
  const now = Date.now();
  const ipKey = await hmacSha256Hex(env.SESSION_SECRET, clientIp(request));
  const key = `rl:${route}:${ipKey}`;
  const row = await env.DB.prepare(
    "SELECT COUNT(*) AS c FROM auth_failures WHERE key = ? AND ts > ?"
  )
    .bind(key, now - 60_000)
    .first<{ c: number }>();
  return (row?.c ?? 0) < AUTH_RATE_LIMIT_PER_MINUTE;
}

async function recordRateHit(env: Env, request: Request, route: string): Promise<void> {
  const now = Date.now();
  const ipKey = await hmacSha256Hex(env.SESSION_SECRET, clientIp(request));
  await env.DB.prepare("INSERT INTO auth_failures (key, ts) VALUES (?, ?)")
    .bind(`rl:${route}:${ipKey}`, now)
    .run();
  await env.DB.prepare("DELETE FROM auth_failures WHERE ts < ?")
    .bind(now - 24 * 3600_000)
    .run();
}

interface FailureState {
  count: number;
  lastTs: number;
}

async function failureState(env: Env, key: string, now: number): Promise<FailureState> {
  const row = await env.DB.prepare(
    "SELECT COUNT(*) AS c, COALESCE(MAX(ts), 0) AS last FROM auth_failures WHERE key = ? AND ts > ?"
  )
    .bind(key, now - AUTH_FAILURE_WINDOW_MS)
    .first<{ c: number; last: number }>();
  return { count: row?.c ?? 0, lastTs: row?.last ?? 0 };
}

async function recordFailure(env: Env, key: string, now: number): Promise<void> {
  await env.DB.prepare("INSERT INTO auth_failures (key, ts) VALUES (?, ?)").bind(key, now).run();
  await env.DB.prepare("DELETE FROM auth_failures WHERE ts < ?")
    .bind(now - AUTH_FAILURE_WINDOW_MS - 60_000)
    .run();
}

async function clearFailures(env: Env, key: string): Promise<void> {
  await env.DB.prepare("DELETE FROM auth_failures WHERE key = ?").bind(key).run();
}

export async function handleAuth(
  request: Request,
  env: Env,
  path: string,
  method: string
): Promise<Response | null> {
  if (path === "/api/auth/register" && method === "POST") return handleRegister(request, env);
  if (path === "/api/auth/login" && method === "POST") return handleLogin(request, env);
  if (path === "/api/auth/logout" && method === "POST") return handleLogout(request, env);
  if (path === "/api/auth/me" && method === "GET") return handleMe(request, env);
  if (path === "/api/auth/profile" && method === "GET") return handleGetProfile(request, env);
  if (path === "/api/auth/profile" && method === "PATCH") return handlePatchProfile(request, env);
  if (path === "/api/auth/password" && method === "POST") return handleChangePassword(request, env);
  if (path === "/api/auth/forgot" && method === "POST") return handleForgot(request, env);
  if (path === "/api/auth/reset" && method === "POST") return handleReset(request, env);
  return null;
}

function profileOf(user: RequestUser): Profile {
  return {
    id: user.id,
    username: user.username,
    displayName: user.displayName,
    role: user.role,
    email: user.email,
    createdAt: user.createdAt
  };
}

async function handleGetProfile(request: Request, env: Env): Promise<Response> {
  const auth = await getAuth(request, env);
  if (!auth) return json({ error: "Not authenticated." }, 401);
  return json(profileOf(auth.user));
}

async function handlePatchProfile(request: Request, env: Env): Promise<Response> {
  const auth = await getAuth(request, env);
  if (!auth) return json({ error: "Not authenticated." }, 401);
  const body = await readJson<{ username?: unknown; displayName?: unknown; email?: unknown }>(
    request
  );
  if (!body) return json({ error: "Invalid request body." }, 400);

  const updates: string[] = [];
  const values: unknown[] = [];

  if (body.username !== undefined) {
    if (typeof body.username !== "string") return json({ error: "Username must be text." }, 400);
    const username = body.username.trim();
    if (!isValidUsername(username)) {
      return json({ error: "Username must be 3–20 characters: letters, digits, underscore." }, 400);
    }
    if (username.toLowerCase() !== auth.user.username.toLowerCase()) {
      const taken = await env.DB.prepare(
        "SELECT id FROM users WHERE username = ? COLLATE NOCASE AND id <> ?"
      )
        .bind(username, auth.user.id)
        .first();
      if (taken) return json({ error: "That username is already taken." }, 409);
      updates.push("username = ?");
      values.push(username);
    }
  }

  if (body.displayName !== undefined) {
    if (typeof body.displayName !== "string")
      return json({ error: "Display name must be text." }, 400);
    const displayName = body.displayName.trim();
    if (displayName.length < 1 || displayName.length > 40) {
      return json({ error: "Display name must be 1–40 characters." }, 400);
    }
    if (
      [...displayName].some((ch) => {
        const code = ch.codePointAt(0) ?? 0;
        return code < 0x20 || code === 0x7f;
      })
    ) {
      return json({ error: "Display name contains invalid characters." }, 400);
    }
    updates.push("display_name = ?");
    values.push(displayName);
  }

  if (body.email !== undefined) {
    if (body.email === null || body.email === "") {
      // Clearing is allowed; no email means admin-assisted recovery only.
      if (auth.user.email !== null) {
        updates.push("email = NULL", "email_verified = 0");
      }
    } else {
      if (!isValidEmail(body.email)) return json({ error: "Invalid email address." }, 400);
      const email = body.email.trim().toLowerCase();
      const taken = await env.DB.prepare(
        "SELECT id FROM users WHERE email = ? COLLATE NOCASE AND id <> ?"
      )
        .bind(email, auth.user.id)
        .first();
      if (taken) return json({ error: "That email is already in use." }, 409);
      if (email !== auth.user.email) {
        updates.push("email = ?", "email_verified = 0");
        values.push(email);
      }
    }
  }

  if (updates.length === 0) {
    return json({ error: "Nothing to update." }, 400);
  }
  values.push(auth.user.id);
  await env.DB.prepare(`UPDATE users SET ${updates.join(", ")} WHERE id = ?`)
    .bind(...values)
    .run();
  const row = await env.DB.prepare("SELECT * FROM users WHERE id = ?")
    .bind(auth.user.id)
    .first<DbUser>();
  return json(profileOf(toRequestUser(row!)));
}

async function handleChangePassword(request: Request, env: Env): Promise<Response> {
  const auth = await getAuth(request, env);
  if (!auth) return json({ error: "Not authenticated." }, 401);
  if (!(await underRateLimit(env, request, "password"))) {
    return json({ error: "Too many requests. Try again shortly." }, 429);
  }
  await recordRateHit(env, request, "password");
  const body = await readJson<{ currentPassword?: unknown; newPassword?: unknown }>(request);
  if (!body || typeof body.currentPassword !== "string" || typeof body.newPassword !== "string") {
    return json({ error: "Current and new password are required." }, 400);
  }
  const row = await env.DB.prepare("SELECT * FROM users WHERE id = ?")
    .bind(auth.user.id)
    .first<DbUser>();
  if (!row) return json({ error: "Not authenticated." }, 401);
  const ok = await verifyPassword(
    body.currentPassword,
    row.password_hash,
    row.password_salt,
    row.password_iters
  );
  if (!ok) return json({ error: "Current password is incorrect." }, 401);
  if (body.newPassword === body.currentPassword) {
    return json({ error: "New password must be different from the current one." }, 400);
  }
  const check = checkPassword(body.newPassword, row.username);
  if (!check.ok) return json({ error: check.reason }, 400);

  const pw = await hashPassword(body.newPassword);
  await env.DB.prepare(
    "UPDATE users SET password_hash = ?, password_salt = ?, password_iters = ? WHERE id = ?"
  )
    .bind(pw.hash, pw.salt, pw.iterations, row.id)
    .run();
  // Sign out every other session; keep the one making this change.
  await env.DB.prepare("DELETE FROM sessions WHERE user_id = ? AND jti <> ?")
    .bind(row.id, auth.jti)
    .run();
  return json({ ok: true });
}

async function handleRegister(request: Request, env: Env): Promise<Response> {
  if (!(await underRateLimit(env, request, "register"))) {
    return json({ error: "Too many requests. Try again shortly." }, 429);
  }
  await recordRateHit(env, request, "register");
  const body = await readJson<{
    username?: string;
    password?: string;
    inviteCode?: string;
    email?: string;
  }>(request);
  if (!body) return json({ error: "Invalid request body." }, 400);
  const username = typeof body.username === "string" ? body.username.trim() : "";
  if (!isValidUsername(username)) {
    return json({ error: "Username must be 3–20 characters: letters, digits, underscore." }, 400);
  }
  const passwordCheck = checkPassword(body.password, username);
  if (!passwordCheck.ok) return json({ error: passwordCheck.reason }, 400);
  const password = body.password as string;
  let email: string | null = null;
  if (body.email !== undefined && body.email !== null && body.email !== "") {
    if (!isValidEmail(body.email)) return json({ error: "Invalid email address." }, 400);
    email = body.email.trim().toLowerCase();
  }
  const inviteCode = typeof body.inviteCode === "string" ? body.inviteCode.trim() : "";
  if (!inviteCode) return json({ error: "An invite code is required." }, 400);
  const codeHash = await hashInviteCode(inviteCode);

  const existing = await env.DB.prepare("SELECT id FROM users WHERE username = ? COLLATE NOCASE")
    .bind(username)
    .first();
  if (existing) return json({ error: "That username is already taken." }, 409);
  if (email) {
    const emailTaken = await env.DB.prepare("SELECT id FROM users WHERE email = ? COLLATE NOCASE")
      .bind(email)
      .first();
    if (emailTaken) return json({ error: "That email is already in use." }, 409);
  }

  const pw = await hashPassword(password);
  const now = Date.now();
  const invite = await env.DB.prepare("SELECT room_id FROM invite_codes WHERE code_hash = ?")
    .bind(codeHash)
    .first<{ room_id: string | null }>();
  if (!invite) return json({ error: "Invalid or expired invite code." }, 400);

  const consumed = await env.DB.prepare(
    `UPDATE invite_codes SET uses = uses + 1
     WHERE code_hash = ? AND uses < max_uses AND (expires_at IS NULL OR expires_at > ?)`
  )
    .bind(codeHash, now)
    .run();
  if ((consumed.meta?.changes ?? 0) !== 1) {
    return json({ error: "Invalid or expired invite code." }, 400);
  }

  let userId: number;
  try {
    const inserted = await env.DB.prepare(
      `INSERT INTO users (username, display_name, password_hash, password_salt, password_iters, email, email_verified, role, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 0, 'user', ?) RETURNING id`
    )
      .bind(username, username, pw.hash, pw.salt, pw.iterations, email, now)
      .first<{ id: number }>();
    userId = inserted!.id;
  } catch {
    await env.DB.prepare("UPDATE invite_codes SET uses = uses - 1 WHERE code_hash = ? AND uses > 0")
      .bind(codeHash)
      .run();
    return json({ error: "That username or email is already taken." }, 409);
  }

  if (invite.room_id) {
    const room = await env.DB.prepare("SELECT id FROM rooms WHERE id = ?")
      .bind(invite.room_id)
      .first();
    if (room) {
      await env.DB.prepare(
        "INSERT OR IGNORE INTO room_members (room_id, user_id, role, joined_at) VALUES (?, ?, 'member', ?)"
      )
        .bind(invite.room_id, userId, now)
        .run();
    }
  }

  const userRow = await env.DB.prepare("SELECT * FROM users WHERE id = ?")
    .bind(userId)
    .first<DbUser>();
  const user = toRequestUser(userRow!);
  const session = await issueSession(env, request, user);
  return json({ user: toSessionUser(user) }, 201, { "Set-Cookie": sessionCookie(session.jwt) });
}

async function handleLogin(request: Request, env: Env): Promise<Response> {
  if (!(await underRateLimit(env, request, "login"))) {
    return json({ error: "Too many requests. Try again shortly." }, 429);
  }
  await recordRateHit(env, request, "login");
  const body = await readJson<{ username?: string; password?: string }>(request);
  if (!body || typeof body.username !== "string" || typeof body.password !== "string") {
    return json({ error: "Invalid username or password." }, 401);
  }
  const username = body.username.trim();
  const password = body.password;
  const now = Date.now();
  const ipKey = await hmacSha256Hex(env.SESSION_SECRET, clientIp(request));
  const userKey = `fail:u:${username.toLowerCase()}`;
  const ipFailKey = `fail:ip:${ipKey}`;

  for (const key of [userKey, ipFailKey]) {
    const state = await failureState(env, key, now);
    if (state.count >= AUTH_FAILURE_LIMIT && now - state.lastTs < AUTH_FAILURE_PAUSE_MS) {
      return json(
        { error: "Invalid username or password. Please wait a moment and try again." },
        429
      );
    }
  }

  const row = await env.DB.prepare("SELECT * FROM users WHERE username = ? COLLATE NOCASE")
    .bind(username)
    .first<DbUser>();
  const genericError = "Invalid username or password.";
  if (!row || row.banned_at !== null) {
    await recordFailure(env, userKey, now);
    await recordFailure(env, ipFailKey, now);
    return json({ error: genericError }, 401);
  }
  const ok = await verifyPassword(
    password,
    row.password_hash,
    row.password_salt,
    row.password_iters
  );
  if (!ok) {
    await recordFailure(env, userKey, now);
    await recordFailure(env, ipFailKey, now);
    return json({ error: genericError }, 401);
  }

  await clearFailures(env, userKey);
  const user = toRequestUser(row);
  const session = await issueSession(env, request, user);
  await env.DB.prepare("UPDATE users SET last_login_at = ? WHERE id = ?").bind(now, row.id).run();
  const payload: LoginResponse = { user: toSessionUser(user) };
  return json(payload, 200, { "Set-Cookie": sessionCookie(session.jwt) });
}

async function handleLogout(request: Request, env: Env): Promise<Response> {
  const auth = await getAuth(request, env);
  if (auth) await revokeSession(env, auth.jti);
  return json({ ok: true }, 200, { "Set-Cookie": clearSessionCookie() });
}

async function handleMe(request: Request, env: Env): Promise<Response> {
  const auth = await getAuth(request, env);
  if (!auth) return json({ error: "Not authenticated." }, 401);
  const rooms = await env.DB.prepare(
    `SELECT r.id, r.name, r.created_by, r.created_at FROM rooms r
     JOIN room_members m ON m.room_id = r.id WHERE m.user_id = ? ORDER BY r.created_at ASC`
  )
    .bind(auth.user.id)
    .all<{ id: string; name: string; created_by: number; created_at: number }>();
  const mapped: Room[] = (rooms.results ?? []).map((r) => ({
    id: r.id,
    name: r.name,
    createdBy: r.created_by,
    createdAt: r.created_at
  }));
  const payload: MeResponse = { user: toSessionUser(auth.user), rooms: mapped };
  return json(payload);
}

async function handleForgot(request: Request, env: Env): Promise<Response> {
  if (!(await underRateLimit(env, request, "forgot"))) {
    return json({ error: "Too many requests. Try again shortly." }, 429);
  }
  await recordRateHit(env, request, "forgot");
  const body = await readJson<{ email?: string }>(request);
  const email = typeof body?.email === "string" ? body.email.trim().toLowerCase() : "";
  // Always 202 with the same body — never reveal whether the address is registered.
  if (isValidEmail(email)) {
    const user = await env.DB.prepare("SELECT id, email FROM users WHERE email = ? COLLATE NOCASE")
      .bind(email)
      .first<{ id: number; email: string | null }>();
    if (user) {
      const now = Date.now();
      const token = randomToken(RESET_TOKEN_BYTES);
      await env.DB.prepare(
        "INSERT INTO password_resets (token_hash, user_id, created_at, expires_at, used_at) VALUES (?, ?, ?, ?, NULL)"
      )
        .bind(await hashResetToken(token), user.id, now, now + RESET_TOKEN_TTL_MS)
        .run();
      await sendResetEmail(env, email, token);
    }
  }
  return json({ ok: true }, 202);
}

async function sendResetEmail(env: Env, email: string, token: string): Promise<void> {
  const origin = env.SITE_ORIGIN;
  const host = new URL(origin).hostname;
  const link = `${origin}/reset?token=${encodeURIComponent(token)}`;
  const subject = "Reset your Moose Boys password";
  const text = `Use this link within 30 minutes to reset your password:\n${link}\n\nIf you did not request this, ignore this email.`;
  try {
    // Preferred: Cloudflare Email Service binding (send_email in wrangler.jsonc).
    if (env.EMAIL) {
      const result = await env.EMAIL.send({
        from: { name: "Moose Boys", email: `noreply@${host}` },
        to: email,
        subject,
        text
      });
      // Log the delivery summary only; never the recipient address.
      console.info(
        JSON.stringify({
          level: "info",
          event: "reset_email_sent",
          messageId: result?.messageId ?? null,
          delivered: Array.isArray(result?.delivered) ? result.delivered.length : null,
          bounced: Array.isArray(result?.permanent_bounces) ? result.permanent_bounces.length : null
        })
      );
      return;
    }
    // Fallback: Resend, only if an API key is configured.
    if (env.RESEND_API_KEY) {
      await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${env.RESEND_API_KEY}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          from: `Moose Boys <noreply@${host}>`,
          to: [email],
          subject,
          text
        })
      });
    }
  } catch (err) {
    // Never log the recipient address. /forgot still returns 202 (no account enumeration).
    const code =
      err && typeof err === "object" && "code" in err
        ? String((err as { code: unknown }).code)
        : null;
    console.warn(
      JSON.stringify({
        level: "warn",
        event: "reset_email_failed",
        code,
        error: err instanceof Error ? err.message : "unknown"
      })
    );
  }
}

async function handleReset(request: Request, env: Env): Promise<Response> {
  if (!(await underRateLimit(env, request, "reset"))) {
    return json({ error: "Too many requests. Try again shortly." }, 429);
  }
  await recordRateHit(env, request, "reset");
  const body = await readJson<{ token?: string; password?: string }>(request);
  if (!body || typeof body.token !== "string") {
    return json({ error: "Invalid or expired reset link." }, 400);
  }
  const now = Date.now();
  const tokenHash = await hashResetToken(body.token);
  const resetRow = await env.DB.prepare(
    "SELECT user_id FROM password_resets WHERE token_hash = ? AND used_at IS NULL AND expires_at > ?"
  )
    .bind(tokenHash, now)
    .first<{ user_id: number }>();
  if (!resetRow) return json({ error: "Invalid or expired reset link." }, 400);

  const userRow = await env.DB.prepare("SELECT * FROM users WHERE id = ?")
    .bind(resetRow.user_id)
    .first<DbUser>();
  if (!userRow) return json({ error: "Invalid or expired reset link." }, 400);
  const pwCheck = checkPassword(body.password, userRow.username);
  if (!pwCheck.ok) return json({ error: pwCheck.reason }, 400);

  const pw = await hashPassword(body.password as string);
  const consumed = await env.DB.prepare(
    "UPDATE password_resets SET used_at = ? WHERE token_hash = ? AND used_at IS NULL"
  )
    .bind(now, tokenHash)
    .run();
  if ((consumed.meta?.changes ?? 0) !== 1) {
    return json({ error: "Invalid or expired reset link." }, 400);
  }
  await env.DB.prepare(
    "UPDATE users SET password_hash = ?, password_salt = ?, password_iters = ?, email_verified = 1 WHERE id = ?"
  )
    .bind(pw.hash, pw.salt, pw.iterations, userRow.id)
    .run();
  await revokeAllUserSessions(env, userRow.id);
  return json({ ok: true }, 200, { "Set-Cookie": clearSessionCookie() });
}
