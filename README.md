# moose-boys — watch-together site

A small CyTube-style watch-together site on Cloudflare Workers + Durable Objects + D1
(TypeScript, Svelte 5, Vite, SCSS). Live at https://badmovies.party.

Binding design docs live in `../ARD-encrypted-chat.md` and `../ADR-site-architecture.md`.

## Threat model (chat, copied verbatim from the ARD)

**Protects against:**

- Leak or theft of the database (Durable Object SQLite storage files, replicated storage, exports).
- Any backup, export, or snapshot taken of that storage. Short retention (§5.7) bounds what such a copy can contain: live state holds at most 72 hours of messages. (D1 Time Travel — 30 days on paid, 7 days on free — applies only to D1, which this design does not use for chat.)
- Someone obtaining a raw storage dump who does not also have the Worker Secrets.

**Does NOT protect against:**

- Cloudflare itself, the site operator, or anyone who can read the Worker environment/secrets.
- A compromised Worker, a malicious deploy, or modified server code.
- Plaintext leaking through logs, error tracking, or analytics.
- Anyone with access to a user's device or browser (client-side plaintext is out of scope).

## Layout

```
apps/web/          Svelte 5 + Vite + TS + SCSS SPA (built to apps/web/dist)
workers/site/      site Worker: REST API, auth, RoomDO (chat + playback), D1 migrations
workers/gdstream/  gdstream Worker: authenticated Google Drive media proxy (/gdstream/:id)
packages/shared/   shared types, constants, validation, playback-sync math
scripts/           operational scripts (create-admin)
```

- **Chat** lives only in the per-room `RoomDO` SQLite: AES-256-GCM ciphertext + HMAC blind index,
  wrapped room DEK, 72h retention sweep (DO alarm) + read filter + room GC. Server-side crypto.
- **Everything else** (users, sessions, rooms, members, bans, invites, playlist items,
  `room_playback`) lives in D1 `moose-boys-db` and persists indefinitely; chat GC never touches it.

## Commands

```sh
pnpm install
pnpm dev:web          # Vite dev server (proxies /api, /ws, /gdstream to wrangler dev)
pnpm dev:site         # site Worker locally (port 8787)
pnpm typecheck
pnpm lint
pnpm format:check
pnpm test             # Vitest (+ workers pool for site/gdstream, retention config)
pnpm build:web        # builds apps/web/dist — required before site deploy/dry-run
pnpm dry-run          # wrangler deploy --dry-run for both Workers
pnpm deploy           # gdstream then site
```

## Local development

1. `cp .dev.vars.example workers/site/.dev.vars` and fill `SESSION_SECRET` and `CHAT_MASTER_KEY`
   with 32 random bytes each (base64 or hex), e.g. `openssl rand -hex 32`.
2. `pnpm --filter @moose-boys/site exec wrangler d1 migrations apply moose-boys-db --local`
3. `node scripts/create-admin.mjs <username> <password> --local`
4. `pnpm dev:site` and `pnpm dev:web`.

## Bootstrap (production)

```sh
pnpm --filter @moose-boys/site exec wrangler d1 migrations apply moose-boys-db --remote
node scripts/create-admin.mjs <username> <password>        # first site admin (operational)
pnpm build:web && pnpm deploy
# then log in at /admin to create an invite code, create a room, and add playlist items
```

Secrets (set once, never committed): `SESSION_SECRET`, `CHAT_MASTER_KEY` for the site Worker;
`SESSION_SECRET` (same value) for gdstream. Optional `RESEND_API_KEY` on the site Worker enables
email password recovery via Resend; without it `/api/auth/forgot` still returns 202 and recovery is
admin-assisted. `RETENTION_HOURS` defaults to 72 and must never exceed 72.

## Media sources

- `gd`: Google Drive file id, played via `/gdstream/<id>` (requires a site session and that the id
  is in a playlist of a room you belong to; Range passthrough; HEAD probed with a ranged GET).
- `file`: direct http(s) video URL, played by the client without proxying.
- No YouTube/embeds, no uploads/attachments. Chat is text (≤2000 chars), links, and a bundled emote set.

## Player

