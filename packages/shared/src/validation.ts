import {
  MESSAGE_MAX_CHARS,
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
  PLAYLIST_URL_MAX_CHARS,
  USERNAME_MAX_LENGTH,
  USERNAME_MIN_LENGTH
} from "./constants.js";

export const USERNAME_RE = new RegExp(
  `^[a-zA-Z0-9_]{${USERNAME_MIN_LENGTH},${USERNAME_MAX_LENGTH}}$`
);
export const ROOM_ID_RE = /^[a-z0-9-]{2,40}$/;
export const DRIVE_ID_RE = /^[a-zA-Z0-9_-]+$/;
export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function isValidUsername(value: unknown): value is string {
  return typeof value === "string" && USERNAME_RE.test(value);
}

export interface PasswordCheck {
  ok: boolean;
  reason?: string;
}

export function checkPassword(password: unknown, username: string): PasswordCheck {
  if (typeof password !== "string") return { ok: false, reason: "Password is required." };
  if (password.length < PASSWORD_MIN_LENGTH) {
    return { ok: false, reason: `Password must be at least ${PASSWORD_MIN_LENGTH} characters.` };
  }
  if (password.length > PASSWORD_MAX_LENGTH) {
    return { ok: false, reason: `Password must be at most ${PASSWORD_MAX_LENGTH} characters.` };
  }
  if (password.toLowerCase() === username.toLowerCase()) {
    return { ok: false, reason: "Password must not match your username." };
  }
  return { ok: true };
}

export function checkMessageText(text: unknown): { ok: true; text: string } | { ok: false } {
  if (typeof text !== "string") return { ok: false };
  // A message containing characters whose UTF-16 length exceeds the max is rejected without trimming.
  if (text.length > MESSAGE_MAX_CHARS) return { ok: false };
  if (text.trim().length === 0) return { ok: false };
  return { ok: true, text };
}

export function isValidHttpUrl(value: unknown): value is string {
  if (typeof value !== "string" || value.length === 0 || value.length > PLAYLIST_URL_MAX_CHARS) {
    return false;
  }
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:";
  } catch {
    return false;
  }
}

export function isValidRoomId(value: unknown): value is string {
  return typeof value === "string" && ROOM_ID_RE.test(value);
}

export function isValidDriveId(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && DRIVE_ID_RE.test(value);
}

/**
 * Accept a raw Drive file id or a Drive share link
 * (https://drive.google.com/file/d/<id>/view, /open?id=<id>, /uc?id=<id>…)
 * and return the file id, or null if it is not a recognisable Drive source.
 */
export function extractDriveId(input: unknown): string | null {
  if (typeof input !== "string") return null;
  const trimmed = input.trim();
  if (!trimmed) return null;
  if (DRIVE_ID_RE.test(trimmed) && trimmed.length >= 10) return trimmed;
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  if (!/(^|\.)(drive|docs)\.google\.com$/i.test(url.hostname)) return null;
  const pathMatch = /\/file\/d\/([a-zA-Z0-9_-]+)/.exec(url.pathname);
  if (pathMatch?.[1]) return pathMatch[1];
  const idParam = url.searchParams.get("id");
  if (idParam && DRIVE_ID_RE.test(idParam) && idParam.length >= 10) return idParam;
  return null;
}

export function isValidEmail(value: unknown): value is string {
  return typeof value === "string" && value.length <= 254 && EMAIL_RE.test(value);
}
