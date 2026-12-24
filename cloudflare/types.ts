/**
 * SARN — shared Cloudflare Worker types
 */

import type { RateConfig } from "./middleware/rate-observe";

export interface Fetcher {
  fetch(request: Request): Promise<Response>;
}

export interface R2ObjectBody {
  size?: number;
  text(): Promise<string>;
  etag: string;
  httpEtag?: string;
}

export interface R2Object {
  etag: string;
  httpEtag?: string;
}

export interface R2Bucket {
  get(key: string): Promise<R2ObjectBody | null>;
  put(key: string, value: string): Promise<R2Object | null>;
  delete(key: string): Promise<void>;
  list(options?: { prefix?: string; limit?: number }): Promise<{
    truncated?: boolean;
    objects: Array<{ key: string; size: number; uploaded: Date }>;
  }>;
}

export interface Env extends RateConfig {
  KEY_ADMIN_EMAILS?: string;
  KEY_DB?: { prepare(sql: string): KeyStatement };
  ASSETS: Fetcher;
  WIKI_BUCKET?: R2Bucket;
  WIKI_PREFIX?: string;
  AUTH_MODE?: string;
  /** Comma-separated browser origins allowed to call the API. */
  ALLOWED_ORIGIN?: string;
  /** Legacy comma-separated alias kept for older deployments. */
  ALLOWED_ORIGINS?: string;

  // Agent & session secrets
  AGENT_API_KEY?: string;
  /** Optional secret JSON object mapping agent IDs to distinct bearer keys. */
  AGENT_KEYS_JSON?: string;
  SESSION_SECRET?: string;

  // Google OAuth 2.0 + TOTP 2FA
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  /** Optional explicit callback URL; defaults to <worker-origin>/api/auth/google/callback. */
  GOOGLE_REDIRECT_URI?: string;
  /** Comma-separated allowlist, e.g. "admin@example.com,dev@example.com". */
  ALLOWED_EMAILS?: string;
  /** Legacy alias for ALLOWED_EMAILS. */
  ALLOWED_GOOGLE_EMAILS?: string;
  /** Base32 secret for Google Authenticator / Authy / 1Password (RFC 6238). */
  TOTP_SECRET_BASE32?: string;
  TOTP_ACCOUNT_EMAIL?: string;
  TOTP_SECRETS_JSON?: string;

  /** Local development only. Never enable on production. */
  DEV_ALLOW_ANONYMOUS?: string;
}

export interface SessionPayload {
  sid?: string;
  factor?: string;
  totp_at?: number;
  /** Actor id — the verified Google email address (lowercase). */
  sub: string;
  google_sub?: string;
  name?: string;
  picture?: string;
  /** true only after TOTP 2FA has been completed. */
  mfa_verified: boolean;
  /** Where to send the browser after login / 2FA. */
  next?: string;
  /** Epoch milliseconds. */
  iat: number;
  /** Epoch milliseconds. */
  exp: number;
}

export interface OAuthFlowPayload {
  state: string;
  verifier: string;
  next?: string;
  redirectUri?: string;
  /** Epoch milliseconds. */
  exp: number;
}

interface KeyStatement {
  bind(...values: (string | number | null)[]): KeyStatement;
  first<T>(): Promise<T | null>;
  all<T>(): Promise<{ results: T[] }>;
  run(): Promise<{ meta: { changes: number } }>;
}
export type KeyScope = "read" | "edit" | "ingest";
export type AuthRole = "agent" | "human" | "none";

export type AuthResult =
  | { ok: true; actor: string; role: "agent" | "human"; scope?: KeyScope }
  | {
      ok: false;
      status: number;
      error: string;
      message: string;
      actor: string;
      role: "none";
    };
