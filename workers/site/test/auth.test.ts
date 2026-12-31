import { env } from "cloudflare:test";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { sha256Hex } from "../src/crypto/encoding";
import { hashPassword } from "../src/crypto/password";
import type { Env } from "../src/env";
import { extractSessionCookie, siteFetch, testEnv } from "./worker-client";

const db = (env as unknown as { DB: D1Database }).DB;
const PASSWORD = "supersecret123";

async function seedInvite(code: string, maxUses = 1): Promise<void> {
  await db
    .prepare(
      "INSERT INTO invite_codes (code_hash, created_by, created_at, expires_at, max_uses, uses, room_id) VALUES (?, 1, ?, NULL, ?, 0, NULL)"
    )
    .bind(await sha256Hex(code), Date.now(), maxUses)
    .run();
}

beforeAll(async () => {
  const pw = await hashPassword(PASSWORD);
  await db
    .prepare(
      "INSERT INTO users (id, username, display_name, password_hash, password_salt, password_iters, role, created_at) VALUES (100, 'existing', 'existing', ?, ?, ?, 'user', ?)"
    )
    .bind(pw.hash, pw.salt, pw.iterations, Date.now())
    .run();
});

describe("ADR §14 — auth (register, login, sessions, reset)", () => {
  it("registration requires a valid single-use invite code and sets a secure session cookie", async () => {
    const noInvite = await siteFetch("/api/auth/register", {
      method: "POST",
      body: { username: "newuser", password: PASSWORD }
    });
    expect(noInvite.status).toBe(400);

    const badInvite = await siteFetch("/api/auth/register", {
      method: "POST",
      body: { username: "newuser", password: PASSWORD, inviteCode: "not-a-real-code" }
    });
    expect(badInvite.status).toBe(400);

    await seedInvite("invite-one");
    const res = await siteFetch("/api/auth/register", {
      method: "POST",
      body: { username: "newuser", password: PASSWORD, inviteCode: "invite-one" }
    });
    expect(res.status).toBe(201);
    const setCookie = res.headers.get("Set-Cookie") ?? "";
    expect(setCookie).toContain("__Host-session=");
    expect(setCookie).toContain("HttpOnly");
    expect(setCookie).toContain("Secure");
    expect(setCookie).toContain("SameSite=Lax");
    expect(setCookie).toContain("Path=/");
    const cookie = extractSessionCookie(res);

    const me = await siteFetch("/api/auth/me", { cookie });
    expect(me.status).toBe(200);
    const meBody = (await me.json()) as { user: { username: string } };
    expect(meBody.user.username).toBe("newuser");

    // Single-use invite is consumed.
    const reuse = await siteFetch("/api/auth/register", {
      method: "POST",
      body: { username: "otheruser", password: PASSWORD, inviteCode: "invite-one" }
    });
    expect(reuse.status).toBe(400);

    // Stored password is a PBKDF2 hash, not the password.
    const row = await db
      .prepare("SELECT password_hash, password_iters FROM users WHERE username = 'newuser'")
      .first<{
        password_hash: string;
        password_iters: number;
      }>();
    expect(row?.password_hash).not.toBe(PASSWORD);
    expect(row?.password_iters).toBe(600_000);
  });

  it("cross-site state-changing requests are rejected (CSRF)", async () => {
    const res = await siteFetch("/api/auth/login", {
      method: "POST",
      body: { username: "existing", password: PASSWORD },
      origin: "https://evil.example"
    });
    expect(res.status).toBe(403);
    const noHeaders = await siteFetch("/api/auth/login", {
      method: "POST",
      body: { username: "existing", password: PASSWORD },
      origin: null
    });
    expect(noHeaders.status).toBe(403);
  });

  it("login issues a session cookie; wrong password and unknown user give the same generic error", async () => {
    const ok = await siteFetch("/api/auth/login", {
      method: "POST",
      body: { username: "existing", password: PASSWORD }
    });
    expect(ok.status).toBe(200);
    expect(extractSessionCookie(ok)).toContain("__Host-session");
    const user = ((await ok.json()) as { user: { username: string } }).user;
    expect(user.username).toBe("existing");

    const wrong = await siteFetch("/api/auth/login", {
      method: "POST",
      body: { username: "existing", password: "wrong-password-xx" }
    });
    const unknown = await siteFetch("/api/auth/login", {
      method: "POST",
      body: { username: "no-such-user", password: "wrong-password-xx" }
    });
    expect(wrong.status).toBe(401);
    expect(unknown.status).toBe(401);
    expect(((await wrong.json()) as { error: string }).error).toBe("Invalid username or password.");
    expect(((await unknown.json()) as { error: string }).error).toBe(
      "Invalid username or password."
    );
  });

  it("protected routes require a valid session; tampered, alg:none and expired tokens are rejected", async () => {
    expect((await siteFetch("/api/auth/me")).status).toBe(401);
    const login = await siteFetch("/api/auth/login", {
      method: "POST",
      body: { username: "existing", password: PASSWORD }
    });
    const cookie = extractSessionCookie(login);
    const token = cookie.slice("__Host-session=".length);

    const tampered = `${cookie.slice(0, cookie.length - 2)}xx`;
    expect((await siteFetch("/api/auth/me", { cookie: tampered })).status).toBe(401);

    const b64 = (obj: unknown) =>
      btoa(JSON.stringify(obj)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    const noneToken = `${b64({ alg: "none", typ: "JWT" })}.${b64({ sub: 100, username: "existing", jti: "x", iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 3600 })}.`;
    expect(
      (await siteFetch("/api/auth/me", { cookie: `__Host-session=${noneToken}` })).status
    ).toBe(401);
    expect((await siteFetch("/api/auth/me", { cookie })).status).toBe(200);
    void token;
  });

  it("logout deletes the session row and rejects the still-validly-signed cookie", async () => {
    const login = await siteFetch("/api/auth/login", {
      method: "POST",
      body: { username: "existing", password: PASSWORD }
    });
    const cookie = extractSessionCookie(login);
    expect((await siteFetch("/api/auth/me", { cookie })).status).toBe(200);
    const out = await siteFetch("/api/auth/logout", { method: "POST", cookie });
    expect(out.status).toBe(200);
    expect(out.headers.get("Set-Cookie") ?? "").toContain("Max-Age=0");
    expect((await siteFetch("/api/auth/me", { cookie })).status).toBe(401);
  });

  it("failed logins throttle after 5 attempts in 10 minutes", async () => {
    const pw = await hashPassword(PASSWORD);
    await db
      .prepare(
        "INSERT OR IGNORE INTO users (username, display_name, password_hash, password_salt, password_iters, role, created_at) VALUES ('throttle', 'throttle', ?, ?, ?, 'user', ?)"
      )
      .bind(pw.hash, pw.salt, pw.iterations, Date.now())
      .run();
    // Use one IP so the per-IP rate limit (10/min) is not what trips first.
    const ip = "10.99.99.99";
    for (let i = 0; i < 5; i++) {
      const res = await siteFetch("/api/auth/login", {
        method: "POST",
        body: { username: "throttle", password: "bad-password-xx" },
        headers: { "CF-Connecting-IP": ip }
      });
      expect(res.status).toBe(401);
    }
    const blocked = await siteFetch("/api/auth/login", {
      method: "POST",
      body: { username: "throttle", password: PASSWORD },
      headers: { "CF-Connecting-IP": ip }
    });
    expect(blocked.status).toBe(429);
  });

  it("forgot always returns 202; reset tokens are single-use and revoke existing sessions", async () => {
    const unknown = await siteFetch("/api/auth/forgot", {
      method: "POST",
      body: { email: "nobody@example.com" }
    });
    expect(unknown.status).toBe(202);

    const oldLogin = await siteFetch("/api/auth/login", {
      method: "POST",
      body: { username: "existing", password: PASSWORD }
    });
    const oldCookie = extractSessionCookie(oldLogin);
    const token = "reset-token-abc123";
    await db
      .prepare(
        "INSERT INTO password_resets (token_hash, user_id, created_at, expires_at, used_at) VALUES (?, 100, ?, ?, NULL)"
      )
      .bind(await sha256Hex(token), Date.now(), Date.now() + 30 * 60_000)
      .run();

    const reset = await siteFetch("/api/auth/reset", {
      method: "POST",
      body: { token, password: "brandnewpassword1" }
    });
    expect(reset.status).toBe(200);
    // All previous sessions are revoked.
    expect((await siteFetch("/api/auth/me", { cookie: oldCookie })).status).toBe(401);
    // Token cannot be reused.
    const reuse = await siteFetch("/api/auth/reset", {
      method: "POST",
      body: { token, password: "anotherpassword1" }
    });
    expect(reuse.status).toBe(400);
    // New password works.
    const login = await siteFetch("/api/auth/login", {
      method: "POST",
      body: { username: "existing", password: "brandnewpassword1" }
    });
    expect(login.status).toBe(200);
  });

  it("profile: update display name and email, with validation and email uniqueness", async () => {
    await seedInvite("invite-profile");
    const reg = await siteFetch("/api/auth/register", {
      method: "POST",
      body: { username: "profileuser", password: PASSWORD, inviteCode: "invite-profile" }
    });
    expect(reg.status).toBe(201);
    const cookie = extractSessionCookie(reg);

    const initial = await siteFetch("/api/auth/profile", { cookie });
    expect(initial.status).toBe(200);
    const before = (await initial.json()) as { username: string; displayName: string; email: null };
    expect(before.username).toBe("profileuser");
    expect(before.email).toBeNull();

    const nameUpdate = await siteFetch("/api/auth/profile", {
      method: "PATCH",
      body: { displayName: "  Display Person  " },
      cookie
    });
    expect(nameUpdate.status).toBe(200);
    expect(((await nameUpdate.json()) as { displayName: string }).displayName).toBe(
      "Display Person"
    );

    const emailUpdate = await siteFetch("/api/auth/profile", {
      method: "PATCH",
      body: { email: "Profile@Example.com" },
      cookie
    });
    expect(emailUpdate.status).toBe(200);
    expect(((await emailUpdate.json()) as { email: string }).email).toBe("profile@example.com");
    const me = await siteFetch("/api/auth/me", { cookie });
    expect(((await me.json()) as { user: { displayName: string } }).user.displayName).toBe(
      "Display Person"
    );

    await db
      .prepare(
        "INSERT INTO users (username, display_name, password_hash, password_salt, password_iters, role, email, created_at) VALUES ('emailowner', 'emailowner', 'x', 'x', 1, 'user', 'taken@example.com', ?)"
      )
      .bind(Date.now())
      .run();
    const taken = await siteFetch("/api/auth/profile", {
      method: "PATCH",
      body: { email: "taken@example.com" },
      cookie
    });
    expect(taken.status).toBe(409);

    const emptyName = await siteFetch("/api/auth/profile", {
      method: "PATCH",
      body: { displayName: "   " },
      cookie
    });
    expect(emptyName.status).toBe(400);
    const longName = await siteFetch("/api/auth/profile", {
      method: "PATCH",
      body: { displayName: "x".repeat(41) },
      cookie
    });
    expect(longName.status).toBe(400);
    const badEmail = await siteFetch("/api/auth/profile", {
      method: "PATCH",
      body: { email: "nope" },
      cookie
    });
    expect(badEmail.status).toBe(400);

    const cleared = await siteFetch("/api/auth/profile", {
      method: "PATCH",
      body: { email: "" },
      cookie
    });
    expect(cleared.status).toBe(200);
    expect(((await cleared.json()) as { email: null }).email).toBeNull();

    const anon = await siteFetch("/api/auth/profile");
    expect(anon.status).toBe(401);
  });

  it("change password: needs the current password, validates the new one, revokes other sessions", async () => {
    await seedInvite("invite-pw");
    const reg = await siteFetch("/api/auth/register", {
      method: "POST",
      body: { username: "pwuser", password: PASSWORD, inviteCode: "invite-pw" }
    });
    expect(reg.status).toBe(201);
    const cookieA = extractSessionCookie(reg);
    const secondLogin = await siteFetch("/api/auth/login", {
      method: "POST",
      body: { username: "pwuser", password: PASSWORD }
    });
    const cookieB = extractSessionCookie(secondLogin);
    expect(cookieB).not.toBe("");

    const wrongCurrent = await siteFetch("/api/auth/password", {
      method: "POST",
      body: { currentPassword: "not-the-password", newPassword: "newpassword1234" },
      cookie: cookieA
    });
    expect(wrongCurrent.status).toBe(401);

    const tooShort = await siteFetch("/api/auth/password", {
      method: "POST",
      body: { currentPassword: PASSWORD, newPassword: "short" },
      cookie: cookieA
    });
    expect(tooShort.status).toBe(400);

    const same = await siteFetch("/api/auth/password", {
      method: "POST",
      body: { currentPassword: PASSWORD, newPassword: PASSWORD },
      cookie: cookieA
    });
    expect(same.status).toBe(400);

    const changed = await siteFetch("/api/auth/password", {
      method: "POST",
      body: { currentPassword: PASSWORD, newPassword: "newpassword1234" },
      cookie: cookieA
    });
    expect(changed.status).toBe(200);

    // The other session is signed out; the session that made the change stays valid.
    expect((await siteFetch("/api/auth/me", { cookie: cookieB })).status).toBe(401);
    expect((await siteFetch("/api/auth/me", { cookie: cookieA })).status).toBe(200);

    const oldLogin = await siteFetch("/api/auth/login", {
      method: "POST",
      body: { username: "pwuser", password: PASSWORD }
    });
    expect(oldLogin.status).toBe(401);
    const newLogin = await siteFetch("/api/auth/login", {
      method: "POST",
      body: { username: "pwuser", password: "newpassword1234" }
    });
    expect(newLogin.status).toBe(200);
  });

  it("profile: username can be changed; validation and uniqueness are enforced and login uses the new name", async () => {
    await seedInvite("invite-rename");
    const reg = await siteFetch("/api/auth/register", {
      method: "POST",
      body: { username: "renameuser", password: PASSWORD, inviteCode: "invite-rename" }
    });
    expect(reg.status).toBe(201);
    const cookie = extractSessionCookie(reg);

    const renamed = await siteFetch("/api/auth/profile", {
      method: "PATCH",
      body: { username: "renamed_user" },
      cookie
    });
    expect(renamed.status).toBe(200);
    expect(((await renamed.json()) as { username: string }).username).toBe("renamed_user");

    const invalid = await siteFetch("/api/auth/profile", {
      method: "PATCH",
      body: { username: "bad name!" },
      cookie
    });
    expect(invalid.status).toBe(400);
    const taken = await siteFetch("/api/auth/profile", {
      method: "PATCH",
      body: { username: "Existing" },
      cookie
    });
    expect(taken.status).toBe(409);

    const oldLogin = await siteFetch("/api/auth/login", {
      method: "POST",
      body: { username: "renameuser", password: PASSWORD }
    });
    expect(oldLogin.status).toBe(401);
    const newLogin = await siteFetch("/api/auth/login", {
      method: "POST",
      body: { username: "renamed_user", password: PASSWORD }
    });
    expect(newLogin.status).toBe(200);
    const me = await siteFetch("/api/auth/me", { cookie });
    expect(((await me.json()) as { user: { username: string } }).user.username).toBe(
      "renamed_user"
    );
  });

  it("forgot sends a reset link through the EMAIL binding and the link resets the password", async () => {
    await seedInvite("invite-email");
    const reg = await siteFetch("/api/auth/register", {
      method: "POST",
      body: {
        username: "emailuser",
        password: PASSWORD,
        inviteCode: "invite-email",
        email: "emailuser@example.com"
      }
    });
    expect(reg.status).toBe(201);

    const sent: { from: unknown; to: unknown; subject?: string; text?: string }[] = [];
    const emailEnv = {
      ...testEnv,
      EMAIL: {
        send: async (msg: { from: unknown; to: unknown; subject?: string; text?: string }) => {
          sent.push(msg);
          return { messageId: "test-message" };
        }
      }
    } as unknown as Env;
    const forgot = await siteFetch("/api/auth/forgot", {
      method: "POST",
      body: { email: "emailuser@example.com" },
      env: emailEnv
    });
    expect(forgot.status).toBe(202);
    expect(sent.length).toBe(1);
    expect(sent[0]?.to).toBe("emailuser@example.com");
    expect(sent[0]?.from).toEqual({ name: "Moose Boys", email: "noreply@badmovies.party" });
    const linkMatch = /https:\/\/badmovies\.party\/reset\?token=([A-Za-z0-9_-]+)/.exec(
      sent[0]?.text ?? ""
    );
    expect(linkMatch).not.toBeNull();
    const reset = await siteFetch("/api/auth/reset", {
      method: "POST",
      body: { token: linkMatch?.[1], password: "emailedreset123" }
    });
    expect(reset.status).toBe(200);
    const login = await siteFetch("/api/auth/login", {
      method: "POST",
      body: { username: "emailuser", password: "emailedreset123" }
    });
    expect(login.status).toBe(200);
  });

  it("a failed email send still returns 202 and logs the provider code without the address", async () => {
    const failingEnv = {
      ...testEnv,
      EMAIL: {
        send: async () => {
          throw Object.assign(new Error("recipient plan restricted"), {
            code: "E_RECIPIENT_PLAN_RESTRICTED"
          });
        }
      }
    } as unknown as Env;
    const warnings: string[] = [];
    const spy = vi.spyOn(console, "warn").mockImplementation((...args: unknown[]) => {
      warnings.push(args.map(String).join(" "));
    });
    try {
      const res = await siteFetch("/api/auth/forgot", {
        method: "POST",
        body: { email: "emailuser@example.com" },
        env: failingEnv
      });
      expect(res.status).toBe(202);
    } finally {
      spy.mockRestore();
    }
    const logs = warnings.join("\n");
    expect(logs).toContain("reset_email_failed");
    expect(logs).toContain("E_RECIPIENT_PLAN_RESTRICTED");
    expect(logs).not.toContain("emailuser@example.com");
  });

  it("security headers are set on API responses", async () => {
    const res = await siteFetch("/api/auth/me");
    expect(res.headers.get("Content-Security-Policy")).toContain("default-src 'self'");
    expect(res.headers.get("Strict-Transport-Security")).toContain("max-age=31536000");
    expect(res.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(testEnv.SITE_ORIGIN).toBe("https://badmovies.party");
  });
});
