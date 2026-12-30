<script lang="ts">
  import { api } from "../lib/api";
  import { loadMe } from "../lib/session.svelte";
  import { navigate } from "../lib/router.svelte";

  let username = $state("");
  let password = $state("");
  let error = $state("");
  let busy = $state(false);

  async function submit(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    error = "";
    busy = true;
    try {
      await api("/api/auth/login", { method: "POST", body: { username, password } });
      await loadMe(true);
      navigate("/rooms");
    } catch (err) {
      error = err instanceof Error ? err.message : "Login failed.";
    } finally {
      busy = false;
    }
  }
</script>

<div class="page">
  <form class="card auth-card" onsubmit={submit}>
    <h2>Log in</h2>
    <div class="field">
      <label for="login-username">Username</label>
      <input id="login-username" bind:value={username} autocomplete="username" required />
    </div>
    <div class="field">
      <label for="login-password">Password</label>
      <input id="login-password" type="password" bind:value={password} autocomplete="current-password" required />
    </div>
    {#if error}<p class="error">{error}</p>{/if}
    <button type="submit" disabled={busy}>{busy ? "Logging in…" : "Log in"}</button>
    <p class="notice">
      <a href="/register" onclick={(e) => { e.preventDefault(); navigate("/register"); }}>Register with an invite code</a>
      · <a href="/forgot" onclick={(e) => { e.preventDefault(); navigate("/forgot"); }}>Forgot password?</a>
    </p>
  </form>
</div>