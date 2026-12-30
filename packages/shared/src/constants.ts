/** Global constants shared by the web app and both Workers. */

/** Chat messages expire 72 hours after their server-assigned `ts`. Reading is filtered independently of the sweep. */
export const RETENTION_HOURS = 72;
export const RETENTION_MS = RETENTION_HOURS * 3_600_000;

/** Chat payload format version stored inside the encrypted JSON envelope. */
export const MESSAGE_PAYLOAD_VERSION = 1;
/** Max message text length, measured in UTF-16 code units (JS string `.length`). */
export const MESSAGE_MAX_CHARS = 2000;
/** Chat accepts text, links and bundled emotes only — never attachments. */
export const MESSAGE_HAS_ATTACHMENTS = false;

export const SEARCH_DEFAULT_LIMIT = 20;
export const SEARCH_MAX_LIMIT = 50;
export const SEARCH_QUERY_MAX_CHARS = 256;
export const HISTORY_DEFAULT_LIMIT = 50;
export const HISTORY_MAX_LIMIT = 100;

export const TOKEN_MAX_LENGTH = 40;
export const TOKEN_MAX_PER_MESSAGE = 200;

/** Chat rate limits (per user per room). */
export const CHAT_BURST_WINDOW_MS = 2000;
export const CHAT_BURST_MAX = 5;
export const CHAT_PER_MINUTE_MAX = 20;
export const SEARCH_PER_MINUTE_MAX = 10;
export const HISTORY_PER_MINUTE_MAX = 60;

/** Sweep batch size — the alarm deletes at most this many messages per pass, then reschedules. */
export const SWEEP_BATCH = 500;

export const COOKIE_NAME = "__Host-session";
export const SESSION_TTL_SECONDS = 30 * 24 * 60 * 60;
export const PASSWORD_MIN_LENGTH = 10;
export const PASSWORD_MAX_LENGTH = 256;
export const PBKDF2_ITERATIONS = 600_000;
export const PASSWORD_SALT_BYTES = 16;
export const USERNAME_MIN_LENGTH = 3;
export const USERNAME_MAX_LENGTH = 20;

export const INVITE_CODE_BYTES = 16;
export const RESET_TOKEN_BYTES = 32;
export const RESET_TOKEN_TTL_MS = 30 * 60 * 1000;

/** Auth endpoint rate limit: failed attempts per (username or IP) inside the window. */
export const AUTH_FAILURE_WINDOW_MS = 10 * 60 * 1000;
export const AUTH_FAILURE_LIMIT = 5;
export const AUTH_FAILURE_PAUSE_MS = 60 * 1000;
export const AUTH_RATE_LIMIT_PER_MINUTE = 10;

export const PLAYLIST_POSITION_GAP = 1000;
export const PLAYLIST_MAX_ITEMS = 500;
export const PLAYLIST_TITLE_MAX_CHARS = 300;
export const PLAYLIST_URL_MAX_CHARS = 2048;
export const PLAYLIST_EDITS_PER_MINUTE = 30;

/** Playback sync tuning (ADR §8). */
export const PING_INTERVAL_MS = 10_000;
export const SYNC_SEEK_THRESHOLD_S = 1.5;
export const SYNC_NUDGE_THRESHOLD_S = 0.3;
export const SYNC_NUDGE_SETTLED_S = 0.1;
export const PLAYBACK_RATE_MIN = 0.95;
export const PLAYBACK_RATE_MAX = 1.05;

/** Blind index separator between room id and token. */
export const BLIND_INDEX_SEPARATOR = 0x00;

export const LIMITS = {
  RETENTION_HOURS,
  RETENTION_MS,
  MESSAGE_MAX_CHARS,
  SEARCH_DEFAULT_LIMIT,
  SEARCH_MAX_LIMIT,
  SEARCH_QUERY_MAX_CHARS,
  HISTORY_DEFAULT_LIMIT,
  HISTORY_MAX_LIMIT,
  TOKEN_MAX_LENGTH,
  TOKEN_MAX_PER_MESSAGE,
  CHAT_BURST_WINDOW_MS,
  CHAT_BURST_MAX,
  CHAT_PER_MINUTE_MAX,
  SEARCH_PER_MINUTE_MAX,
  HISTORY_PER_MINUTE_MAX,
  SWEEP_BATCH,
  PLAYLIST_POSITION_GAP,
  PLAYLIST_MAX_ITEMS,
  PLAYLIST_TITLE_MAX_CHARS,
  PLAYLIST_URL_MAX_CHARS,
  PLAYLIST_EDITS_PER_MINUTE
} as const;
