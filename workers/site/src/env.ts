export interface Env {
  DB: D1Database;
  ROOM_DO: DurableObjectNamespace;
  ASSETS: Fetcher;
  SITE_ORIGIN: string;
  SESSION_SECRET: string;
  CHAT_MASTER_KEY: string;
  /** Cloudflare Email Service binding (wrangler `send_email`). Used for password reset emails. */
  EMAIL?: SendEmail;
  /** Optional Resend fallback when the Cloudflare Email Service binding is not configured. */
  RESEND_API_KEY?: string;
  /** Test override for chat retention (hours). Defaults to RETENTION_HOURS (72); never > 72. */
  RETENTION_HOURS?: string;
}

export interface DbUser {
  id: number;
  username: string;
  display_name: string;
  password_hash: string;
  password_salt: string;
  password_iters: number;
  email: string | null;
  email_verified: number;
  role: string;
  banned_at: number | null;
  banned_reason: string | null;
  created_at: number;
  last_login_at: number | null;
}

export interface RequestUser {
  id: number;
  username: string;
  displayName: string;
  role: "user" | "admin";
  email: string | null;
  emailVerified: boolean;
  createdAt: number;
}
