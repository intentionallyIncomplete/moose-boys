import { describe, expect, it, vi } from "vitest";
import worker from "../src/index";
import { env as rawEnv } from "cloudflare:test";
import type { Env } from "../src/env";

/**
 * Log-capture test (ARD §9 #8): run a message send + search through the Worker and
 * assert that the message text and the search query never appear in any log call.
 * (The RoomDO itself only logs ids/events on decrypt failure; all request logging is here.)
 */

const db = (rawEnv as unknown as { DB: D1Database }).DB;
const testEnv = rawEnv as unknown as Env;

describe("no plaintext in logs (ARD §9 #8)", () => {
  it("message text and search query never reach console output", async () => {
    const now = Date.now();
    await db
      .prepare(
        "INSERT INTO users (id, username, display_name, password_hash, password_salt, password_iters, role, created_at) VALUES (7, 'logger', 'logger', 'x', 'x', 1, 'owner', ?)"
      )
      .bind(now)
      .run();
    await db
      .prepare(
        "INSERT INTO rooms (id, name, created_by, created_at) VALUES ('logroom', 'Log Room', 7, ?)"
      )
      .bind(now)
      .run();
    await db
      .prepare(
        "INSERT INTO room_members (room_id, user_id, role, joined_at) VALUES ('logroom', 7, 'owner', ?)"
      )
      .bind(now)
      .run();

    // Forge a valid session cookie so the Worker accepts the requests.
    const { randomToken } = await import("../src/crypto/encoding");
    const { signSessionJwt } = await import("../src/crypto/jwt");
    const nowSec = Math.floor(now / 1000);
    const jti = randomToken(16);
    const jwt = await signSessionJwt(
      { sub: 7, username: "logger", jti, iat: nowSec, exp: nowSec + 3600 },
      testEnv.SESSION_SECRET
    );
    await db
      .prepare("INSERT INTO sessions (jti, user_id, created_at, expires_at) VALUES (?, 7, ?, ?)")
      .bind(jti, now, (nowSec + 3600) * 1000)
      .run();
    const cookie = `__Host-session=${jwt}`;

    const captured: string[] = [];
    const spies = [
      vi
        .spyOn(console, "log")
        .mockImplementation((...args: unknown[]) => captured.push(args.map(String).join(" "))),
      vi
        .spyOn(console, "warn")
        .mockImplementation((...args: unknown[]) => captured.push(args.map(String).join(" "))),
      vi
        .spyOn(console, "error")
        .mockImplementation((...args: unknown[]) => captured.push(args.map(String).join(" "))),
      vi
        .spyOn(console, "info")
        .mockImplementation((...args: unknown[]) => captured.push(args.map(String).join(" ")))
    ];

    const SECRET_TEXT = "TOP-SECRET-MESSAGE-TEXT-xyz";
    const SECRET_QUERY = "SECRETSEARCHQUERY";
    const headers = {
      "Content-Type": "application/json",
      Origin: "https://badmovies.party",
      "X-Requested-With": "fetch",
      Cookie: cookie,
      "CF-Connecting-IP": "[IP_ADDRESS]"
    };
    try {
      const sendRes = await worker.fetch(
        new Request("https://badmovies.party/api/rooms/logroom/messages", {
          method: "POST",
          headers,
          body: JSON.stringify({ text: SECRET_TEXT })
        }),
        testEnv
      );
      expect(sendRes.status).toBe(201);

      const searchRes = await worker.fetch(
        new Request(`https://badmovies.party/api/rooms/logroom/search?q=${SECRET_QUERY}`, {
          headers: { ...headers, Cookie: cookie }
        }),
        testEnv
      );
      expect(searchRes.status).toBe(200);

      const delRes = await worker.fetch(
        new Request(
          `https://badmovies.party/api/rooms/logroom/messages/${((await sendRes.json()) as { message: { id: string } }).message.id}`,
          { method: "DELETE", headers, body: undefined }
        ),
        testEnv
      );
      expect(delRes.status).toBe(200);
    } finally {
      for (const spy of spies) spy.mockRestore();
    }

    const allLogs = captured.join("\n");
    expect(allLogs).not.toContain(SECRET_TEXT);
    expect(allLogs).not.toContain(SECRET_QUERY);
    expect(allLogs).not.toContain("TOP-SECRET");
  });
});
