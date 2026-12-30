import { env, runInDurableObject } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { addMember, roomFetch, roomStub, seedRoom, seedUser } from "./helpers";

const db = (env as unknown as { DB: D1Database }).DB;

let roomCounter = 0;
async function freshRoom(owner = 1, members: number[] = [2]): Promise<string> {
  const id = `chat-${++roomCounter}`;
  await seedRoom(db, id, owner);
  for (const m of members) await addMember(db, id, m);
  return id;
}

async function send(roomId: string, userId: number, text: unknown) {
  const res = await roomFetch(
    roomId,
    "/chat/messages",
    { id: userId },
    { method: "POST", body: { text } }
  );
  const body = (await res.json()) as {
    message?: { text: string; seq: number; id: string };
    error?: string;
  };
  return { status: res.status, body };
}

beforeAll(async () => {
  await seedUser(db, 1, "alice");
  await seedUser(db, 2, "bob");
  await seedUser(db, 3, "carol");
});

describe("ARD §9 — chat in the RoomDO", () => {
  it("stores ciphertext + hashed tokens only, and history returns plaintext", async () => {
    const room = await freshRoom();
    const { status, body } = await send(room, 1, "Attack at dawn — secret phrase");
    expect(status).toBe(201);
    expect(body.message?.text).toBe("Attack at dawn — secret phrase");

    await runInDurableObject(roomStub(room), (_instance, state) => {
      const rows = state.storage.sql
        .exec<{ iv: ArrayBuffer; ciphertext: ArrayBuffer; byte_len: number }>(
          "SELECT iv, ciphertext, byte_len FROM messages"
        )
        .toArray();
      expect(rows.length).toBe(1);
      const blobText = new TextDecoder().decode(new Uint8Array(rows[0]!.ciphertext));
      expect(blobText).not.toContain("Attack");
      expect(blobText).not.toContain("secret");
      const index = state.storage.sql
        .exec<{ token: ArrayBuffer }>("SELECT token FROM search_index")
        .toArray();
      expect(index.length).toBeGreaterThan(0);
      for (const row of index) {
        expect(row.token.byteLength).toBe(32);
        expect(new TextDecoder().decode(new Uint8Array(row.token))).not.toContain("attack");
      }
    });

    const histRes = await roomFetch(room, "/chat/messages?limit=10", { id: 2 });
    expect(histRes.status).toBe(200);
    const hist = (await histRes.json()) as { messages: { text: string }[] };
    expect(hist.messages[0]?.text).toBe("Attack at dawn — secret phrase");
  });

  it("history paginates newest-first with a seq cursor and enforces the limit", async () => {
    const room = await freshRoom();
    for (let i = 1; i <= 5; i++) await send(room, 1, `message ${i}`);
    const page1 = (await (await roomFetch(room, "/chat/messages?limit=2", { id: 2 })).json()) as {
      messages: { seq: number; text: string }[];
      nextCursor: number | null;
    };
    expect(page1.messages.map((m) => m.text)).toEqual(["message 5", "message 4"]);
    expect(page1.nextCursor).toBe(page1.messages[1]!.seq);
    const page2 = (await (
      await roomFetch(room, `/chat/messages?limit=2&before=${page1.nextCursor}`, { id: 2 })
    ).json()) as { messages: { text: string }[]; nextCursor: number | null };
    expect(page2.messages.map((m) => m.text)).toEqual(["message 3", "message 2"]);
    const all = (await (await roomFetch(room, "/chat/messages?limit=500", { id: 2 })).json()) as {
      messages: unknown[];
    };
    expect(all.messages.length).toBe(5);
  });

  it("search is exact-word, case-insensitive, AND across tokens, and never returns non-matches", async () => {
    const room = await freshRoom();
    await send(room, 1, "Hello, World!");
    await send(room, 1, "hello again");
    await send(room, 1, "world peace");
    const search = async (q: string, limit = 20) =>
      (await (
        await roomFetch(room, `/chat/search?q=${encodeURIComponent(q)}&limit=${limit}`, { id: 2 })
      ).json()) as { messages: { text: string }[]; truncated: boolean };

    expect((await search("HELLO")).messages.map((m) => m.text)).toEqual([
      "hello again",
      "Hello, World!"
    ]);
    expect((await search("hello world")).messages.map((m) => m.text)).toEqual(["Hello, World!"]);
    expect((await search("zzzznothing")).messages).toEqual([]);
    expect((await search("!!! ...")).messages).toEqual([]);
    expect(await search("hello", 1)).toMatchObject({ truncated: true });
    expect((await search("hello", 1)).messages.length).toBe(1);
  });

  it("deletion removes ciphertext and index rows; only author or mod may delete", async () => {
    const room = await freshRoom();
    const first = await send(room, 1, "alice message one");
    await send(room, 2, "bob message two");

    const bobTries = await roomFetch(
      room,
      `/chat/messages/${first.body.message!.id}`,
      { id: 2 },
      { method: "DELETE" }
    );
    expect(bobTries.status).toBe(403);

    const aliceDeletes = await roomFetch(
      room,
      `/chat/messages/${first.body.message!.id}`,
      { id: 1 },
      { method: "DELETE" }
    );
    expect(aliceDeletes.status).toBe(200);

    const hist = (await (await roomFetch(room, "/chat/messages", { id: 2 })).json()) as {
      messages: { id: string; senderName: string }[];
    };
    expect(hist.messages.length).toBe(1);
    const bobMsgId = hist.messages[0]!.id;
    await runInDurableObject(roomStub(room), (_instance, state) => {
      const count = state.storage.sql
        .exec<{ c: number }>("SELECT COUNT(*) AS c FROM messages")
        .toArray()[0]!.c;
      expect(count).toBe(1);
      const orphan = state.storage.sql
        .exec<{ c: number }>(
          "SELECT COUNT(*) AS c FROM search_index WHERE message_id = ?",
          first.body.message!.id
        )
        .toArray()[0]!.c;
      expect(orphan).toBe(0);
    });

    // The room owner (a moderator by role) can delete another user's message.
    const ownerDeletesBob = await roomFetch(
      room,
      `/chat/messages/${bobMsgId}`,
      { id: 1 },
      { method: "DELETE" }
    );
    expect(ownerDeletesBob.status).toBe(200);
    const empty = (await (await roomFetch(room, "/chat/messages", { id: 2 })).json()) as {
      messages: unknown[];
    };
    expect(empty.messages.length).toBe(0);
  });

  it("rate limits: a burst of more than 5 messages in 2s returns 429 and is not persisted", async () => {
    const room = await freshRoom(1, []);
    await seedUser(db, 9, "spammer");
    await addMember(db, room, 9);
    for (let i = 0; i < 5; i++) {
      const res = await send(room, 9, `burst ${i}`);
      expect(res.status).toBe(201);
    }
    const sixth = await send(room, 9, "too fast");
    expect(sixth.status).toBe(429);
    const hist = (await (await roomFetch(room, "/chat/messages?limit=100", { id: 1 })).json()) as {
      messages: { text: string }[];
    };
    expect(hist.messages.some((m) => m.text === "too fast")).toBe(false);
  });

  it("validates message length/content", async () => {
    const room = await freshRoom();
    expect((await send(room, 1, "")).status).toBe(400);
    expect((await send(room, 1, "   \n\t ")).status).toBe(400);
    expect((await send(room, 1, 12345)).status).toBe(400);
    expect((await send(room, 1, "a".repeat(2001))).status).toBe(400);
    expect((await send(room, 1, "a".repeat(2000))).status).toBe(201);
  });

  it("auth: unauthenticated and non-member requests are rejected", async () => {
    const room = await freshRoom(1, []);
    const anon = await roomFetch(room, "/chat/messages", null);
    expect(anon.status).toBe(401);
    const nonMember = await roomFetch(room, "/chat/messages", { id: 3 });
    expect(nonMember.status).toBe(403);
    const nonMemberSearch = await roomFetch(room, "/chat/search?q=hello", { id: 3 });
    expect(nonMemberSearch.status).toBe(403);
    const nonMemberSend = await send(room, 3, "sneaky");
    expect(nonMemberSend.status).toBe(403);
  });
});
