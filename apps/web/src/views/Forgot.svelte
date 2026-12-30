<script lang="ts">
  import { api } from "../lib/api";
  import { navigate } from "../lib/router.svelte";

  let email = $state("");
  let sent = $state(false);
  let error = $state("");
  let busy = $state(false);

  async function submit(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    error = "";
    busy = true;
    try {
      await api("/api/auth/forgot", { method: "POST", body: { email } });
      sent = true;
    } catch (err) {
      error = err instanceof Error ? err.message : "Request failed.";
    } finally {
      busy = false;
    }
  }
</script>

<div class="page">
  <form class="card auth-card" onsubmit={submit}>
    <h2>Forgot password</h2>
    {#if sent}
      <p class="notice">
        If that address belongs to an account, a reset link has been sent. If email recovery is not
        enabled on this site, ask an admin to reset your password.
      </p>
    {:else}
      <div class="field">
        <label for="forgot-email">Email</label>
        <input id="forgot-email" type="email" bind:value={email} required autocomplete="email" />
      </div>
      <button type="submit" disabled={busy}>{busy ? "Sending…" : "Send reset link"}</button>
    {/if}
    {#if error}<p class="error">{error}</p>{/if}
    <p class="notice">
      <a href="/login" onclick={(e) => { e.preventDefault(); navigate("/login"); }}>Back to login</a>
    </p>
  </form>
</div>