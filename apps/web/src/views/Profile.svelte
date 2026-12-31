<script lang="ts">
  import { onMount } from "svelte";
  import type { Profile } from "@moose-boys/shared";
  import { api } from "../lib/api";
  import { loadMe } from "../lib/session.svelte";
  import { navigate } from "../lib/router.svelte";

  let profile = $state<Profile | null>(null);
  let loadError = $state("");
  let username = $state("");
  let displayName = $state("");
  let email = $state("");
  let profileMsg = $state("");
  let profileErr = $state("");
  let profileBusy = $state(false);

  let currentPassword = $state("");
  let newPassword = $state("");
  let confirmPassword = $state("");
  let pwMsg = $state("");
  let pwErr = $state("");
  let pwBusy = $state(false);

  onMount(async () => {
    try {
      const p = await api<Profile>("/api/auth/profile");
      profile = p;
      username = p.username;
      displayName = p.displayName;
      email = p.email ?? "";
    } catch (err) {
      loadError = err instanceof Error ? err.message : "Could not load your profile.";
    }
  });

  async function saveProfile(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    profileMsg = "";
    profileErr = "";
    profileBusy = true;
    try {
      const p = await api<Profile>("/api/auth/profile", {
        method: "PATCH",
        body: { username, displayName, email }
      });
      profile = p;
      username = p.username;
      displayName = p.displayName;
      email = p.email ?? "";
      profileMsg = "Saved.";
      await loadMe(true);
    } catch (err) {
      profileErr = err instanceof Error ? err.message : "Could not save.";
    } finally {
      profileBusy = false;
    }
  }

  async function changePassword(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    pwMsg = "";
    pwErr = "";
    if (newPassword !== confirmPassword) {
      pwErr = "New passwords do not match.";
      return;
    }
    pwBusy = true;
    try {
      await api("/api/auth/password", {
        method: "POST",
        body: { currentPassword, newPassword }
      });
      currentPassword = "";
      newPassword = "";
      confirmPassword = "";
      pwMsg = "Password changed. Other sessions were signed out.";
    } catch (err) {
      pwErr = err instanceof Error ? err.message : "Could not change password.";
    } finally {
      pwBusy = false;
    }
  }
</script>

<div class="page">
  <h2>Profile</h2>
  {#if loadError}
    <p class="error">{loadError}</p>
  {:else if profile}
    <div class="card" style="max-width: 460px;">
      <h3 style="margin-top: 0;">Account</h3>
      <p class="notice" style="margin-top: 0;">
        Signed in as <strong>{profile.username}</strong> ({profile.role})
      </p>
      <form onsubmit={saveProfile}>
        <div class="field">
          <label for="profile-username">Username (used to log in)</label>
          <input id="profile-username" bind:value={username} maxlength="20" required minlength="3" autocomplete="username" />
        </div>
        <div class="field">
          <label for="profile-name">Display name</label>
          <input id="profile-name" bind:value={displayName} maxlength="40" required autocomplete="nickname" />
        </div>
        <div class="field">
          <label for="profile-email">Recovery email (optional)</label>
          <input id="profile-email" type="email" bind:value={email} autocomplete="email" />
          <span class="notice">Password reset links are emailed here. Without one, an admin must issue a reset link.</span>
        </div>
        {#if profileErr}<p class="error">{profileErr}</p>{/if}
        {#if profileMsg}<p class="notice">{profileMsg}</p>{/if}
        <button type="submit" disabled={profileBusy}>{profileBusy ? "Saving…" : "Save"}</button>
      </form>
    </div>

    <div class="card" style="max-width: 460px; margin-top: 16px;">
      <h3 style="margin-top: 0;">Change password</h3>
      <form onsubmit={changePassword}>
        <div class="field">
          <label for="pw-current">Current password</label>
          <input id="pw-current" type="password" bind:value={currentPassword} required autocomplete="current-password" />
        </div>
        <div class="field">
          <label for="pw-new">New password (min 10 characters)</label>
          <input id="pw-new" type="password" bind:value={newPassword} required minlength="10" autocomplete="new-password" />
        </div>
        <div class="field">
          <label for="pw-confirm">Confirm new password</label>
          <input id="pw-confirm" type="password" bind:value={confirmPassword} required autocomplete="new-password" />
        </div>
        {#if pwErr}<p class="error">{pwErr}</p>{/if}
        {#if pwMsg}<p class="notice">{pwMsg}</p>{/if}
        <button type="submit" disabled={pwBusy}>{pwBusy ? "Changing…" : "Change password"}</button>
      </form>
    </div>

    <div class="card" style="max-width: 460px; margin-top: 16px;">
      <h3 style="margin-top: 0;">Lost your password?</h3>
      <p class="notice" style="margin-top: 0;">
        <a href="/forgot" onclick={(e) => { e.preventDefault(); navigate("/forgot"); }}>Forgot password</a> emails a
        reset link to your recovery email. If no email arrives, ask an admin to generate a one-time
        reset link from the Admin page.
      </p>
    </div>
  {:else}
    <p class="notice">Loading…</p>
  {/if}
</div>
