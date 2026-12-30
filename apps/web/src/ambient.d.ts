import type { HTMLAttributes } from "svelte/elements";
import type { VideoPlayerElement } from "@videojs/html/video";

// Video.js 10 registers its player + skin as custom elements; teach svelte-check about them.
declare module "svelte/elements" {
  interface SvelteHTMLElements {
    "video-player": HTMLAttributes<VideoPlayerElement>;
    "video-skin": HTMLAttributes<HTMLElement>;
  }
}
