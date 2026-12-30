<script lang="ts">
  import { api } from "../lib/api";
  import { loadMe } from "../lib/session.svelte";
  import { navigate } from "../lib/router.svelte";

  let username = $state("");
  let password = $state("");
  let inviteCode = $state("");
  let email = $state("");
  let error = $state("");
  let busy = $state(false);

  async function submit(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    error = "";
    busy = true;
    try {
      const body: Record<string, string> = { username, password, inviteCode };
      if (email.trim()) body.email = email.trim();
      await api("/api/auth/register", { method: "POST", body });
      await loadMe(true);
      navigate("/rooms");
    } catch (err) {
      error = err instanceof Error ? err.message : "Registration failed.";
    } finally {
      busy = false;
    }
  }
</script>

<div class="page">
  <form class="card auth-card" onsubmit={submit}>
    <h2>Register</h2>
    <div class="field">
      <label for="reg-invite">Invite code</label>
      <input id="reg-invite" bind:value={inviteCode} required autocomplete="off" />
    </div>
    <div class="field">
      <label for="reg-username">Username</label>
      <input id="reg-username" bind:value={username} required autocomplete="username" />
    </div>
    <div class="field">
      <label for="reg-password">Password (min 10 chars)</label>
      <input id="reg-password" type="password" bind:value={password} required autocomplete="new-password" />
    </div>
    <div class="field">
      <label for="reg-email">Email (optional, recovery only)</label>
      <input id="reg-email" type="email" bind:value={email} autocomplete="email" />
    </div>
    {#if error}<p class="error">{error}</p>{/if}
    <button type="submit" disabled={busy}>{busy ? "Creating account…" : "Create account"}</button>
    <p class="notice">
      Already registered? <a href="/login" onclick={(e) => { e.preventDefault(); navigate("/login"); }}>Log in</a>
    </p>
  </form>
</div>