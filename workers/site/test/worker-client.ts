import { env } from "cloudflare:test";
import worker from "../src/index";
import type { Env } from "../src/env";

export const testEnv = env as unknown as Env;
export const SITE_ORIGIN = "https://badmovies.party";

let ipCounter = 0;
function nextIp(): string {
  ipCounter += 1;
  return `10.${(ipCounter >> 16) & 255}.${(ipCounter >> 8) & 255}.${ipCounter & 255}`;
}

export interface SiteFetchOptions {
  method?: string;
  body?: unknown;
  cookie?: string | null;
  headers?: Record<string, string>;
  origin?: string | null;
  /** Override the Worker env (e.g. inject a fake EMAIL binding). */
  env?: Env;
}

export function siteFetch(path: string, opts: SiteFetchOptions = {}): Promise<Response> {
  const headers = new Headers({
    "CF-Connecting-IP": nextIp(),
    "User-Agent": "moose-boys-test"
  });
  if (opts.origin !== null) headers.set("Origin", opts.origin ?? SITE_ORIGIN);
  if (opts.origin !== null) headers.set("X-Requested-With", "fetch");
  for (const [k, v] of Object.entries(opts.headers ?? {})) headers.set(k, v);
  if (opts.cookie) headers.set("Cookie", opts.cookie);
  const method = opts.method ?? "GET";
  return worker.fetch(
    new Request(`${SITE_ORIGIN}${path}`, {
      method,
      headers,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined
    }),
    opts.env ?? testEnv
  );
}

export function extractSessionCookie(res: Response): string {
  const setCookie = res.headers.get("Set-Cookie") ?? "";
  const match = /__Host-session=([^;]+)/.exec(setCookie);
  return match ? `__Host-session=${match[1]}` : "";
}
