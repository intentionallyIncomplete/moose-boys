import type { Env } from "./env";
import { getMembership, isRoomBanned, roomStub } from "./db";
import { getAuth } from "./auth/session";
import { parseSecretBytes } from "./crypto/encoding";
import { isSameOriginRequest, json, textError, withSecurityHeaders } from "./http";
import { handleAuth } from "./routes/auth";
import { handleAdmin } from "./routes/admin";
import { handleRooms } from "./routes/rooms";
import { handleChat } from "./routes/chat";

export { RoomDO } from "./room-do";

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;
    const started = Date.now();

    try {
      if (path.startsWith("/ws/")) return await handleWebSocket(request, env, url);
      if (!path.startsWith("/api/")) {
        const asset = await env.ASSETS.fetch(request);
        // Hashed /assets/* URLs must never fall back to the SPA HTML: a missing old asset
        // returning index.html (200, immutable-cached by /assets/*) poisons browser caches
        // and breaks styling after a deploy. Answer with a real, uncacheable 404 instead.
        if (
          path.startsWith("/assets/") &&
          (asset.headers.get("content-type") ?? "").startsWith("text/html")
        ) {
          return textError(404, "Not found.");
        }
        return asset;
      }

      const configError = checkSecrets(env);
      if (configError) return textError(500, configError);

      const method = request.method.toUpperCase();
      if (method !== "GET" && method !== "HEAD" && method !== "OPTIONS") {
        if (!isSameOriginRequest(request, env.SITE_ORIGIN)) {
          return json({ error: "Cross-site request rejected." }, 403);
        }
      }

      let response: Response | null = null;
      response = await handleAuth(request, env, path, method);
      if (!response) response = await handleAdmin(request, env, path, method);
      if (!response) response = await handleRooms(request, env, path, method);
      if (!response) response = await handleChat(request, env, path, method, url.search);
      if (!response) {
        if (method === "OPTIONS")
          response = withSecurityHeaders(new Response(null, { status: 204 }));
        else response = json({ error: "Not found." }, 404);
      }
      return response;
    } catch (err) {
      console.error(
        JSON.stringify({
          level: "error",
          route: path,
          method: request.method,
          error: err instanceof Error ? err.message : "unknown",
          stack: err instanceof Error ? err.stack : undefined
        })
      );
      return json({ error: "Internal server error." }, 500);
    } finally {
      // Request log: ids/status only, never bodies, message text, queries or tokens.
      console.log(
        JSON.stringify({
          level: "info",
          route: path,
          method: request.method,
          ms: Date.now() - started
        })
      );
    }
  }
} satisfies ExportedHandler<Env>;

function checkSecrets(env: Env): string | null {
  if (!parseSecretBytes(env.SESSION_SECRET)) {
    return "Server misconfigured: SESSION_SECRET must be 32 random bytes (base64 or hex).";
  }
  if (!parseSecretBytes(env.CHAT_MASTER_KEY)) {
    return "Server misconfigured: CHAT_MASTER_KEY must be 32 random bytes (base64 or hex).";
  }
  return null;
}

async function handleWebSocket(request: Request, env: Env, url: URL): Promise<Response> {
  const match = /^\/ws\/rooms\/([^/]+)$/.exec(url.pathname);
  if (!match) return textError(404, "Not found.");
  if ((request.headers.get("Upgrade") ?? "").toLowerCase() !== "websocket") {
    return textError(426, "WebSocket upgrade required.");
  }
  const configError = checkSecrets(env);
  if (configError) return textError(500, configError);
  const siteOrigin = env.SITE_ORIGIN;
  if (request.headers.get("Origin") !== siteOrigin) {
    return textError(403, "Cross-origin WebSocket rejected.");
  }
  const auth = await getAuth(request, env);
  if (!auth) return textError(401, "Not authenticated.");
  const roomId = decodeURIComponent(match[1]!);
  if (await isRoomBanned(env.DB, roomId, auth.user.id))
    return textError(403, "Banned from this room.");
  const membership = await getMembership(env.DB, roomId, auth.user.id);
  if (!membership) return textError(403, "Not a member of this room.");

  const headers = new Headers(request.headers);
  headers.set("x-user-id", String(auth.user.id));
  headers.set("x-user-name", auth.user.username);
  headers.set("x-user-display", auth.user.displayName);
  headers.set("x-user-role", auth.user.role);
  headers.set("x-session-jti", auth.jti);
  headers.set("x-site-origin", siteOrigin);
  const stub = await roomStub(env, roomId);
  const forwarded = new Request(request, { headers });
  return stub.fetch(forwarded);
}
