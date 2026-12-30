import {
  CHAT_BURST_MAX,
  CHAT_BURST_WINDOW_MS,
  CHAT_PER_MINUTE_MAX,
  HISTORY_DEFAULT_LIMIT,
  HISTORY_MAX_LIMIT,
  HISTORY_PER_MINUTE_MAX,
  MESSAGE_MAX_CHARS,
  PLAYLIST_MAX_ITEMS,
  PLAYLIST_POSITION_GAP,
  PLAYLIST_TITLE_MAX_CHARS,
  RETENTION_HOURS,
  RETENTION_MS,
  SEARCH_DEFAULT_LIMIT,
  SEARCH_MAX_LIMIT,
  SEARCH_PER_MINUTE_MAX,
  SEARCH_QUERY_MAX_CHARS,
  SWEEP_BATCH,
  checkMessageText,
  isValidDriveId,
  isValidHttpUrl,
  type ChatMessage,
  type ClientMessage,
  type PlaylistItem,
  type PlaylistKind,
  type PresenceUser,
  type RoomMember,
  type RoomRole,
  type ServerMessage
} from "@moose-boys/shared";
import type { Env } from "./env";
import { base64ToBytes, utf8 } from "./crypto/encoding";
import {
  blindIndexTokens,
  decryptMessage,
  deriveKeys,
  encryptMessage,
  generateDek,
  tokenize,
  unwrapDek,
  wrapDek,
  type DerivedKeys
} from "./chat-crypto";

type Row<T> = T & Record<string, SqlStorageValue>;

interface Attachment {
  userId: number;
  username: string;
  displayName: string;
  jti: string;
}

interface Identity {
  userId: number;
  username: string;
  displayName: string;
}

interface MessageRow {
  seq: number;
  id: string;
  sender_id: string;
  sender_name: string;
  ts: number;
  iv: ArrayBuffer;
  ciphertext: ArrayBuffer;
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

interface MetaRow {
  key: string;
  value: string;
}

interface PlaybackSnapshot {
  seq: number;
  currentItemId: number | null;
  playing: boolean;
  position: number;
  updatedAt: number;
  leaderUserId: number | null;
}

const SCHEMA = [
  "CREATE TABLE IF NOT EXISTS room_meta (key TEXT PRIMARY KEY, value TEXT)",
  `CREATE TABLE IF NOT EXISTS messages (
     seq INTEGER PRIMARY KEY,
     id TEXT UNIQUE NOT NULL,
     sender_id TEXT NOT NULL,
     sender_name TEXT NOT NULL,
     ts INTEGER NOT NULL,
     iv BLOB NOT NULL,
     ciphertext BLOB NOT NULL,
     byte_len INTEGER NOT NULL
   )`,
  "CREATE INDEX IF NOT EXISTS idx_messages_id ON messages(id)",
  `CREATE TABLE IF NOT EXISTS search_index (
     token BLOB NOT NULL,
     message_id TEXT NOT NULL,
     PRIMARY KEY (token, message_id)
   )`,
  "CREATE INDEX IF NOT EXISTS idx_search_message ON search_index(message_id)"
];

function toBlob(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

function toBytes(value: unknown): Uint8Array {
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (ArrayBuffer.isView(value)) {
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  }
  if (Array.isArray(value)) return Uint8Array.from(value as number[]);
  if (typeof value === "string") return base64ToBytes(value) ?? utf8(value);
  return new Uint8Array(0);
}

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8" }
  });
}

