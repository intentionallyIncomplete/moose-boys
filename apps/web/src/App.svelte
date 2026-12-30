<script lang="ts">
  import { onMount } from "svelte";
  import { router, navigate } from "./lib/router.svelte";
  import { session, loadMe, logout } from "./lib/session.svelte";
  import Login from "./views/Login.svelte";
  import Register from "./views/Register.svelte";
  import Forgot from "./views/Forgot.svelte";
  import Reset from "./views/Reset.svelte";
  import Rooms from "./views/Rooms.svelte";
  import Admin from "./views/Admin.svelte";
  import RoomView from "./views/Room.svelte";

  onMount(() => {
    void loadMe();
  });

  const path = $derived(router.path);
  const publicPaths = ["/login", "/register", "/forgot", "/reset"];
  const roomId = $derived(path.startsWith("/r/") ? decodeURIComponent(path.slice(3)) : "");

  $effect(() => {
    if (!session.ready) return;
    if (!session.user && !publicPaths.includes(path)) {
      navigate("/login", true);
    } else if (session.user && ["/", "/login", "/register"].includes(path)) {
      navigate("/rooms", true);
    }
  });

  async function doLogout(): Promise<void> {
    await logout();
    navigate("/login");
  }
</script>

{#if session.user}
  <header class="topbar">
    <a class="brand" href="/rooms" onclick={(e) => { e.preventDefault(); navigate("/rooms"); }}>MOOSE BOYS</a>
    <a href="/rooms" onclick={(e) => { e.preventDefault(); navigate("/rooms"); }}>Rooms</a>
    {#if session.user.role === "admin"}
      <a href="/admin" onclick={(e) => { e.preventDefault(); navigate("/admin"); }}>Admin</a>
    {/if}
    <span class="spacer"></span>
    <span class="who">{session.user.displayName}</span>
    <button class="ghost small" onclick={doLogout}>Log out</button>
  </header>
{/if}

<main>
  {#if !session.ready}
    <div class="page notice">Loading…</div>
  {:else if path === "/login"}
    <Login />
  {:else if path === "/register"}
    <Register />
  {:else if path === "/forgot"}
    <Forgot />
  {:else if path === "/reset"}
    <Reset />
  {:else if !session.user}
    <div class="page notice">Redirecting…</div>
  {:else if path === "/rooms"}
    <Rooms />
  {:else if path === "/admin"}
    {#if session.user.role === "admin"}
      <Admin />
    {:else}
      <div class="page error">Admin only.</div>
    {/if}
  {:else if roomId}
    {#key roomId}
      <RoomView {roomId} />
    {/key}
  {:else}
    <div class="page">
      <div class="card">Page not found. <a href="/rooms" onclick={(e) => { e.preventDefault(); navigate("/rooms"); }}>Back to rooms</a></div>
    </div>
  {/if}
</main>