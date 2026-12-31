<script lang="ts">
  import { api } from "../lib/api";

  let maxUses = $state(1);
  let days = $state(7);
  let roomId = $state("");
  let inviteResult = $state("");
  let error = $state("");
  let notice = $state("");

  let newRoomId = $state("");
  let newRoomName = $state("");
  let banUserId = $state("");
  let deleteRoomId = $state("");
  let resetUserId = $state("");
  let resetUrl = $state("");
  let resetExpires = $state(0);

  async function createResetLink(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    error = "";
    notice = "";
    resetUrl = "";
    try {
      const res = await api<{ url: string; expiresAt: number }>(
        `/api/admin/users/${encodeURIComponent(resetUserId.trim())}/reset-link`,
        { method: "POST" }
      );
      resetUrl = res.url;
      resetExpires = res.expiresAt;
    } catch (err) {
      error = err instanceof Error ? err.message : "Could not create reset link.";
    }
  }

  async function createInvite(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    error = "";
    inviteResult = "";
    try {
      const body: Record<string, unknown> = { maxUses: Number(maxUses) };
      if (days > 0) body.expiresAt = Date.now() + Number(days) * 86_400_000;
      if (roomId.trim()) body.roomId = roomId.trim();
      const res = await api<{ code: string }>("/api/admin/invites", { method: "POST", body });
      inviteResult = res.code;
    } catch (err) {
      error = err instanceof Error ? err.message : "Could not create invite.";
    }
  }

  async function createRoom(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    error = "";
    notice = "";
    try {
      await api("/api/rooms", { method: "POST", body: { id: newRoomId, name: newRoomName } });
      notice = `Room /${newRoomId} created.`;
      newRoomId = "";
      newRoomName = "";
    } catch (err) {
      error = err instanceof Error ? err.message : "Could not create room.";
    }
  }

  async function ban(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    error = "";
    notice = "";
    try {
      await api(`/api/admin/users/${encodeURIComponent(banUserId.trim())}/ban`, {
        method: "POST",
        body: { reason: "Global ban" }
      });
      notice = `User ${banUserId} banned.`;
      banUserId = "";
    } catch (err) {
      error = err instanceof Error ? err.message : "Could not ban user.";
    }
  }

  async function unban(): Promise<void> {
    error = "";
    notice = "";
    try {
      await api(`/api/admin/users/${encodeURIComponent(banUserId.trim())}/unban`, { method: "POST" });
      notice = `User ${banUserId} unbanned.`;
    } catch (err) {
      error = err instanceof Error ? err.message : "Could not unban user.";
    }
  }

  async function deleteRoom(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    error = "";
    notice = "";
    try {
      await api(`/api/admin/rooms/${encodeURIComponent(deleteRoomId.trim())}`, { method: "DELETE" });
      notice = `Room ${deleteRoomId} deleted (chat crypto-shredded).`;
      deleteRoomId = "";
    } catch (err) {
      error = err instanceof Error ? err.message : "Could not delete room.";
    }
  }
</script>

<div class="page">
  <h2>Admin</h2>
  {#if error}<p class="error">{error}</p>{/if}
  {#if notice}<p class="notice">{notice}</p>{/if}

  <div class="card" style="max-width: 520px;">
    <h3 style="margin-top: 0;">Invite codes</h3>
    <form onsubmit={createInvite}>
      <div class="field">
        <label for="invite-uses">Max uses</label>
        <input id="invite-uses" type="number" min="1" max="100" bind:value={maxUses} />
      </div>
      <div class="field">
        <label for="invite-days">Expires in days (0 = never)</label>
        <input id="invite-days" type="number" min="0" bind:value={days} />
      </div>
      <div class="field">
        <label for="invite-room">Room id (optional — also joins that room)</label>
        <input id="invite-room" bind:value={roomId} />
      </div>
      <button type="submit">Create invite code</button>
    </form>
    {#if inviteResult}
      <p style="margin-top: 12px;">
        Code (shown once): <code style="user-select: all; font-size: 15px;">{inviteResult}</code>
      </p>
    {/if}
  </div>

  <div class="card" style="max-width: 520px; margin-top: 16px;">
    <h3 style="margin-top: 0;">Create room</h3>
    <form onsubmit={createRoom}>
      <div class="field">
        <label for="admin-room-id">Room id</label>
        <input id="admin-room-id" bind:value={newRoomId} required />
      </div>
      <div class="field">
        <label for="admin-room-name">Name</label>
        <input id="admin-room-name" bind:value={newRoomName} required />
      </div>
      <button type="submit">Create room</button>
    </form>
  </div>

  <div class="card" style="max-width: 520px; margin-top: 16px;">
    <h3 style="margin-top: 0;">Global ban</h3>
    <form onsubmit={ban} style="display:flex; gap:8px; align-items:center;">
      <input placeholder="user id" bind:value={banUserId} required style="flex:1;" />
      <button type="submit" class="danger">Ban</button>
      <button type="button" class="ghost" onclick={unban}>Unban</button>
    </form>
  </div>

  <div class="card" style="max-width: 520px; margin-top: 16px;">
    <h3 style="margin-top: 0;">Password reset link</h3>
    <p class="notice" style="margin-top: 0;">
      One-time link for a user who lost their password (works without email delivery).
    </p>
    <form onsubmit={createResetLink} style="display:flex; gap:8px; align-items:center;">
      <input placeholder="user id" bind:value={resetUserId} required style="flex:1;" />
      <button type="submit">Create link</button>
    </form>
    {#if resetUrl}
      <p style="margin-top: 12px;">
        Link (shown once, expires {new Date(resetExpires).toLocaleTimeString()}):
        <a href={resetUrl} style="user-select: all; word-break: break-all;">{resetUrl}</a>
      </p>
    {/if}
  </div>

  <div class="card" style="max-width: 520px; margin-top: 16px;">
    <h3 style="margin-top: 0;">Delete room</h3>
    <form onsubmit={deleteRoom} style="display:flex; gap:8px; align-items:center;">
      <input placeholder="room id" bind:value={deleteRoomId} required style="flex:1;" />
      <button type="submit" class="danger">Delete</button>
    </form>
  </div>
</div>