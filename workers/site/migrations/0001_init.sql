-- D1 site-db schema (ADR §5). Everything here persists indefinitely.
-- Chat lives only in the RoomDO SQLite and is never stored in D1.

CREATE TABLE users (
  id INTEGER PRIMARY KEY,
  username TEXT NOT NULL UNIQUE COLLATE NOCASE,
  display_name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  password_salt TEXT NOT NULL,
  password_iters INTEGER NOT NULL,
  email TEXT NULL UNIQUE COLLATE NOCASE,
  email_verified INTEGER NOT NULL DEFAULT 0,
  role TEXT NOT NULL DEFAULT 'user',
  banned_at INTEGER NULL,
  banned_reason TEXT NULL,
  created_at INTEGER NOT NULL,
  last_login_at INTEGER NULL
);

CREATE TABLE sessions (
  jti TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  ua_hash TEXT NULL,
  ip_hash TEXT NULL
);
CREATE INDEX idx_sessions_user ON sessions(user_id);
CREATE INDEX idx_sessions_expires ON sessions(expires_at);

CREATE TABLE password_resets (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  used_at INTEGER NULL
);

CREATE TABLE rooms (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  created_by INTEGER NOT NULL REFERENCES users(id),
  created_at INTEGER NOT NULL
);

CREATE TABLE room_members (
  room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL DEFAULT 'member',
  joined_at INTEGER NOT NULL,
  PRIMARY KEY (room_id, user_id)
);

CREATE TABLE room_bans (
  room_id TEXT NOT NULL,
  user_id INTEGER NOT NULL,
  banned_by INTEGER NOT NULL,
  reason TEXT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (room_id, user_id)
);

CREATE TABLE invite_codes (
  code_hash TEXT PRIMARY KEY,
  created_by INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NULL,
  max_uses INTEGER NOT NULL DEFAULT 1,
  uses INTEGER NOT NULL DEFAULT 0,
  room_id TEXT NULL
);

CREATE TABLE playlist_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  kind TEXT NOT NULL,
  source TEXT NOT NULL,
  title TEXT NOT NULL,
  duration_s INTEGER NULL,
  added_by INTEGER NOT NULL,
  added_at INTEGER NOT NULL
);
CREATE INDEX idx_playlist_room_position ON playlist_items(room_id, position);
CREATE INDEX idx_playlist_source ON playlist_items(source);

CREATE TABLE room_playback (
  room_id TEXT PRIMARY KEY REFERENCES rooms(id) ON DELETE CASCADE,
  current_item_id INTEGER NULL,
  playing INTEGER NOT NULL DEFAULT 0,
  position REAL NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL,
  leader_user_id INTEGER NULL,
  state_seq INTEGER NOT NULL DEFAULT 0
);

-- Login throttling counters (ADR §7.2 allows "a D1 counter table").
CREATE TABLE auth_failures (
  key TEXT NOT NULL,
  ts INTEGER NOT NULL
);
CREATE INDEX idx_auth_failures_key_ts ON auth_failures(key, ts);