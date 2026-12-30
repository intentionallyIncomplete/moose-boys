import { EMOTE_MAP } from "./emotes";

export type Segment =
  | { type: "text"; value: string }
  | { type: "link"; href: string; value: string }
  | { type: "emote"; token: string; glyph: string };

const URL_RE = /https?:\/\/[^\s<>"']+/gi;
const EMOTE_RE = /:[a-z0-9_]+:/gi;

/**
 * Split user text into safe render segments: plain text, http(s) links, and bundled
 * emote tokens. Never produces HTML — the view renders each segment as an element/text node.
 */
export function renderSegments(text: string): Segment[] {
  const segments: Segment[] = [];
  const addText = (chunk: string): void => {
    let last = 0;
    EMOTE_RE.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = EMOTE_RE.exec(chunk)) !== null) {
      const glyph = EMOTE_MAP[match[0].toLowerCase()];
      if (!glyph) continue;
      if (match.index > last)
        segments.push({ type: "text", value: chunk.slice(last, match.index) });
      segments.push({ type: "emote", token: match[0], glyph });
      last = match.index + match[0].length;
    }
    if (last < chunk.length) segments.push({ type: "text", value: chunk.slice(last) });
  };

  let last = 0;
  URL_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = URL_RE.exec(text)) !== null) {
    const raw = match[0].replace(/[),.;!?]+$/, "");
    // Only http(s) URLs from the regex; drop any trailing punctuation.
    const href = raw;
    let parsed: URL | null = null;
    try {
      parsed = new URL(href);
    } catch {
      parsed = null;
    }
    if (!parsed || (parsed.protocol !== "http:" && parsed.protocol !== "https:")) continue;
    if (match.index > last) addText(text.slice(last, match.index));
    segments.push({ type: "link", href, value: raw });
    last = match.index + raw.length;
  }
  if (last < text.length) addText(text.slice(last));
  return segments;
}
