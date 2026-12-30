<script lang="ts">
  import { onDestroy, onMount } from "svelte";
  import {
    PING_INTERVAL_MS,
    driftAction,
    medianOffset,
    targetPosition,
    type ChatMessage,
    type ClientMessage,
    type HistoryResponse,
    type PlaylistItem,
    type PlaybackState,
    type PresenceUser,
    type Room,
    type RoomDetailResponse,
    type RoomMember,
    type RoomRole,
    type SearchResponse,
    type ServerMessage
  } from "@moose-boys/shared";
  import type { VideoPlayerElement } from "@videojs/html/video";
  import "@videojs/html/video/player";
  import "@videojs/html/video/skin";
  import { api } from "../lib/api";
  import { session } from "../lib/session.svelte";
  import ChatPanel from "../components/ChatPanel.svelte";
  import PlaylistPanel from "../components/PlaylistPanel.svelte";

  let { roomId }: { roomId: string } = $props();

  let room = $state<Room | null>(null);
  let members = $state<RoomMember[]>([]);
  let playlist = $state<PlaylistItem[]>([]);
  let presence = $state<PresenceUser[]>([]);
  let myRole = $state<RoomRole | null>(null);
  let playback = $state<PlaybackState | null>(null);
  let messages = $state<ChatMessage[]>([]);
  let pending = $state<{ tempId: string; text: string; ts: number }[]>([]);
  let hasMore = $state(false);
  let nextCursor = $state<number | null>(null);
  let chatError = $state("");
  let error = $state("");
  let connected = $state(false);

  // Video.js 10 player (<video-player> holds the store; <video> is the media element).
  let playerEl = $state<VideoPlayerElement | null>(null);
  let videoEl = $state<HTMLVideoElement | null>(null);

  let started = $state(false);
  let currentItemId = $state<number | null>(null);

  let ws: WebSocket | null = null;
  let destroyed = false;
  let offset = 0;
  const offsetSamples: number[] = [];
  let pingTimer: number | null = null;
  let syncTimer: number | null = null;
  let reconnectTimer: number | null = null;
  let lastSrcKey = "";
  // Media events we cause programmatically (server sync) must not be sent back as commands.
  let suppressUntil = 0;
  // Last time this viewer controlled playback natively; lets the leader's own input win briefly.
  let localActionAt = 0;

  const meId = $derived(session.user?.id ?? 0);
  const currentItem = $derived(playlist.find((p) => p.id === currentItemId) ?? null);
  const isMod = $derived(myRole === "owner" || myRole === "moderator");
  const isLeader = $derived(!!playback && playback.leaderUserId === meId);
  const canControl = $derived(isMod || isLeader);
  const myName = $derived(session.user?.displayName ?? "");

  onMount(() => {
    void init();
    syncTimer = window.setInterval(syncTick, 1000);
  });

  onDestroy(() => {
    destroyed = true;
    if (syncTimer !== null) window.clearInterval(syncTimer);
    stopPing();
    if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
    if (ws) {
      try {
        ws.close();
      } catch {
        // ignore
      }
    }
  });

  async function init(): Promise<void> {
    try {
      const detail = await api<RoomDetailResponse>(`/api/rooms/${encodeURIComponent(roomId)}`);
      applyDetail(detail);
    } catch (err) {
      error = err instanceof Error ? err.message : "Could not load room.";
      return;
    }
    connect();
  }

  function applyDetail(detail: RoomDetailResponse): void {
    room = detail.room;
    members = detail.members;
    playlist = detail.playlist;
    myRole = detail.role;
    setPlayback(detail.playback);
  }

  async function reloadDetail(): Promise<void> {
    try {
      const detail = await api<RoomDetailResponse>(`/api/rooms/${encodeURIComponent(roomId)}`);
      members = detail.members;
      playlist = detail.playlist;
      myRole = detail.role;
    } catch {
      // ignore refresh errors
    }
  }

  /* ---------------------------------- websocket -------------------------------- */

  function connect(): void {
    if (destroyed) return;
    const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
    const sock = new WebSocket(
      `${proto}//${window.location.host}/ws/rooms/${encodeURIComponent(roomId)}`
    );
    ws = sock;
    sock.onopen = () => {
      connected = true;
      startPing();
    };
    sock.onclose = () => {
      connected = false;
      stopPing();
      if (!destroyed) reconnectTimer = window.setTimeout(connect, 1500);
    };
    sock.onerror = () => {
      try {
        sock.close();
      } catch {
        // ignore
      }
    };
    sock.onmessage = (event) => {
      try {
        handleServerMessage(JSON.parse(String(event.data)) as ServerMessage);
      } catch {
        // ignore malformed frames
      }
    };
  }

  function send(msg: ClientMessage): boolean {
    if (!ws || ws.readyState !== WebSocket.OPEN) return false;
    ws.send(JSON.stringify(msg));
    return true;
  }

  function sendCommand(msg: ClientMessage): void {
    localActionAt = performance.now();
    send(msg);
  }

  function startPing(): void {
    stopPing();
    send({ type: "ping", t0: Date.now() });
    pingTimer = window.setInterval(() => send({ type: "ping", t0: Date.now() }), PING_INTERVAL_MS);
  }

  function stopPing(): void {
    if (pingTimer !== null) {
      window.clearInterval(pingTimer);
      pingTimer = null;
    }
  }

  function handleServerMessage(msg: ServerMessage): void {
    switch (msg.type) {
      case "hello": {
        room = msg.room;
        members = msg.members;
        playlist = msg.playlist;
        presence = msg.presence;
        myRole = msg.role;
        offset = msg.serverNow - Date.now();
        setPlayback(msg.playback);
        void loadHistory(false);
        break;
      }
      case "pong": {
        const now = Date.now();
        const rtt = now - msg.t0;
        offsetSamples.push(msg.serverNow + rtt / 2 - now);
        if (offsetSamples.length > 10) offsetSamples.shift();
        offset = medianOffset(offsetSamples);
        break;
      }
      case "playback": {
        setPlayback(msg);
        break;
      }
      case "playlist": {
        playlist = msg.playlist;
        break;
      }
      case "presence": {
        presence = msg.users;
        break;
      }
      case "chat_message": {
        if (msg.tempId) pending = pending.filter((p) => p.tempId !== msg.tempId);
        upsertMessage(msg.message);
        break;
      }
      case "chat_deleted": {
        messages = messages.filter((m) => m.id !== msg.id);
        break;
      }
      case "error": {
        chatError = msg.message;
        pending = [];
        break;
      }
    }
  }

  /* ------------------------------------- chat ----------------------------------- */

  function upsertMessage(message: ChatMessage): void {
    if (messages.some((m) => m.id === message.id)) return;
    messages = [...messages, message].sort((a, b) => a.seq - b.seq);
  }

  async function loadHistory(older: boolean): Promise<void> {
    if (older && (!nextCursor || nextCursor === null)) return;
    const url = `/api/rooms/${encodeURIComponent(roomId)}/messages?limit=50${
      older && nextCursor !== null ? `&before=${nextCursor}` : ""
    }`;
    try {
      const res = await api<HistoryResponse>(url);
      const page = res.messages.slice().reverse();
      const existing = new Set(messages.map((m) => m.id));
      messages = [...page.filter((m) => !existing.has(m.id)), ...messages].sort(
        (a, b) => a.seq - b.seq
      );
      nextCursor = res.nextCursor;
      hasMore = res.nextCursor !== null;
    } catch (err) {
      chatError = err instanceof Error ? err.message : "Could not load messages.";
    }
  }

  function sendChat(text: string): void {
    chatError = "";
    const tempId = crypto.randomUUID();
    const ok = send({ type: "chat_send", tempId, text });
    if (!ok) {
      chatError = "Not connected.";
      return;
    }
    pending = [...pending, { tempId, text, ts: Date.now() }];
  }

  async function deleteMessage(id: string): Promise<void> {
    chatError = "";
    try {
      await api(`/api/rooms/${encodeURIComponent(roomId)}/messages/${encodeURIComponent(id)}`, {
        method: "DELETE"
      });
      messages = messages.filter((m) => m.id !== id);
    } catch (err) {
      chatError = err instanceof Error ? err.message : "Could not delete message.";
    }
  }

  async function searchMessages(q: string): Promise<ChatMessage[]> {
    const res = await api<SearchResponse>(
      `/api/rooms/${encodeURIComponent(roomId)}/search?q=${encodeURIComponent(q)}&limit=20`
    );
    return res.messages;
  }

  /* ------------------------------------ playback ---------------------------------- */

  function playerStore() {
    return playerEl?.store ?? null;
  }

  /** True while a media event is the echo of something we did to follow the server. */
  function isSuppressed(): boolean {
    return performance.now() < suppressUntil;
  }

  /** Run a programmatic media change without it being treated as a user command. */
  function programmatic(fn: () => void): void {
    suppressUntil = performance.now() + 300;
    fn();
  }

  function setPlayback(pb: PlaybackState): void {
    playback = {
      seq: pb.seq,
      currentItemId: pb.currentItemId,
      playing: pb.playing,
      position: pb.position,
      updatedAt: pb.updatedAt,
      leaderUserId: pb.leaderUserId
    };
    if (pb.currentItemId !== currentItemId) {
      currentItemId = pb.currentItemId;
    } else {
      applyServerState();
    }
  }

  function serverNowEst(): number {
    return Date.now() + offset;
  }

  function target(): number {
    if (!playback) return 0;
    return targetPosition(playback.position, playback.updatedAt, playback.playing, serverNowEst());
  }

  /** Apply a new server playback state to the Video.js player. */
  function applyServerState(): void {
    const v = videoEl;
    const store = playerStore();
    const pb = playback;
    if (!v || !store || !pb || v.readyState < 1) return;
    if (pb.currentItemId === null || pb.currentItemId !== currentItemId) return;
    const tgt = target();
    const pendingLocal = canControl && performance.now() - localActionAt < 1200;
    programmatic(() => {
      if (!pb.playing) {
        if (!v.paused) store.pause();
        if (Math.abs(v.currentTime - tgt) > 0.5) void store.seek(Math.max(0, tgt));
      } else if (started && !pendingLocal) {
        if (v.paused) void store.play().catch(() => undefined);
        if (Math.abs(v.currentTime - tgt) > 1.5) void store.seek(Math.max(0, tgt));
      }
    });
  }

  /** Drift correction: followers are continuously nudged toward the server timeline. */
  function syncTick(): void {
    const v = videoEl;
    const store = playerStore();
    const pb = playback;
    if (!v || !store || !pb || !started || v.readyState < 1) return;
    if (pb.currentItemId === null || pb.currentItemId !== currentItemId) return;
    const pendingLocal = canControl && performance.now() - localActionAt < 1500;
    const tgt = target();
    if (!pb.playing) {
      if (pendingLocal) return;
      programmatic(() => {
        if (!v.paused) store.pause();
        if (Math.abs(v.currentTime - tgt) > 0.5) void store.seek(Math.max(0, tgt));
      });
      return;
    }
    if (v.paused) {
      if (pendingLocal) return;
      programmatic(() => {
        void store.play().catch(() => undefined);
      });
    }
    const action = driftAction(v.currentTime, tgt);
    if (action.kind === "seek") {
      programmatic(() => {
        v.currentTime = Math.max(0, action.to);
        v.playbackRate = 1;
      });
    } else if (action.kind === "nudge") {
      if (Math.abs(v.playbackRate - action.rate) > 0.001) {
        programmatic(() => {
          v.playbackRate = action.rate;
        });
      }
    }
  }

  /* ------------------------- native player events = user intent ------------------------ */

  function onVideoPlay(): void {
    started = true;
    if (!canControl || isSuppressed()) return;
    sendCommand({ type: "play", position: videoEl?.currentTime ?? 0 });
  }

  function onVideoPause(): void {
    const v = videoEl;
    if (!v || !canControl || isSuppressed() || v.ended) return;
    sendCommand({ type: "pause", position: v.currentTime });
  }

  function onVideoSeeked(): void {
    const v = videoEl;
    if (!v || !canControl || isSuppressed()) return;
    sendCommand({ type: "seek", position: v.currentTime });
  }

  function onRateChange(): void {
    const v = videoEl;
    const store = playerStore();
    if (!v || !store || isSuppressed()) return;
    // Playback speed stays 1x so the room timeline cannot drift apart; the speed menu reverts.
    if (Math.abs(v.playbackRate - 1) > 0.001) {
      programmatic(() => store.setPlaybackRate(1));
    }
  }

  function startWatching(): void {
    started = true;
    const v = videoEl;
    const store = playerStore();
    if (!v || !store) return;
    if (v.readyState >= 1) {
      const tgt = target();
      programmatic(() => {
        if (Number.isFinite(tgt)) void store.seek(Math.max(0, tgt));
        if (playback?.playing) void store.play().catch(() => undefined);
      });
    }
  }

  function onLoadedMetadata(): void {
    const v = videoEl;
    const store = playerStore();
    const pb = playback;
    if (!v || !store || !pb) return;
    if (pb.playing && started) {
      const tgt = target();
      programmatic(() => {
        if (Number.isFinite(tgt) && Math.abs(v.currentTime - tgt) > 0.5) {
          void store.seek(Math.max(0, tgt));
        }
        void store.play().catch(() => undefined);
      });
    }
  }

  function onEnded(): void {
    if (isLeader && currentItemId !== null && playback?.currentItemId === currentItemId) {
      sendCommand({ type: "ended", itemId: currentItemId });
    }
  }

  function nextItem(): void {
    if (canControl) sendCommand({ type: "next" });
  }

  function setLeader(userId: number): void {
    if (isMod) sendCommand({ type: "set_leader", userId });
  }

  function playItem(item: PlaylistItem): void {
    if (!canControl) return;
    void api(`/api/rooms/${encodeURIComponent(roomId)}/playlist/${item.id}/play`, {
      method: "POST",
      body: {}
    }).catch(() => undefined);
  }

  function updatePlaylist(next: PlaylistItem[]): void {
    playlist = next;
  }

  // Source changes: point the Video.js media element at the current playlist item.
  $effect(() => {
    const v = videoEl;
    const item = currentItem;
    if (!v) return;
    const key = item ? String(item.id) : "";
    if (key === lastSrcKey) return;
    lastSrcKey = key;
    if (!item) {
      v.removeAttribute("src");
      v.load();
      return;
    }
    v.src = item.kind === "gd" ? `/gdstream/${encodeURIComponent(item.source)}` : item.source;
    v.load();
  });

  // Only the leader / mods get the player's native controls.
  $effect(() => {
    const store = playerStore();
    if (!store) return;
    store.setControls(canControl);
  });

  /* ------------------------------ membership actions ------------------------------ */

  async function changeRole(userId: number, role: string): Promise<void> {
    try {
      await api(`/api/rooms/${encodeURIComponent(roomId)}/members/${userId}/role`, {
        method: "POST",
        body: { role }
      });
      await reloadDetail();
    } catch (err) {
      error = err instanceof Error ? err.message : "Could not change role.";
    }
  }

  async function banMember(userId: number): Promise<void> {
    try {
      await api(`/api/rooms/${encodeURIComponent(roomId)}/bans`, {
        method: "POST",
        body: { userId, reason: "Removed by moderator" }
      });
      await reloadDetail();
      if (userId === meId) window.location.pathname = "/rooms";
    } catch (err) {
      error = err instanceof Error ? err.message : "Could not ban member.";
    }
  }

  async function makeOwner(userId: number): Promise<void> {
    try {
      await api(`/api/rooms/${encodeURIComponent(roomId)}/transfer`, {
        method: "POST",
        body: { userId }
      });
      await reloadDetail();
    } catch (err) {
      error = err instanceof Error ? err.message : "Could not transfer ownership.";
    }
  }
