<script lang="ts">
  import { renderSegments } from "../lib/linkify";

  let { text }: { text: string } = $props();
  const segments = $derived(renderSegments(text));
</script>

{#each segments as seg, i (i)}
  {#if seg.type === "text"}{seg.value}{:else if seg.type === "link"}<a href={seg.href} target="_blank" rel="noopener noreferrer nofollow">{seg.value}</a>{:else}<span title={seg.token}>{seg.glyph}</span>{/if}
{/each}