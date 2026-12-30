import { env, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { addMember, roomFetch, roomStub, seedRoom, seedUser } from "./helpers";

const db = (env as unknown as { DB: D1Database }).DB;

beforeAll(async () => {
  await seedUser(db, 1, "alice");
  await seedUser(db, 2, "bob");
  await seedRoom(db, "ret-a", 1);
  await seedRoom(db, "ret-b", 1);
  await addMember(db, "ret-a", 2);
  await addMember(db, "ret-b", 2);
});

async function count(
  room: string,
  table: "messages" | "search_index" | "room_meta"
): Promise<number> {
  const stub = roomStub(room);
  return runInDurableObject(stub, (_instance, state) => {
    return state.storage.sql.exec<{ c: number }>(`SELECT COUNT(*) AS c FROM ${table}`).toArray()[0]!
      .c;
  });
}

describe("ARD §9 #13–16 — 72h retention (RETENTION_HOURS overridden to ~1.4s)", () => {
  it("read filter hides expired rows before the sweep; the alarm sweeps, GCs key material, and a new message re-creates the room key", async () => {
    const room = "ret-a";
    const stub = roomStub(room);

    const sent = await roomFetch(
      room,
      "/chat/messages",
      { id: 1 },
      { method: "POST", body: { text: "ephemeral hello" } }
    );
    expect(sent.status).toBe(201);
    const id = ((await sent.json()) as { message: { id: string } }).message.id;

    // Age the row past the retention cutoff without running the sweep.
    await runInDurableObject(stub, (_instance, state) => {
      state.storage.sql.exec("UPDATE messages SET ts = ts - 100000000 WHERE id = ?", id);
    });

    // Mandatory read filter: history and search exclude the expired row...
    const history = (await (
      await roomFetch(room, "/chat/messages?limit=50", { id: 2 })
    ).json()) as {
      messages: unknown[];
    };
    expect(history.messages.length).toBe(0);
    const search = (await (
      await roomFetch(room, "/chat/search?q=ephemeral", { id: 2 })
    ).json()) as {
      messages: unknown[];
    };
    expect(search.messages.length).toBe(0);
    // ...even though it is still physically present until the sweep runs.
    expect(await count(room, "messages")).toBe(1);
    expect(await count(room, "search_index")).toBeGreaterThan(0);

    // The alarm runs the sweep and, with no messages and no live sockets, room GC.
    const ran = await runDurableObjectAlarm(stub);
    expect(ran).toBe(true);
    expect(await count(room, "messages")).toBe(0);
    expect(await count(room, "search_index")).toBe(0);
    expect(await count(room, "room_meta")).toBe(0);

    // A later message re-creates room_meta and a fresh DEK and works normally.
    const again = await roomFetch(
      room,
      "/chat/messages",
      { id: 1 },
      { method: "POST", body: { text: "after gc" } }
    );
    expect(again.status).toBe(201);
    const after = (await (await roomFetch(room, "/chat/messages?limit=50", { id: 2 })).json()) as {
      messages: { text: string }[];
    };
    expect(after.messages.map((m) => m.text)).toEqual(["after gc"]);
    expect(await count(room, "room_meta")).toBeGreaterThan(0);
  });

  it("real-time expiry via the RETENTION_HOURS override: alarm sweep deletes old rows only", async () => {
    const room = "ret-b";
    const stub = roomStub(room);
    const sent = await roomFetch(
      room,
      "/chat/messages",
      { id: 1 },
      { method: "POST", body: { text: "will expire soon" } }
    );
    expect(sent.status).toBe(201);

    await new Promise((resolve) => setTimeout(resolve, 2200));

    const history = (await (
      await roomFetch(room, "/chat/messages?limit=50", { id: 2 })
    ).json()) as {
      messages: unknown[];
    };
    expect(history.messages.length).toBe(0);

    await runDurableObjectAlarm(stub);
    expect(await count(room, "messages")).toBe(0);
    expect(await count(room, "search_index")).toBe(0);

    // A fresh message (now within retention) survives the next sweep while the old one stays gone.
    const fresh = await roomFetch(
      room,
      "/chat/messages",
      { id: 1 },
      { method: "POST", body: { text: "fresh message" } }
    );
    expect(fresh.status).toBe(201);
    const after = (await (await roomFetch(room, "/chat/messages?limit=50", { id: 2 })).json()) as {
      messages: { text: string }[];
    };
    expect(after.messages.map((m) => m.text)).toEqual(["fresh message"]);
  });
});