</script>

{#if error}
  <div class="page"><div class="card error">{error}</div></div>
{:else}
  <div class="room-layout">
    <div style="display:flex; flex-direction:column; gap:14px; min-height:0; min-width:0;">
      <div class="panel">
        <div class="panel-title">
          <span>{room?.name ?? roomId}</span>
          <span class="tag">/{roomId}</span>
          <span class="spacer" style="flex:1;"></span>
          <span class="tag" style:color={connected ? "var(--accent)" : "var(--danger)"}>
            {connected ? "connected" : "reconnecting…"}
          </span>
        </div>
        <div class="player-shell">
          <video-player bind:this={playerEl}>
            <video-skin>
              <video
                bind:this={videoEl}
                playsinline
                preload="metadata"
                onloadedmetadata={onLoadedMetadata}
                onplay={onVideoPlay}
                onpause={onVideoPause}
                onseeked={onVideoSeeked}
                onended={onEnded}
                onratechange={onRateChange}
              ></video>
            </video-skin>
          </video-player>
          {#if !currentItem}
            <div class="player-overlay">
              {playlist.length === 0
                ? "Playlist is empty — add an item below."
                : "Nothing playing yet — click an item in the playlist below to start."}
            </div>
          {:else if playback?.playing && !started}
            <div class="player-overlay">
              <button onclick={startWatching}>▶ Click to start watching</button>
            </div>
          {/if}
        </div>
        <div class="player-controls">
          {#if canControl}
            <button class="ghost small" onclick={nextItem}>Next item ⏭</button>
            <span class="tag">{isLeader ? "you are the leader" : "moderator controls"}</span>
          {:else}
            <span class="tag">
              {playback?.playing ? "Playing" : "Paused"} — leader/mods control playback
            </span>
          {/if}
          <span class="spacer"></span>
          <span class="tag"
            >leader: {members.find((m) => m.userId === playback?.leaderUserId)?.displayName ??
              "—"}</span
          >
          {#if isMod}
            <select
              title="Set leader"
              value={playback?.leaderUserId ?? ""}
              onchange={(e) => setLeader(Number(e.currentTarget.value))}
            >
              {#each members as m (m.userId)}
                <option value={m.userId}>{m.displayName}</option>
              {/each}
            </select>
          {/if}
        </div>
      </div>

      <PlaylistPanel
        {roomId}
        {playlist}
        currentId={currentItemId}
        canPlay={canControl}
        canReorder={isMod}
        myUserId={meId}
        {isMod}
        onPlay={playItem}
        onUpdate={updatePlaylist}
      />
    </div>

    <div style="display:flex; flex-direction:column; gap:14px; min-height:0; min-width:0;">
      <ChatPanel
        {messages}
        {pending}
        meId={meId}
        myName={myName}
        canModerate={isMod}
        {hasMore}
        onSend={sendChat}
        onDelete={deleteMessage}
        onLoadOlder={() => loadHistory(true)}
        onSearch={searchMessages}
      />
      <div class="panel">
        <div class="panel-title">
          Members <span class="tag">{members.length}</span>
          <span class="tag">{presence.length} online</span>
        </div>
        <div class="roster" style="flex-direction:column;">
          {#each members as m (m.userId)}
            <div style="display:flex; align-items:center; gap:6px;">
              <span class="who" style="color:var(--text);">{m.displayName}</span>
              <span class="tag {m.role}">{m.role}</span>
              {#if presence.some((p) => p.userId === m.userId)}<span style="color:var(--accent);"
                  >●</span
                >{/if}
              <span style="flex:1;"></span>
              {#if myRole === "owner" && m.role !== "owner"}
                <select
                  value={m.role}
                  title="Change role"
                  onchange={(e) => changeRole(m.userId, e.currentTarget.value)}
                >
                  <option value="member">member</option>
                  <option value="moderator">moderator</option>
                </select>
                <button class="ghost small" onclick={() => makeOwner(m.userId)}>Make owner</button>
              {/if}
              {#if isMod && m.userId !== meId && m.role !== "owner" && !(myRole === "moderator" && m.role === "moderator")}
                <button class="ghost small danger" onclick={() => banMember(m.userId)}>Ban</button>
              {/if}
            </div>
          {/each}
        </div>
      </div>
      {#if chatError}<div class="error" style="padding:0 14px;">{chatError}</div>{/if}
    </div>
  </div>
{/if}
