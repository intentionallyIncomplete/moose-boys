<script lang="ts">
  import { api } from "../lib/api";
  import { session, loadMe } from "../lib/session.svelte";
  import { navigate } from "../lib/router.svelte";
  import type { Room } from "@moose-boys/shared";

  let joinId = $state("");
  let error = $state("");
  let busy = $state(false);
  let newRoomId = $state("");
  let newRoomName = $state("");

  async function join(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    error = "";
    busy = true;
    try {
      await api(`/api/rooms/${encodeURIComponent(joinId.trim())}/join`, { method: "POST" });
      await loadMe(true);
      navigate(`/r/${encodeURIComponent(joinId.trim())}`);
    } catch (err) {
      error = err instanceof Error ? err.message : "Could not join room.";
    } finally {
      busy = false;
    }
  }

  async function createRoom(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    error = "";
    busy = true;
    try {
      await api("/api/rooms", { method: "POST", body: { id: newRoomId, name: newRoomName } });
      newRoomId = "";
      newRoomName = "";
      await loadMe(true);
    } catch (err) {
      error = err instanceof Error ? err.message : "Could not create room.";
    } finally {
      busy = false;
    }
  }

  function open(room: Room): void {
    navigate(`/r/${encodeURIComponent(room.id)}`);
  }
</script>

<div class="page">
  <h2>Your rooms</h2>
  {#if error}<p class="error">{error}</p>{/if}

  {#if session.rooms.length === 0}
    <p class="notice">You are not in any rooms yet. Join one with a room id below.</p>
  {:else}
    <div class="room-list">
      {#each session.rooms as room (room.id)}
        <div class="card room-card" onclick={() => open(room)} role="button" tabindex="0" onkeydown={(e) => { if (e.key === "Enter") open(room); }}>
          <h3>{room.name}</h3>
          <div class="id">/{room.id}</div>
        </div>
      {/each}
    </div>
  {/if}

  <div class="card" style="margin-top: 18px; max-width: 460px;">
    <h3 style="margin-top: 0;">Join a room</h3>
    <form onsubmit={join} style="display:flex; gap:8px;">
      <input placeholder="room id" bind:value={joinId} required style="flex:1;" />
      <button type="submit" disabled={busy}>Join</button>
    </form>
  </div>

  {#if session.user?.role === "admin"}
    <div class="card" style="margin-top: 18px; max-width: 460px;">
      <h3 style="margin-top: 0;">Create a room (admin)</h3>
      <form onsubmit={createRoom}>
        <div class="field">
          <label for="new-room-id">Room id (lowercase, digits, hyphens)</label>
          <input id="new-room-id" bind:value={newRoomId} required />
        </div>
        <div class="field">
          <label for="new-room-name">Name</label>
          <input id="new-room-name" bind:value={newRoomName} required />
        </div>
        <button type="submit" disabled={busy}>Create room</button>
      </form>
    </div>
  {/if}
</div>