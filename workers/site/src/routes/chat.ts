import type { Env } from "../env";
import { callRoom } from "../db";
import { getAuth } from "../auth/session";
import { json, withSecurityHeaders } from "../http";
import { requireMember } from "./rooms";

/**
 * Chat endpoints are thin relays to the RoomDO, which owns the chat state and
 * re-checks membership and authorship itself (defense in depth).
 */
export async function handleChat(
  request: Request,
  env: Env,
  path: string,
  method: string,
  search: string
): Promise<Response | null> {
  const match = /^\/api\/rooms\/([^/]+)\/(messages|search)(\/[^/]+)?$/.exec(path);
  if (!match) return null;
  const roomId = decodeURIComponent(match[1]!);
  const kind = match[2]!;
  const tail = match[3] ?? "";

  const auth = await getAuth(request, env);
  if (!auth) return json({ error: "Not authenticated." }, 401);
  const membership = await requireMember(env, roomId, auth.user);
  if (membership instanceof Response) return membership;

  const identity = {
    id: auth.user.id,
    username: auth.user.username,
    displayName: auth.user.displayName,
    role: auth.user.role
  };

  if (kind === "messages") {
    if (tail === "" && method === "GET") {
      const res = await callRoom(env, roomId, `/chat/messages${search}`, identity);
      return withSecurityHeaders(res);
    }
    if (tail === "" && method === "POST") {
      let body: { text?: string } = {};
      try {
        body = (await request.json()) as { text?: string };
      } catch {
        return json({ error: "Invalid JSON body." }, 400);
      }
      const res = await callRoom(env, roomId, "/chat/messages", identity, {
        method: "POST",
        body: { text: body.text }
      });
      return withSecurityHeaders(res);
    }
    const deleteMatch = /^\/([0-9a-fA-F-]{36})$/.exec(tail);
    if (deleteMatch && method === "DELETE") {
      const res = await callRoom(
        env,
        roomId,
        `/chat/messages/${encodeURIComponent(deleteMatch[1]!)}`,
        identity,
        { method: "DELETE" }
      );
      return withSecurityHeaders(res);
    }
    return null;
  }

  if (kind === "search" && tail === "" && method === "GET") {
    const res = await callRoom(env, roomId, `/chat/search${search}`, identity);
    return withSecurityHeaders(res);
  }
  return null;
}
