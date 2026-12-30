<script lang="ts">
  import type { ChatMessage } from "@moose-boys/shared";
  import MessageText from "./MessageText.svelte";
  import { EMOTES } from "../lib/emotes";

  let {
    messages,
    pending,
    meId,
    myName,
    canModerate,
    hasMore,
    onSend,
    onDelete,
    onLoadOlder,
    onSearch
  }: {
    messages: ChatMessage[];
    pending: { tempId: string; text: string; ts: number }[];
    meId: number;
    myName: string;
    canModerate: boolean;
    hasMore: boolean;
    onSend: (text: string) => void;
    onDelete: (id: string) => void;
    onLoadOlder: () => void;
    onSearch: (q: string) => Promise<ChatMessage[]>;
  } = $props();

  let draft = $state("");
  let scroller = $state<HTMLDivElement | null>(null);
  let searchQuery = $state("");
  let searchResults = $state<ChatMessage[] | null>(null);
  let searching = $state(false);
  let searchError = $state("");

  $effect(() => {
    // Follow the newest message.
    void messages.length;
    void pending.length;
    if (scroller) scroller.scrollTop = scroller.scrollHeight;
  });

  function submit(event: SubmitEvent): void {
    event.preventDefault();
    const text = draft.trim();
    if (!text) return;
    onSend(text);
    draft = "";
  }

  function insertEmote(token: string): void {
    draft = draft.length > 0 && !draft.endsWith(" ") ? `${draft} ${token} ` : `${draft}${token} `;
  }

  async function runSearch(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    const q = searchQuery.trim();
    if (!q) {
      searchResults = null;
      return;
    }
    searching = true;
    searchError = "";
    try {
      searchResults = await onSearch(q);
    } catch (err) {
      searchError = err instanceof Error ? err.message : "Search failed.";
      searchResults = null;
    } finally {
      searching = false;
    }
  }

  function timeOf(ts: number): string {
    return new Date(ts).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  }
</script>

<div class="panel chat-wrap" style="flex:1; min-height:0;">
  <div class="panel-title">Chat</div>
  <form onsubmit={runSearch} style="display:flex; gap:6px; padding:8px; border-bottom:1px solid var(--border);">
    <input placeholder="Search messages…" bind:value={searchQuery} style="flex:1; padding:6px 8px; font-size:12px;" />
    <button class="ghost small" type="submit" disabled={searching}>{searching ? "…" : "Search"}</button>
  </form>
  {#if searchError}<div class="search-results error">{searchError}</div>{/if}
  {#if searchResults}
    <div class="search-results">
      <div style="display:flex; justify-content:space-between;">
        <strong>{searchResults.length === 0 ? "No matches" : `${searchResults.length} match(es)`}</strong>
        <button class="ghost small" onclick={() => { searchResults = null; searchQuery = ""; }}>Close</button>
      </div>
      {#each searchResults as m (m.id)}
        <div class="chat-msg">
          <span class="who">{m.senderName}</span>
          <span class="when">{timeOf(m.ts)}</span>
          <span class="text"><MessageText text={m.text} /></span>
        </div>
      {/each}
    </div>
  {/if}

  <div class="chat-messages" bind:this={scroller}>
    {#if hasMore}
      <button class="ghost small" onclick={onLoadOlder} style="align-self:center;">Load older messages</button>
    {/if}
    {#each messages as msg (msg.id)}
      <div class="chat-msg">
        <span class="who">{msg.senderName}</span>
        <span class="when">{timeOf(msg.ts)}</span>
        <span class="text"><MessageText text={msg.text} /></span>
        {#if msg.senderId === meId || canModerate}
          <button class="del" title="Delete message" onclick={() => onDelete(msg.id)}>✕</button>
        {/if}
      </div>
    {/each}
    {#each pending as p (p.tempId)}
      <div class="chat-msg" style="opacity:0.55;">
        <span class="who">{myName}</span>
        <span class="when">{timeOf(p.ts)}</span>
        <span class="text"><MessageText text={p.text} /></span>
      </div>
    {/each}
  </div>

  <div class="emote-picker">
    {#each EMOTES as emote (emote.token)}
      <button type="button" title={emote.token} onclick={() => insertEmote(emote.token)}>{emote.glyph}</button>
    {/each}
  </div>

  <form class="chat-form" onsubmit={submit}>
    <input placeholder="Say something…" bind:value={draft} maxlength="2000" autocomplete="off" />
    <button type="submit">Send</button>
  </form>
</div>