<script lang="ts">
  import type { PlaylistItem } from "@moose-boys/shared";
  import { api, formatTime } from "../lib/api";

  let {
    roomId,
    playlist,
    currentId,
    canPlay,
    canReorder,
    myUserId,
    isMod,
    onPlay,
    onUpdate
  }: {
    roomId: string;
    playlist: PlaylistItem[];
    currentId: number | null;
    canPlay: boolean;
    canReorder: boolean;
    myUserId: number;
    isMod: boolean;
    onPlay: (item: PlaylistItem) => void;
    onUpdate: (playlist: PlaylistItem[]) => void;
  } = $props();

  let kind = $state<"gd" | "file">("gd");
  let source = $state("");
  let title = $state("");
  let error = $state("");
  let busy = $state(false);

  async function add(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    error = "";
    busy = true;
    try {
      const body: Record<string, string> = { kind, source: source.trim() };
      if (title.trim()) body.title = title.trim();
      const res = await api<{ playlist: PlaylistItem[] }>(
        `/api/rooms/${encodeURIComponent(roomId)}/playlist`,
        { method: "POST", body }
      );
      onUpdate(res.playlist);
      source = "";
      title = "";
    } catch (err) {
      error = err instanceof Error ? err.message : "Could not add item.";
    } finally {
      busy = false;
    }
  }

  async function remove(item: PlaylistItem): Promise<void> {
    error = "";
    try {
      await api(`/api/rooms/${encodeURIComponent(roomId)}/playlist/${item.id}`, { method: "DELETE" });
      onUpdate(playlist.filter((p) => p.id !== item.id));
    } catch (err) {
      error = err instanceof Error ? err.message : "Could not remove item.";
    }
  }

  async function move(item: PlaylistItem, direction: -1 | 1): Promise<void> {
    const index = playlist.findIndex((p) => p.id === item.id);
    const swapWith = index + direction;
    if (index === -1 || swapWith < 0 || swapWith >= playlist.length) return;
    const order = playlist.map((p) => p.id);
    [order[index], order[swapWith]] = [order[swapWith]!, order[index]!];
    error = "";
    try {
      const res = await api<{ playlist: PlaylistItem[] }>(
        `/api/rooms/${encodeURIComponent(roomId)}/playlist`,
        { method: "PATCH", body: { order } }
      );
      onUpdate(res.playlist);
    } catch (err) {
      error = err instanceof Error ? err.message : "Could not reorder.";
    }
  }

  function canDelete(item: PlaylistItem): boolean {
    return isMod || item.addedBy === myUserId;
  }
</script>

<div class="panel" style="flex:1; min-height:0;">
  <div class="panel-title">Playlist <span class="tag">{playlist.length}</span></div>
  <div class="playlist-list">
    {#if playlist.length === 0}
      <div class="roster">Playlist is empty. Add a Google Drive file or a direct video URL.</div>
    {/if}
    {#each playlist as item, i (item.id)}
      <div class="playlist-item {item.id === currentId ? 'current' : ''}">
        <span class="tag">{item.kind}</span>
        <span class="title" onclick={() => canPlay && onPlay(item)} role="button" tabindex="0" onkeydown={(e) => { if (e.key === "Enter" && canPlay) onPlay(item); }}>
          {item.title}
        </span>
        <span class="meta">{item.durationS ? formatTime(item.durationS) : "--:--"}</span>
        {#if canReorder}
          <button class="ghost small" title="Move up" disabled={i === 0} onclick={() => move(item, -1)}>↑</button>
          <button class="ghost small" title="Move down" disabled={i === playlist.length - 1} onclick={() => move(item, 1)}>↓</button>
        {/if}
        {#if canDelete(item)}
          <button class="ghost small danger" title="Remove" onclick={() => remove(item)}>✕</button>
        {/if}
      </div>
    {/each}
  </div>
  <form class="form-row" onsubmit={add}>
    <select bind:value={kind}>
      <option value="gd">Drive id</option>
      <option value="file">Direct URL</option>
    </select>
    <input placeholder={kind === "gd" ? "Drive file id" : "https://…video.mp4"} bind:value={source} required style="flex:1;" />
    <input placeholder="Title (optional)" bind:value={title} />
    <button class="small" type="submit" disabled={busy}>Add</button>
  </form>
  {#if error}<div class="search-results error">{error}</div>{/if}
</div>