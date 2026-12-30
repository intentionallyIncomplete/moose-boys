<script lang="ts">
  import { api } from "../lib/api";
  import { router, navigate } from "../lib/router.svelte";

  const token = $derived(new URLSearchParams(router.search).get("token") ?? "");
  let password = $state("");
  let error = $state("");
  let done = $state(false);
  let busy = $state(false);

  async function submit(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    error = "";
    busy = true;
    try {
      await api("/api/auth/reset", { method: "POST", body: { token, password } });
      done = true;
    } catch (err) {
      error = err instanceof Error ? err.message : "Reset failed.";
    } finally {
      busy = false;
    }
  }
</script>

<div class="page">
  <form class="card auth-card" onsubmit={submit}>
    <h2>Reset password</h2>
    {#if done}
      <p class="notice">Password updated. You can log in now.</p>
      <button type="button" onclick={() => navigate("/login")}>Go to login</button>
    {:else if !token}
      <p class="error">Missing reset token.</p>
    {:else}
      <div class="field">
        <label for="reset-password">New password (min 10 chars)</label>
        <input id="reset-password" type="password" bind:value={password} required autocomplete="new-password" />
      </div>
      {#if error}<p class="error">{error}</p>{/if}
      <button type="submit" disabled={busy}>{busy ? "Saving…" : "Set new password"}</button>
    {/if}
  </form>
</div>