<script lang="ts">
  // Native <dialog>: the browser supplies the modal semantics, focus trapping, top layer,
  // Esc/back dismissal and focus return. No role="dialog", aria-modal or focus trap here.
  let { dialog = $bindable() }: { dialog: HTMLDialogElement | null } = $props();

  interface ShortcutItem {
    combos: string[];
    label: string;
  }

  interface ShortcutGroup {
    id: string;
    title: string;
    items: ShortcutItem[];
  }

  const groups: ShortcutGroup[] = [
    {
      id: "site",
      title: "Site",
      items: [
        { combos: ["Ctrl + \\"], label: "Show or hide this sheet" },
        { combos: ["Esc"], label: "Close this sheet" },
        { combos: ["Enter"], label: "Send a chat message (in the chat box)" }
      ]
    },
    {
      id: "video",
      title: "Video controls",
      items: [
        { combos: ["Space", "K"], label: "Play / pause" },
        { combos: ["M"], label: "Mute / unmute" },
        { combos: ["F"], label: "Fullscreen" },
        { combos: ["C"], label: "Captions (when the video has them)" },
        { combos: ["I"], label: "Picture-in-picture" },
        { combos: ["←", "J"], label: "Seek back 10 seconds" },
        { combos: ["→", "L"], label: "Seek forward 10 seconds" },
        { combos: ["↑", "↓"], label: "Volume up / down" },
        { combos: ["0", "9"], label: "Jump to 0%–90% of the video" },
        { combos: ["<", ">"], label: "Speed down / up (this room stays at 1×)" }
      ]
    }
  ];
</script>

<dialog
  id="shortcuts-dialog"
  class="shortcuts-dialog"
  aria-labelledby="shortcuts-title"
  bind:this={dialog}
  {...({ closedby: "any" } as Record<string, string>)}
>
  <div class="shortcuts-head">
    <h1 id="shortcuts-title">Keyboard shortcuts</h1>
    <form method="dialog">
      <!-- svelte-ignore a11y_autofocus -->
      <!-- Initial focus on the safe Close control, per the native dialog pattern. -->
      <button class="ghost small" autofocus>Close</button>
    </form>
  </div>
  <div class="shortcuts-groups">
    {#each groups as group (group.id)}
      <section aria-labelledby={`shortcuts-${group.id}`}>
        <h2 id={`shortcuts-${group.id}`}>{group.title}</h2>
        <dl class="shortcuts-list">
          {#each group.items as item (item.label)}
            <div>
              <dt>
                {#each item.combos as combo, comboIndex (combo)}
                  {#if comboIndex > 0}<span class="shortcuts-or">/</span>{/if}
                  {#each combo.split(" + ") as key, keyIndex (key)}
                    {#if keyIndex > 0}<span class="shortcuts-or">+</span>{/if}<kbd>{key}</kbd>
                  {/each}
                {/each}
              </dt>
              <dd>{item.label}</dd>
            </div>
          {/each}
        </dl>
      </section>
    {/each}
  </div>
  <p class="shortcuts-note">
    Video shortcuts use the player’s own controls and work when the player has focus (click the
    video once). On touch screens, double-tap the left or right side of the video to seek 10
    seconds. Playback controls only work for the leader and moderators.
  </p>
</dialog>
