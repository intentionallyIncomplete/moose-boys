/** Bundled static emote set. Tokens are plain text; the client renders them. */
export const EMOTES: { token: string; glyph: string }[] = [
  { token: ":smile:", glyph: "😄" },
  { token: ":laugh:", glyph: "😂" },
  { token: ":cry:", glyph: "😭" },
  { token: ":heart:", glyph: "❤️" },
  { token: ":fire:", glyph: "🔥" },
  { token: ":skull:", glyph: "💀" },
  { token: ":think:", glyph: "🤔" },
  { token: ":cowboy:", glyph: "🤠" },
  { token: ":popcorn:", glyph: "🍿" },
  { token: ":eyes:", glyph: "👀" },
  { token: ":thumbsup:", glyph: "👍" },
  { token: ":thumbsdown:", glyph: "👎" },
  { token: ":moose:", glyph: "🫎" },
  { token: ":rage:", glyph: "😡" },
  { token: ":clap:", glyph: "👏" }
];

export const EMOTE_MAP: Record<string, string> = Object.fromEntries(
  EMOTES.map((e) => [e.token, e.glyph])
);