- **Video.js 10** (`@videojs/html`: `<video-player>` / `<video-skin>` / native `<video>`), default packaged
  skin — its own native controls, keyboard shortcuts (`Space`, `m`, `f`, `c`, `i`, arrows, `0–9`), volume,
  captions/subtitles support, quality/audio-track menus, PiP, fullscreen, settings. No custom control bar
  or skin overrides; only the container is sized.
- **Server stays authoritative:** the RoomDO owns playback state. For the leader/mods, native player
  actions (`play`/`pause`/`seek`/`ended`) are forwarded as room commands and the resulting broadcast is
  the truth; followers have the player's controls disabled (`store.setControls(false)`) and are kept on
  the server timeline by the sync loop (seek > 1.5s, playback-rate nudge 0.95–1.05×). Playback speed is
  locked at 1× (a per-viewer speed would desync the shared timeline), so the skin's speed menu reverts.
- **No volume-boost / equalizer plugin exists** for Video.js 10 (or 8): npm has no such plugins, and the
  classic `videojs-*` plugin API is incompatible with v10's custom-element architecture. Nothing custom
  was added for EQ/boost. Video.js 10 extensions available are `@videojs/google-cast` (loads a gstatic
  script — conflicts with the offline/no-CDN policy), `@videojs/mux-data`, and `@videojs/google-analytics`.
- CSP includes the `blob:` sources Video.js recommends (`media-src`, `img-src`, `worker-src`).

## UI

- **Keyboard shortcut sheet:** `Ctrl + /` (or the topbar **Shortcuts** button) opens a native `<dialog>`
  grouped into _Site_ and _Video controls_ (the Video.js skin's own bindings). `Esc`, the Close button
  or clicking outside closes it (`closedby="any"`, progressive enhancement). No custom focus trap —
  the browser handles modality.
- **Themes:** Dark (default) and Light, picked from the topbar select; stored per browser in
  `localStorage` (`moose-boys-theme`), applied before first paint by `public/theme-init.js`.
  `src/lib/themes.ts` is the **single source of truth** (`THEMES`: id, label, colorScheme,
  palette). `pnpm run themes` — run automatically by apps/web `dev`, `build` and `test` — generates
  `src/styles/_palettes.scss` (the `[data-theme]` blocks) and `public/theme-init.js` (allowed ids).
  **Adding a theme = one entry in `THEMES`**; a test fails if the generated SCSS drifts.
  Styling is split into `src/styles/` partials — `_tokens.scss` (fonts, radii, player surface),
  `_palettes.scss` (generated), `_base.scss`, `_room.scss`, `_dialog.scss` — composed by `app.scss`.
  The Video.js skin is mapped onto the same tokens through its public `--media-*` custom properties
  (accent, accent text, border, radius, focus ring, font); its chrome stays dark in both themes,
  which Video.js documents for the video skins.
- **Profile** (`/profile`): username (used to log in; 3–20 chars, unique, changeable), display name,
  recovery email (optional), change password (requires the current password and signs out other
  sessions). Recovery: `/forgot` emails a reset link through the Cloudflare Email Service binding
  (`send_email` → `EMAIL`, from `noreply@<site host>`; Resend is a fallback if `RESEND_API_KEY` is
  set), or an admin generates a one-time `/reset?token=…` link from `/admin`
  (`POST /api/admin/users/:id/reset-link`, 30 min TTL, single use, shown once).
- API: `GET/PATCH /api/auth/profile`, `POST /api/auth/password`.

## Notes / deviations

- Added one D1 table, `auth_failures`, for login throttling and auth rate limits (ADR §7.2 permits
  "a D1 counter table").
- **PBKDF2:** Workers WebCrypto rejects PBKDF2 iteration counts above 100,000
  ("iteration counts above 100000 are not supported"), so the ADR's 600,000-iteration PBKDF2-HMAC-SHA256
  is implemented as six chained 100,000-iteration passes (`password_iters` is still recorded as 600000).
  `scripts/create-admin.mjs` uses the same scheme. Approved by the owner.
- `RETENTION_HOURS` reads an optional `RETENTION_HOURS` Worker var (≤72) so tests can override it
  to seconds; production leaves it unset.
- Admin bootstrap is a CLI script (`scripts/create-admin.mjs`), not a public route (ADR §7.3).