function mapPlaylist(row: PlaylistRow): PlaylistItem {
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

/**
 * Room Durable Object (SQLite-backed): owns the ephemeral encrypted chat log,
 * the blind search index, the wrapped room DEK, live WebSockets, and the
 * server-authoritative playback state (persisted to D1 on change).
 */
export class RoomDO {
  private ctx: DurableObjectState;
  private env: Env;
  private ready: Promise<void>;
  private roomId: string;
  private playbackLoaded = false;
  private playback: PlaybackSnapshot = {
    seq: 0,
    currentItemId: null,
    playing: false,
    position: 0,
    updatedAt: 0,
    leaderUserId: null
  };
  private keys: DerivedKeys | null = null;
  private dekCache: { keyVersion: number; dek: Uint8Array } | null = null;
  private rate = new Map<string, number[]>();

  constructor(ctx: DurableObjectState, env: Env) {
    this.ctx = ctx;
    this.env = env;
    this.roomId = (ctx.id as DurableObjectId & { name?: string }).name ?? "";
    this.ready = ctx.blockConcurrencyWhile(async () => {
      this.migrate();
    });
  }

  /* ------------------------------- infrastructure ------------------------------ */

  private migrate(): void {
    const sql = this.ctx.storage.sql;
    for (const statement of SCHEMA) sql.exec(statement);
  }

  private async ensurePlaybackLoaded(): Promise<void> {
    if (this.playbackLoaded) return;
    const row = await this.env.DB.prepare("SELECT * FROM room_playback WHERE room_id = ?")
      .bind(this.roomId)
      .first<{
        current_item_id: number | null;
        playing: number;
        position: number;
        updated_at: number;
        leader_user_id: number | null;
        state_seq: number;
      }>();
    if (row) {
      this.playback = {
        seq: row.state_seq,
        currentItemId: row.current_item_id,
        playing: row.playing === 1,
        position: row.position,
        updatedAt: row.updated_at,
        leaderUserId: row.leader_user_id
      };
    } else {
      const owner = await this.env.DB.prepare(
        "SELECT user_id FROM room_members WHERE room_id = ? AND role = 'owner' LIMIT 1"
      )
        .bind(this.roomId)
        .first<{ user_id: number }>();
      this.playback = {
        seq: 0,
        currentItemId: null,
        playing: false,
        position: 0,
        updatedAt: Date.now(),
        leaderUserId: owner?.user_id ?? null
      };
    }
    this.playbackLoaded = true;
  }

  private retentionMs(): number {
    const override = this.env.RETENTION_HOURS ? Number(this.env.RETENTION_HOURS) : NaN;
    const hours =
      Number.isFinite(override) && override > 0
        ? Math.min(override, RETENTION_HOURS)
        : RETENTION_HOURS;
    return Math.round(hours * 3_600_000) || RETENTION_MS;
  }

  private identityFromRequest(request: Request): Identity | null {
    const id = Number(request.headers.get("x-user-id"));
    const username = request.headers.get("x-user-name");
    const displayName = request.headers.get("x-user-display");
    if (!Number.isInteger(id) || !username) return null;
    return { userId: id, username, displayName: displayName || username };
  }

  private async membershipRole(userId: number): Promise<RoomRole | null> {
    const row = await this.env.DB.prepare(
      "SELECT role FROM room_members WHERE room_id = ? AND user_id = ?"
    )
      .bind(this.roomId, userId)
      .first<{ role: RoomRole }>();
    return row?.role ?? null;
  }

  private async isRoomBanned(userId: number): Promise<boolean> {
    const row = await this.env.DB.prepare(
      "SELECT 1 AS x FROM room_bans WHERE room_id = ? AND user_id = ?"
    )
      .bind(this.roomId, userId)
      .first();
    return row !== null;
  }

  private async getKeys(): Promise<DerivedKeys> {
    if (!this.keys) this.keys = await deriveKeys(this.env.CHAT_MASTER_KEY);
    return this.keys;
  }

  /* --------------------------------- request entry ---------------------------- */

  async fetch(request: Request): Promise<Response> {
    await this.ready;
    const url = new URL(request.url);

    const roomMatch = /^\/(?:r|ws\/rooms)\/([^/]+)/.exec(url.pathname);
    if (roomMatch && !this.roomId) this.roomId = decodeURIComponent(roomMatch[1]!);
    if (!this.roomId) return jsonResponse({ error: "Missing room id." }, 400);
    await this.ensurePlaybackLoaded();

    if ((request.headers.get("Upgrade") ?? "").toLowerCase() === "websocket") {
      return this.handleWebSocketUpgrade(request);
    }

    const path = roomMatch ? url.pathname.slice(roomMatch[0].length) || "/" : url.pathname;
    const method = request.method.toUpperCase();
    const identity = this.identityFromRequest(request);
    if (!identity) return jsonResponse({ error: "Missing identity." }, 401);

    // Every mutation re-checks membership and ban at the DO boundary (defense in depth).
    const role = await this.membershipRole(identity.userId);
    if (!role) return jsonResponse({ error: "Not a member of this room." }, 403);
    if (await this.isRoomBanned(identity.userId)) {
      return jsonResponse({ error: "Banned from this room." }, 403);
    }

    try {
      return await this.route(request, url, path, method, identity, role);
    } catch (err) {
      console.error(
        JSON.stringify({
          level: "error",
          event: "do_request_failed",
          roomId: this.roomId,
          path,
          error: err instanceof Error ? err.message : "unknown"
        })
      );
      return jsonResponse({ error: "Internal error." }, 500);
    }
  }

  private async route(
    request: Request,
    url: URL,
    path: string,
    method: string,
    identity: Identity,
    role: RoomRole
  ): Promise<Response> {
    /* ---------------------------------- chat ---------------------------------- */
    if (path === "/chat/messages" && method === "GET") {
      return this.handleHistory(url, identity);
    }
    if (path === "/chat/messages" && method === "POST") {
      let body: { text?: string } = {};
      try {
        body = (await request.json()) as { text?: string };
      } catch {
        return jsonResponse({ error: "Invalid JSON body." }, 400);
      }
      const result = await this.sendChatMessage(identity, body.text, null);
      if (!result.ok) return jsonResponse({ error: result.error }, result.status);
      return jsonResponse({ message: result.message }, 201);
    }
    const deleteMatch = /^\/chat\/messages\/([^/]+)$/.exec(path);
    if (deleteMatch && method === "DELETE") {
      return this.handleDeleteMessage(decodeURIComponent(deleteMatch[1]!), identity, role);
    }
    if (path === "/chat/search" && method === "GET") {
      return this.handleSearch(url, identity);
    }

    /* ------------------------------ crypto-shred ------------------------------ */
    if (path === "/rooms/crypto-shred" && method === "DELETE") {
      if (request.headers.get("x-user-role") !== "admin") {
        return jsonResponse({ error: "Admin only." }, 403);
      }
      this.shredRoom();
      return jsonResponse({ ok: true });
    }

    /* -------------------------------- playlist -------------------------------- */
    if (path === "/playlist/add" && method === "POST") {
      return this.handlePlaylistAdd(request, identity);
    }
    if (path === "/playlist/reorder" && method === "POST") {
      return this.handlePlaylistReorder(request, role);
    }
    const playlistMatch = /^\/playlist\/(\d+)(\/play)?$/.exec(path);
    if (playlistMatch) {
      const itemId = Number(playlistMatch[1]);
      if (playlistMatch[2] && method === "POST") {
        return this.handlePlayItem(request, identity, role, itemId);
      }
      if (method === "DELETE") return this.handlePlaylistDelete(identity, role, itemId);
      if (method === "PATCH") return this.handlePlaylistMove(request, role, itemId);
    }

    /* -------------------------------- playback -------------------------------- */
    if (path === "/playback/command" && method === "POST") {
      let body: Record<string, unknown> = {};
      try {
        body = (await request.json()) as Record<string, unknown>;
      } catch {
        return jsonResponse({ error: "Invalid JSON body." }, 400);
      }
      const command = body.command;
      if (typeof command !== "string") return jsonResponse({ error: "command is required." }, 400);
      if (!this.isAuthorizedForCommand(identity.userId, role, command)) {
        return jsonResponse({ error: "Not allowed to issue that command." }, 403);
      }
      const msg = { ...body, type: command } as unknown as ClientMessage;
      await this.applyPlaybackCommand(identity, msg);
      return jsonResponse({ ok: true, playback: this.playbackView() });
    }

    return jsonResponse({ error: "Not found." }, 404);
  }

  /* ----------------------------------- chat ----------------------------------- */

  private async roomDek(): Promise<Uint8Array> {
    const keys = await this.getKeys();
    const rows = this.ctx.storage.sql
      .exec<Row<MetaRow>>("SELECT key, value FROM room_meta")
      .toArray();
    const meta = new Map(rows.map((r) => [r.key, r.value]));
    const wrappedDek = meta.get("wrapped_dek");
    const wrapIv = meta.get("wrap_iv");
    const keyVersion = Number(meta.get("key_version") ?? "1");

    if (!wrappedDek || !wrapIv) {
      // First message in this room (or after room GC): create a fresh DEK and wrapped key.
      const dek = generateDek();
      const wrapped = await wrapDek(keys.wrapKey, dek, this.roomId);
      const now = Date.now();
      this.ctx.storage.transactionSync(() => {
        this.ctx.storage.sql.exec(
          "INSERT OR REPLACE INTO room_meta (key, value) VALUES ('room_id', ?)",
          this.roomId
        );
        this.ctx.storage.sql.exec(
          "INSERT OR REPLACE INTO room_meta (key, value) VALUES ('key_version', '1')"
        );
        this.ctx.storage.sql.exec(
          "INSERT OR REPLACE INTO room_meta (key, value) VALUES ('wrapped_dek', ?)",
          wrapped.wrappedDek
        );
        this.ctx.storage.sql.exec(
          "INSERT OR REPLACE INTO room_meta (key, value) VALUES ('wrap_iv', ?)",
          wrapped.wrapIv
        );
        this.ctx.storage.sql.exec(
          "INSERT OR REPLACE INTO room_meta (key, value) VALUES ('next_seq', '0')"
        );
        this.ctx.storage.sql.exec(
          "INSERT OR REPLACE INTO room_meta (key, value) VALUES ('created_at', ?)",
          String(now)
        );
      });
      this.dekCache = { keyVersion: 1, dek };
      return dek;
    }

    if (this.dekCache && this.dekCache.keyVersion === keyVersion) return this.dekCache.dek;
    const dek = await unwrapDek(keys.wrapKey, wrappedDek, wrapIv, this.roomId);
    this.dekCache = { keyVersion, dek };
    return dek;
  }

  private checkRate(key: string, limit: number, windowMs: number): boolean {
    const now = Date.now();
    const existing = this.rate.get(key) ?? [];
    const recent = existing.filter((t) => now - t < windowMs);
    if (recent.length >= limit) {
      this.rate.set(key, recent);
      return false;
    }
    recent.push(now);
    this.rate.set(key, recent);
    return true;
  }

  private async sendChatMessage(
    identity: Identity,
    rawText: unknown,
    tempId: string | null
  ): Promise<
    { ok: true; message: ChatMessage } | { ok: false; status: number; code: string; error: string }
  > {
    if (!this.checkRate(`chat:burst:${identity.userId}`, CHAT_BURST_MAX, CHAT_BURST_WINDOW_MS)) {
      return {
        ok: false,
        status: 429,
        code: "rate_limited",
        error: "You are sending messages too fast."
      };
    }
    if (!this.checkRate(`chat:min:${identity.userId}`, CHAT_PER_MINUTE_MAX, 60_000)) {
      return {
        ok: false,
        status: 429,
        code: "rate_limited",
        error: "You have hit the chat rate limit."
      };
    }
    const checked = checkMessageText(rawText);
    if (!checked.ok) {
      return {
        ok: false,
        status: 400,
        code: "invalid_message",
        error: `Message must be 1–${MESSAGE_MAX_CHARS} characters.`
      };
    }
    const text = checked.text;
    const keys = await this.getKeys();
    const dek = await this.roomDek();
    const messageId = crypto.randomUUID();
    const senderId = String(identity.userId);
    const ts = Date.now();
    const encrypted = await encryptMessage(dek, this.roomId, messageId, senderId, text);
    const tokens = tokenize(text);
    const tokenHashes = await blindIndexTokens(keys.searchKey, this.roomId, tokens);

    let seq = 0;
    this.ctx.storage.transactionSync(() => {
      const sql = this.ctx.storage.sql;
      const seqRow = sql
        .exec<{ value: string }>("SELECT value FROM room_meta WHERE key = 'next_seq'")
        .toArray()[0];
      seq = Number(seqRow?.value ?? "0") + 1;
      sql.exec("UPDATE room_meta SET value = ? WHERE key = 'next_seq'", String(seq));
      sql.exec(
        "INSERT INTO messages (seq, id, sender_id, sender_name, ts, iv, ciphertext, byte_len) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        seq,
        messageId,
        senderId,
        identity.displayName,
        ts,
        toBlob(encrypted.iv),
        toBlob(encrypted.ciphertext),
        encrypted.ciphertext.byteLength
      );
      for (const token of tokenHashes) {
        sql.exec(
          "INSERT OR IGNORE INTO search_index (token, message_id) VALUES (?, ?)",
          toBlob(token),
          messageId
        );
      }
    });

    const message: ChatMessage = {
      id: messageId,
      seq,
      ts,
      senderId: identity.userId,
      senderName: identity.displayName,
      text,
      expiresAt: ts + this.retentionMs()
    };
    await this.ensureAlarm();
    this.broadcast({
      type: "chat_message",
      serverNow: Date.now(),
      message,
      ...(tempId ? { tempId } : {})
    });
    return { ok: true, message };
  }

  private async decryptRow(row: MessageRow, dek: Uint8Array): Promise<ChatMessage | null> {
    try {
      const text = await decryptMessage(
        dek,
        this.roomId,
        row.id,
        row.sender_id,
        toBytes(row.iv),
        toBytes(row.ciphertext)
      );
      return {
        id: row.id,
        seq: row.seq,
        ts: row.ts,
        senderId: Number(row.sender_id),
        senderName: row.sender_name,
        text,
        expiresAt: row.ts + this.retentionMs()
      };
    } catch {
      // Skip undecryptable rows; never fall back to plaintext. Log ids only.
      console.warn(
        JSON.stringify({
          level: "warn",
          event: "decrypt_failed",
          roomId: this.roomId,
          messageId: row.id
        })
      );
      return null;
    }
  }

  private async handleHistory(url: URL, identity: Identity): Promise<Response> {
    if (!this.checkRate(`history:${identity.userId}`, HISTORY_PER_MINUTE_MAX, 60_000)) {
      return jsonResponse({ error: "History rate limit exceeded." }, 429);
    }
    const limitParam = Number(url.searchParams.get("limit") ?? HISTORY_DEFAULT_LIMIT);
    const limit = Number.isFinite(limitParam)
      ? Math.min(HISTORY_MAX_LIMIT, Math.max(1, Math.trunc(limitParam)))
      : HISTORY_DEFAULT_LIMIT;
    const beforeParam = url.searchParams.get("before");
    const before =
      beforeParam !== null && Number.isFinite(Number(beforeParam)) ? Number(beforeParam) : null;
    const cutoff = Date.now() - this.retentionMs();

    const sql = this.ctx.storage.sql;
    const rows =
      before !== null
        ? sql
            .exec<Row<MessageRow>>(
              "SELECT seq, id, sender_id, sender_name, ts, iv, ciphertext FROM messages WHERE ts >= ? AND seq < ? ORDER BY seq DESC LIMIT ?",
              cutoff,
              before,
              limit + 1
            )
            .toArray()
        : sql
            .exec<Row<MessageRow>>(
              "SELECT seq, id, sender_id, sender_name, ts, iv, ciphertext FROM messages WHERE ts >= ? ORDER BY seq DESC LIMIT ?",
              cutoff,
              limit + 1
            )
            .toArray();

    const hasMore = rows.length > limit;
    const page = rows.slice(0, limit);
    const dek = await this.roomDek();
    const messages: ChatMessage[] = [];
    for (const row of page) {
      const message = await this.decryptRow(row, dek);
      if (message) messages.push(message);
    }
    const nextCursor = hasMore && page.length > 0 ? page[page.length - 1]!.seq : null;
    return jsonResponse({ messages, nextCursor });
  }

  private async handleSearch(url: URL, identity: Identity): Promise<Response> {
    if (!this.checkRate(`search:${identity.userId}`, SEARCH_PER_MINUTE_MAX, 60_000)) {
      return jsonResponse({ error: "Search rate limit exceeded." }, 429);
    }
    const q = url.searchParams.get("q") ?? "";
    if (q.length > SEARCH_QUERY_MAX_CHARS) {
      return jsonResponse({ error: "Search query is too long." }, 400);
    }
    const limitParam = Number(url.searchParams.get("limit") ?? SEARCH_DEFAULT_LIMIT);
    const limit = Number.isFinite(limitParam)
      ? Math.min(SEARCH_MAX_LIMIT, Math.max(1, Math.trunc(limitParam)))
      : SEARCH_DEFAULT_LIMIT;
    const tokens = tokenize(q);
    if (tokens.length === 0) return jsonResponse({ messages: [], truncated: false });

    const keys = await this.getKeys();
    const hashes = await blindIndexTokens(keys.searchKey, this.roomId, tokens);
    const cutoff = Date.now() - this.retentionMs();
    const placeholders = hashes.map(() => "?").join(", ");
    const sql = this.ctx.storage.sql;
    const rows = sql
      .exec<Row<MessageRow>>(
        `SELECT m.seq, m.id, m.sender_id, m.sender_name, m.ts, m.iv, m.ciphertext
         FROM messages m
         WHERE m.ts >= ? AND m.id IN (
           SELECT message_id FROM search_index WHERE token IN (${placeholders})
           GROUP BY message_id HAVING COUNT(DISTINCT token) = ?
         )
         ORDER BY m.seq DESC LIMIT ?`,
        cutoff,
        ...hashes.map((h) => toBlob(h)),
        tokens.length,
        limit + 1
      )
      .toArray();
    const truncated = rows.length > limit;
    const page = rows.slice(0, limit);
    const dek = await this.roomDek();
    const messages: ChatMessage[] = [];
    for (const row of page) {
      const message = await this.decryptRow(row, dek);
      if (message) messages.push(message);
    }
    return jsonResponse({ messages, truncated });
  }

  private async handleDeleteMessage(
    messageId: string,
    identity: Identity,
    role: RoomRole
  ): Promise<Response> {
    const row = this.ctx.storage.sql
      .exec<{ seq: number; sender_id: string }>(
        "SELECT seq, sender_id FROM messages WHERE id = ?",
        messageId
      )
      .toArray()[0];
    if (!row) return jsonResponse({ error: "Message not found." }, 404);
    const isMod = role === "owner" || role === "moderator";
    if (String(row.sender_id) !== String(identity.userId) && !isMod) {
      return jsonResponse({ error: "You can only delete your own messages." }, 403);
    }
    this.ctx.storage.transactionSync(() => {
      const sql = this.ctx.storage.sql;
      sql.exec("DELETE FROM search_index WHERE message_id = ?", messageId);
      sql.exec("DELETE FROM messages WHERE id = ?", messageId);
    });
    this.broadcast({ type: "chat_deleted", serverNow: Date.now(), id: messageId, seq: row.seq });
    return jsonResponse({ ok: true });
  }

  /* ------------------------- retention, sweep, room GC ------------------------ */

  private async ensureAlarm(): Promise<void> {
    const row = this.ctx.storage.sql
      .exec<{ minTs: number | null }>("SELECT MIN(ts) AS minTs FROM messages")
      .toArray()[0];
    if (row?.minTs == null) return;
    const nextAlarm = row.minTs + this.retentionMs();
    const existing = await this.ctx.storage.getAlarm();
    if (existing === null || existing > nextAlarm) {
      await this.ctx.storage.setAlarm(nextAlarm);
    }
  }

  async alarm(): Promise<void> {
    await this.ready;
    if (!this.roomId) return;
    const retentionMs = this.retentionMs();
    const sql = this.ctx.storage.sql;

    for (;;) {
      const cutoff = Date.now() - retentionMs;
      const batch = sql
        .exec<{ seq: number; id: string }>(
          "SELECT seq, id FROM messages WHERE ts < ? ORDER BY seq ASC LIMIT ?",
          cutoff,
          SWEEP_BATCH
        )
        .toArray();
      if (batch.length === 0) break;
      const sequences = batch.map((r) => r.seq);
      const ids = batch.map((r) => r.id);
      this.ctx.storage.transactionSync(() => {
        const s = this.ctx.storage.sql;
        const idPlaceholders = ids.map(() => "?").join(", ");
        s.exec(`DELETE FROM search_index WHERE message_id IN (${idPlaceholders})`, ...ids);
        const seqPlaceholders = sequences.map(() => "?").join(", ");
        s.exec(`DELETE FROM messages WHERE seq IN (${seqPlaceholders})`, ...sequences);
      });
      if (batch.length < SWEEP_BATCH) break;
    }

    const remaining = sql
      .exec<{ minTs: number | null }>("SELECT MIN(ts) AS minTs FROM messages")
      .toArray()[0];
    if (remaining?.minTs != null) {
      await this.ctx.storage.setAlarm(remaining.minTs + retentionMs);
      return;
    }
    if (this.ctx.getWebSockets().length === 0) {
      this.shredRoom();
    } else {
      await this.ctx.storage.deleteAlarm();
    }
  }

  /** Room GC / crypto-shred: delete all chat rows and key material, clear caches and alarm. */
  private shredRoom(): void {
    this.ctx.storage.transactionSync(() => {
      const sql = this.ctx.storage.sql;
      sql.exec("DELETE FROM messages");
      sql.exec("DELETE FROM search_index");
      sql.exec("DELETE FROM room_meta");
    });
    this.dekCache = null;
    void this.ctx.storage.deleteAlarm();
  }

  /* ---------------------------------- playlist -------------------------------- */

  private async fetchPlaylist(): Promise<PlaylistItem[]> {
    const rows = await this.env.DB.prepare(
      "SELECT * FROM playlist_items WHERE room_id = ? ORDER BY position ASC, id ASC"
    )
      .bind(this.roomId)
      .all<PlaylistRow>();
    return (rows.results ?? []).map(mapPlaylist);
  }

  private broadcastPlaylist(playlist: PlaylistItem[]): void {
    this.broadcast({ type: "playlist", serverNow: Date.now(), playlist });
  }

  private async handlePlaylistAdd(request: Request, identity: Identity): Promise<Response> {
    let body: { kind?: string; source?: string; title?: string } = {};
    try {
      body = (await request.json()) as typeof body;
    } catch {
      return jsonResponse({ error: "Invalid JSON body." }, 400);
    }
    const kind = body.kind;
    const source = typeof body.source === "string" ? body.source.trim() : "";
    const title =
      typeof body.title === "string" ? body.title.trim().slice(0, PLAYLIST_TITLE_MAX_CHARS) : "";
    if (kind !== "gd" && kind !== "file")
      return jsonResponse({ error: "kind must be 'gd' or 'file'." }, 400);
    if (kind === "gd" && !isValidDriveId(source))
      return jsonResponse({ error: "Invalid Drive id." }, 400);
    if (kind === "file" && !isValidHttpUrl(source))
      return jsonResponse({ error: "Invalid URL." }, 400);
    if (!title) return jsonResponse({ error: "A title is required." }, 400);

    const dup = await this.env.DB.prepare(
      "SELECT id FROM playlist_items WHERE room_id = ? AND source = ?"
    )
      .bind(this.roomId, source)
      .first();
    if (dup) return jsonResponse({ error: "That item is already in the playlist." }, 409);
    const countRow = await this.env.DB.prepare(
      "SELECT COUNT(*) AS c FROM playlist_items WHERE room_id = ?"
    )
      .bind(this.roomId)
      .first<{ c: number }>();
    if ((countRow?.c ?? 0) >= PLAYLIST_MAX_ITEMS) {
      return jsonResponse({ error: "The playlist is full." }, 400);
    }
    const maxRow = await this.env.DB.prepare(
      "SELECT COALESCE(MAX(position), 0) AS m FROM playlist_items WHERE room_id = ?"
    )
      .bind(this.roomId)
      .first<{ m: number }>();
    const position = (maxRow?.m ?? 0) + PLAYLIST_POSITION_GAP;
    const now = Date.now();
    const inserted = await this.env.DB.prepare(
      `INSERT INTO playlist_items (room_id, position, kind, source, title, duration_s, added_by, added_at)
       VALUES (?, ?, ?, ?, ?, NULL, ?, ?) RETURNING *`
    )
      .bind(this.roomId, position, kind, source, title, identity.userId, now)
      .first<PlaylistRow>();
    const playlist = await this.fetchPlaylist();
    this.broadcastPlaylist(playlist);
    return jsonResponse({ item: inserted ? mapPlaylist(inserted) : null, playlist }, 201);
  }

  private async handlePlaylistDelete(
    identity: Identity,
    role: RoomRole,
    itemId: number
  ): Promise<Response> {
    const item = await this.env.DB.prepare(
      "SELECT * FROM playlist_items WHERE id = ? AND room_id = ?"
    )
      .bind(itemId, this.roomId)
      .first<PlaylistRow>();
    if (!item) return jsonResponse({ error: "Playlist item not found." }, 404);
    const isMod = role === "owner" || role === "moderator";
    if (!isMod && item.added_by !== identity.userId) {
      return jsonResponse(
        { error: "Only the adder, a mod or the owner can remove this item." },
        403
      );
    }
    await this.env.DB.prepare("DELETE FROM playlist_items WHERE id = ?").bind(itemId).run();
    if (this.playback.currentItemId === itemId) {
      await this.applyNext();
      this.bumpAndPersistPlayback();
    }
    this.broadcastPlaylist(await this.fetchPlaylist());
    return jsonResponse({ ok: true });
  }

  private async rewriteOrder(orderedIds: number[]): Promise<void> {
    const statements = orderedIds.map((id, index) =>
      this.env.DB.prepare(
        "UPDATE playlist_items SET position = ? WHERE id = ? AND room_id = ?"
      ).bind((index + 1) * PLAYLIST_POSITION_GAP, id, this.roomId)
    );
    if (statements.length > 0) await this.env.DB.batch(statements);
  }

  private async handlePlaylistMove(
    request: Request,
    role: RoomRole,
    itemId: number
  ): Promise<Response> {
    if (role !== "owner" && role !== "moderator") {
      return jsonResponse({ error: "Only mods or the owner can reorder." }, 403);
    }
    let body: { position?: number } = {};
    try {
      body = (await request.json()) as { position?: number };
    } catch {
      return jsonResponse({ error: "Invalid JSON body." }, 400);
    }
    const targetPosition = body.position;
    if (typeof targetPosition !== "number" || !Number.isFinite(targetPosition)) {
      return jsonResponse({ error: "A numeric position is required." }, 400);
    }
    const playlist = await this.fetchPlaylist();
    const currentIndex = playlist.findIndex((p) => p.id === itemId);
    if (currentIndex === -1) return jsonResponse({ error: "Playlist item not found." }, 404);
    const others = playlist.filter((p) => p.id !== itemId);
    let insertAt = others.findIndex((p) => p.position > targetPosition);
    if (insertAt === -1) insertAt = others.length;
    others.splice(insertAt, 0, playlist[currentIndex]!);
    await this.rewriteOrder(others.map((p) => p.id));
    const updated = await this.fetchPlaylist();
    this.broadcastPlaylist(updated);
    return jsonResponse({ ok: true, playlist: updated });
  }

  private async handlePlaylistReorder(request: Request, role: RoomRole): Promise<Response> {
    if (role !== "owner" && role !== "moderator") {
      return jsonResponse({ error: "Only mods or the owner can reorder." }, 403);
    }
    let body: { order?: unknown } = {};
    try {
      body = (await request.json()) as { order?: unknown };
    } catch {
      return jsonResponse({ error: "Invalid JSON body." }, 400);
    }
    if (!Array.isArray(body.order) || !body.order.every((v) => Number.isInteger(v))) {
      return jsonResponse({ error: "order must be an array of item ids." }, 400);
    }
    const playlist = await this.fetchPlaylist();
    const existing = new Set(playlist.map((p) => p.id));
    const order = (body.order as number[]).filter((id) => existing.has(id));
    for (const item of playlist) if (!order.includes(item.id)) order.push(item.id);
    await this.rewriteOrder(order);
    const updated = await this.fetchPlaylist();
    this.broadcastPlaylist(updated);
    return jsonResponse({ ok: true, playlist: updated });
  }

  private async handlePlayItem(
    request: Request,
    identity: Identity,
    role: RoomRole,
    itemId: number
  ): Promise<Response> {
    if (!this.isAuthorizedForCommand(identity.userId, role, "play")) {
      return jsonResponse(
        { error: "Only the leader, a mod or the owner can change playback." },
        403
      );
    }
    const item = await this.env.DB.prepare(
      "SELECT id FROM playlist_items WHERE id = ? AND room_id = ?"
    )
      .bind(itemId, this.roomId)
      .first();
    if (!item) return jsonResponse({ error: "Playlist item not found." }, 404);
    let body: { position?: number } = {};
    try {
      body = ((await request.json()) as { position?: number }) ?? {};
    } catch {
      body = {};
    }
    this.playback.currentItemId = itemId;
    this.playback.position =
      typeof body.position === "number" && Number.isFinite(body.position)
        ? Math.max(0, body.position)
        : 0;
    this.playback.playing = true;
    this.bumpAndPersistPlayback();
    return jsonResponse({ ok: true, playback: this.playbackView() });
  }

  /* ---------------------------------- playback --------------------------------- */

  private playbackView(): PlaybackSnapshot & { serverNow: number } {
    return { ...this.playback, serverNow: Date.now() };
  }

  private broadcastPlayback(): void {
    this.broadcast({ type: "playback", serverNow: Date.now(), ...this.playback });
  }

  private async persistPlayback(): Promise<void> {
    await this.env.DB.prepare(
      `INSERT INTO room_playback (room_id, current_item_id, playing, position, updated_at, leader_user_id, state_seq)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(room_id) DO UPDATE SET
         current_item_id = excluded.current_item_id,
         playing = excluded.playing,
         position = excluded.position,
         updated_at = excluded.updated_at,
         leader_user_id = excluded.leader_user_id,
         state_seq = excluded.state_seq`
    )
      .bind(
        this.roomId,
        this.playback.currentItemId,
        this.playback.playing ? 1 : 0,
        this.playback.position,
        this.playback.updatedAt,
        this.playback.leaderUserId,
        this.playback.seq
      )
      .run();
  }

  private async bumpAndPersistPlayback(): Promise<void> {
    this.playback.seq += 1;
    this.playback.updatedAt = Date.now();
    await this.persistPlayback();
    this.broadcastPlayback();
  }

  private currentPosition(now: number): number {
    if (!this.playback.playing) return this.playback.position;
    return this.playback.position + Math.max(0, now - this.playback.updatedAt) / 1000;
  }

  private isAuthorizedForCommand(userId: number, role: RoomRole, command: string): boolean {
    const isMod = role === "owner" || role === "moderator";
    const isLeader = this.playback.leaderUserId === userId;
    if (command === "set_leader") return isMod;
    if (command === "ended") return isLeader;
    if (["play", "pause", "seek", "next", "play_item"].includes(command)) return isMod || isLeader;
    return false;
  }

  private async applyNext(): Promise<void> {
    const playlist = await this.fetchPlaylist();
    if (playlist.length === 0) {
      this.playback.currentItemId = null;
      this.playback.playing = false;
      this.playback.position = 0;
      return;
    }
    const index = playlist.findIndex((p) => p.id === this.playback.currentItemId);
    const next = index === -1 ? playlist[0]! : playlist[index + 1];
    if (next) {
      this.playback.currentItemId = next.id;
      this.playback.playing = true;
      this.playback.position = 0;
    } else {
      // End of playlist: stop on the last item, no loop in v1.
      this.playback.playing = false;
    }
  }

  private async applyPlaybackCommand(identity: Identity, msg: ClientMessage): Promise<boolean> {
    const now = Date.now();
    let changed = false;
    switch (msg.type) {
      case "set_leader": {
        if (!(await this.membershipRole(msg.userId))) return false;
        if (this.playback.leaderUserId === msg.userId) return false;
        this.playback.leaderUserId = msg.userId;
        changed = true;
        break;
      }
      case "ended": {
        if (msg.itemId !== this.playback.currentItemId) return false;
        await this.applyNext();
        changed = true;
        break;
      }
      case "play": {
        this.playback.playing = true;
        if (typeof msg.position === "number" && Number.isFinite(msg.position)) {
          this.playback.position = Math.max(0, msg.position);
        } else {
          this.playback.position = this.currentPosition(now);
        }
        changed = true;
        break;
      }
      case "pause": {
        if (typeof msg.position === "number" && Number.isFinite(msg.position)) {
          this.playback.position = Math.max(0, msg.position);
        } else {
          this.playback.position = this.currentPosition(now);
        }
        this.playback.playing = false;
        changed = true;
        break;
      }
      case "seek": {
        if (typeof msg.position !== "number" || !Number.isFinite(msg.position)) return false;
        this.playback.position = Math.max(0, msg.position);
        changed = true;
        break;
      }
      case "next": {
        await this.applyNext();
        changed = true;
        break;
      }
      default:
        return false;
    }
    if (!changed) return false;
    this.playback.seq += 1;
    this.playback.updatedAt = now;
    await this.persistPlayback();
    this.broadcastPlayback();
    void identity;
    return true;
  }

  /* -------------------------------- websockets --------------------------------- */

  private broadcast(payload: ServerMessage | Record<string, unknown>, except?: WebSocket): void {
    const data = JSON.stringify(payload);
    for (const ws of this.ctx.getWebSockets()) {
      if (ws === except) continue;
      try {
        ws.send(data);
      } catch {
        // Ignore sockets that are already closing.
      }
    }
  }

  private presenceList(): PresenceUser[] {
    const seen = new Map<number, PresenceUser>();
    for (const ws of this.ctx.getWebSockets()) {
      const att = ws.deserializeAttachment() as Attachment | null;
      if (!att || seen.has(att.userId)) continue;
      seen.set(att.userId, {
        userId: att.userId,
        username: att.username,
        displayName: att.displayName
      });
    }
    return [...seen.values()];
  }

  private broadcastPresence(): void {
    this.broadcast({ type: "presence", serverNow: Date.now(), users: this.presenceList() });
  }

  private async handleWebSocketUpgrade(request: Request): Promise<Response> {
    const identity = this.identityFromRequest(request);
    if (!identity) return jsonResponse({ error: "Missing identity." }, 401);
    if (
      request.headers.get("x-site-origin") &&
      request.headers.get("Origin") !== request.headers.get("x-site-origin")
    ) {
      return jsonResponse({ error: "Bad origin." }, 403);
    }
    const role = await this.membershipRole(identity.userId);
    if (!role) return jsonResponse({ error: "Not a member of this room." }, 403);
    if (await this.isRoomBanned(identity.userId)) return jsonResponse({ error: "Banned." }, 403);

    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];
    this.ctx.acceptWebSocket(server);
    const attachment: Attachment = {
      userId: identity.userId,
      username: identity.username,
      displayName: identity.displayName,
      jti: request.headers.get("x-session-jti") ?? ""
    };
    server.serializeAttachment(attachment);

    try {
      server.send(JSON.stringify(await this.buildHello(identity, role)));
    } catch {
      // Client went away during handshake.
    }
    this.broadcastPresence();
    return new Response(null, { status: 101, webSocket: client });
  }

  private async buildHello(identity: Identity, role: RoomRole): Promise<ServerMessage> {
    const db = this.env.DB;
    const roomRow = await db
      .prepare("SELECT id, name, created_by, created_at FROM rooms WHERE id = ?")
      .bind(this.roomId)
      .first<{ id: string; name: string; created_by: number; created_at: number }>();
    const memberRows = await db
      .prepare(
        `SELECT m.room_id, m.user_id, u.username, u.display_name, m.role, m.joined_at
         FROM room_members m JOIN users u ON u.id = m.user_id WHERE m.room_id = ? ORDER BY m.joined_at ASC`
      )
      .bind(this.roomId)
      .all<{
        room_id: string;
        user_id: number;
        username: string;
        display_name: string;
        role: RoomRole;
        joined_at: number;
      }>();
    const members: RoomMember[] = (memberRows.results ?? []).map((r) => ({
      roomId: r.room_id,
      userId: r.user_id,
      username: r.username,
      displayName: r.display_name,
      role: r.role,
      joinedAt: r.joined_at
    }));
    const playlist = await this.fetchPlaylist();
    const cursorRow = this.ctx.storage.sql
      .exec<{ m: number | null }>("SELECT MAX(seq) AS m FROM messages")
      .toArray()[0];
    const userRow = await db
      .prepare("SELECT id, username, display_name, role FROM users WHERE id = ?")
      .bind(identity.userId)
      .first<{ id: number; username: string; display_name: string; role: string }>();
    return {
      type: "hello",
      serverNow: Date.now(),
      room: {
        id: roomRow?.id ?? this.roomId,
        name: roomRow?.name ?? this.roomId,
        createdBy: roomRow?.created_by ?? 0,
        createdAt: roomRow?.created_at ?? 0
      },
      members,
      playlist,
      playback: this.playbackView(),
      chatCursor: cursorRow?.m ?? 0,
      presence: this.presenceList(),
      you: {
        id: identity.userId,
        username: identity.username,
        displayName: identity.displayName,
        role: userRow?.role === "admin" ? "admin" : "user"
      },
      role
    };
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    await this.ready;
    if (typeof message !== "string") return;
    const att = ws.deserializeAttachment() as Attachment | null;
    if (!att) return;
    if (!this.roomId) return;
    await this.ensurePlaybackLoaded();

    let parsed: ClientMessage;
    try {
      parsed = JSON.parse(message) as ClientMessage;
    } catch {
      return;
    }
    if (!parsed || typeof parsed.type !== "string") return;

    if (parsed.type === "ping") {
      const t0 = typeof parsed.t0 === "number" ? parsed.t0 : 0;
      try {
        ws.send(JSON.stringify({ type: "pong", t0, serverNow: Date.now() }));
      } catch {
        // ignore
      }
      return;
    }

    if (parsed.type === "chat_send") {
      const role = await this.membershipRole(att.userId);
      if (!role || (await this.isRoomBanned(att.userId))) return;
      const tempId = typeof parsed.tempId === "string" ? parsed.tempId : null;
      const result = await this.sendChatMessage(
        { userId: att.userId, username: att.username, displayName: att.displayName },
        parsed.text,
        tempId
      );
      if (!result.ok) {
        try {
          ws.send(JSON.stringify({ type: "error", code: result.code, message: result.error }));
        } catch {
          // ignore
        }
      }
      return;
    }

    const commandTypes = ["play", "pause", "seek", "next", "set_leader", "ended"];
    if (commandTypes.includes(parsed.type)) {
      const role = await this.membershipRole(att.userId);
      if (!role || (await this.isRoomBanned(att.userId))) return;
      if (!this.isAuthorizedForCommand(att.userId, role, parsed.type)) return;
      await this.applyPlaybackCommand(
        { userId: att.userId, username: att.username, displayName: att.displayName },
        parsed
      );
    }
  }

  async webSocketClose(
    ws: WebSocket,
    code: number,
    reason: string,
    _wasClean: boolean
  ): Promise<void> {
    try {
      ws.close(code, reason);
    } catch {
      // Already closed.
    }
    this.broadcastPresence();
  }

  async webSocketError(ws: WebSocket, _error: unknown): Promise<void> {
    try {
      ws.close(1011, "Socket error");
    } catch {
      // ignore
    }
    this.broadcastPresence();
  }
}
