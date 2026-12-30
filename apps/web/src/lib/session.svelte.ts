import type { MeResponse, Room, SessionUser } from "@moose-boys/shared";
import { api } from "./api";

export const session = $state<{ user: SessionUser | null; rooms: Room[]; ready: boolean }>({
  user: null,
  rooms: [],
  ready: false
});

let loaded = false;

export async function loadMe(force = false): Promise<void> {
  if (loaded && !force) return;
  loaded = true;
  try {
    const data = await api<MeResponse>("/api/auth/me");
    session.user = data.user;
    session.rooms = data.rooms;
  } catch {
    session.user = null;
    session.rooms = [];
  } finally {
    session.ready = true;
  }
}

export async function logout(): Promise<void> {
  try {
    await api("/api/auth/logout", { method: "POST" });
  } catch {
    // Cookie cleared server-side regardless.
  }
  session.user = null;
  session.rooms = [];
  loaded = true;
  session.ready = true;
}
