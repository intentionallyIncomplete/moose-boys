/** Shared wire types and constants. */

export type UserRole = "user" | "admin";
export type RoomRole = "owner" | "moderator" | "member";
export type PlaylistKind = "gd" | "file";

export interface User {
  id: number;
  username: string;
  displayName: string;
  role: UserRole;
  email: string | null;
  emailVerified: boolean;
  createdAt: number;
}

export interface Room {
  id: string;
  name: string;
  createdBy: number;
  createdAt: number;
}

export interface RoomMember {
  roomId: string;
  userId: number;
  username: string;
  displayName: string;
  role: RoomRole;
  joinedAt: number;
}

export interface PlaylistItem {
  id: number;
  roomId: string;
  position: number;
  kind: PlaylistKind;
  source: string;
  title: string;
  durationS: number | null;
  addedBy: number;
  addedAt: number;
}

export interface PlaybackState {
  seq: number;
  currentItemId: number | null;
  playing: boolean;
  /** Position in seconds at `updatedAt`. */
  position: number;
  updatedAt: number;
  leaderUserId: number | null;
}

export interface ChatMessage {
  id: string;
  seq: number;
  ts: number;
  senderId: number;
  senderName: string;
  text: string;
  expiresAt: number;
}

export interface SessionUser {
  id: number;
  username: string;
  displayName: string;
  role: UserRole;
}

/** Account profile shown on /profile (the user's own record). */
export interface Profile {
  id: number;
  username: string;
  displayName: string;
  role: UserRole;
  email: string | null;
  createdAt: number;
}

export interface SessionClaims {
  sub: number;
  username: string;
  jti: string;
  iat: number;
  exp: number;
}

/* ------------------------------- REST payloads ------------------------------ */

export interface LoginResponse {
  user: SessionUser;
}

export interface MeResponse {
  user: SessionUser;
  rooms: Room[];
}

export interface RoomDetailResponse {
  room: Room;
  members: RoomMember[];
  playlist: PlaylistItem[];
  playback: PlaybackState;
  role: RoomRole | null;
}

export interface HistoryResponse {
  messages: ChatMessage[];
  nextCursor: number | null;
}

export interface SearchResponse {
  messages: ChatMessage[];
  truncated: boolean;
}

/* --------------------------------- WebSocket -------------------------------- */

export type ClientMessage =
  | { type: "ping"; t0: number }
  | { type: "play"; position?: number }
  | { type: "pause"; position?: number }
  | { type: "seek"; position: number }
  | { type: "next" }
  | { type: "set_leader"; userId: number }
  | { type: "ended"; itemId: number }
  | { type: "chat_send"; tempId: string; text: string };

export interface PresenceUser {
  userId: number;
  username: string;
  displayName: string;
}

export type ServerMessage =
  | {
      type: "hello";
      serverNow: number;
      room: Room;
      members: RoomMember[];
      playlist: PlaylistItem[];
      playback: PlaybackState & { serverNow: number };
      chatCursor: number;
      presence: PresenceUser[];
      you: SessionUser;
      role: RoomRole | null;
    }
  | { type: "pong"; t0: number; serverNow: number }
  | ({ type: "playback"; serverNow: number } & PlaybackState)
  | { type: "playlist"; serverNow: number; playlist: PlaylistItem[] }
  | { type: "presence"; serverNow: number; users: PresenceUser[] }
  | { type: "chat_message"; serverNow: number; message: ChatMessage; tempId?: string }
  | { type: "chat_deleted"; serverNow: number; id: string; seq: number }
  | { type: "error"; code: string; message: string };

export type WsMessage = ClientMessage | ServerMessage;
