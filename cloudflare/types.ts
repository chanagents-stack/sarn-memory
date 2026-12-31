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
  size?: number;
  uploaded?: Date;
}

export interface R2ListedObject {
  key: string;
  size: number;
  etag?: string;
  uploaded: Date;
}

export interface R2Bucket {
  get(key: string): Promise<R2ObjectBody | null>;
  head?(key: string): Promise<R2Object | null>;
  put(key: string, value: string, options?: { onlyIf: { etagMatches: string } | { etagDoesNotMatch: string } }): Promise<R2Object | null>;
  delete(key: string): Promise<void>;
  list(options?: { prefix?: string; limit?: number; cursor?: string }): Promise<{
    truncated?: boolean;
    cursor?: string;
    objects: R2ListedObject[];
  }>;
}

export interface D1StatementLike {
  bind(...values: (string | number | null)[]): D1StatementLike;
  first<T = Record<string, unknown>>(): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<{ results: T[] }>;
  run(): Promise<{ meta: { changes: number } }>;
}

export interface D1DatabaseLike {
  prepare(sql: string): D1StatementLike;
  batch?<T = unknown>(statements: D1StatementLike[]): Promise<T[]>;
  exec?(sql: string): Promise<unknown>;
}

export interface VectorizeMatch {
  id: string;
  score: number;
  metadata?: Record<string, string | number | boolean>;
}

export interface VectorizeIndexLike {
  upsert(vectors: Array<{ id: string; values: number[]; metadata?: Record<string, string | number | boolean> }>): Promise<unknown>;
  deleteByIds(ids: string[]): Promise<unknown>;
  query(
    vector: number[],
    options?: { topK?: number; filter?: Record<string, unknown>; returnMetadata?: string | boolean },
  ): Promise<{ matches: VectorizeMatch[] }>;
}

export interface AiBindingLike {
  run(model: string, inputs: Record<string, unknown>): Promise<{ data?: number[][] }>;
}

export interface Env extends RateConfig {
  KEY_ADMIN_EMAILS?: string;
  /** Human-only Super Admin / Owner emails (L6). Defaults to KEY_ADMIN_EMAILS if unset. */
  OWNER_EMAILS?: string;
  KEY_DB?: D1DatabaseLike;
  /** Separate D1 database for wiki catalog, FTS5 search, outbox, jobs, history, and trash. */
  SEARCH_DB?: D1DatabaseLike;
  /** Optional Cloudflare Vectorize index for versioned semantic search. */
  WIKI_VECTORIZE?: VectorizeIndexLike;
  /** Optional Cloudflare Workers AI binding for fallback embeddings (@cf/baai/bge-m3). */
  AI?: AiBindingLike;
  ASSETS: Fetcher;
  WIKI_BUCKET?: R2Bucket;
  WIKI_PREFIX?: string;
  AUTH_MODE?: string;
  /** Feature flags (default disabled for backward compatibility). */
  SEARCH_CATALOG?: string;
  SEARCH_VECTOR?: string;
  AUTO_INDEX?: string;
  STRUCTURE_TOOLS?: string;
  HISTORY_TOOLS?: string;
  TRASH_TOOLS?: string;
  RBAC_V2?: string;
  /** Opt-in flag to allow explicit edit-scope OAuth consent for authorized Dot L2 agents (default false: read-only). */
  OAUTH_ALLOW_EDIT?: string;
  /** Opt-in flag to allow explicit curator-scope (L3 structure.manage) OAuth consent for Dot (default false). */
  OAUTH_ALLOW_STRUCTURE?: string;
  /** Explicit opt-in for L4 consent and separately selected add-ons. */
  OAUTH_ISSUER?: string;
  OAUTH_ALLOW_MAINTAINER?: string;
  OAUTH_ALLOW_ADDONS?: string;
  A2A_TOOLS?: string;
  /** Optional 9Router server-side embedding config (never exposed to agents). */
  NINEROUTER_BASE_URL?: string;
  NINEROUTER_EMBEDDING_KEY?: string;
  NINEROUTER_CREDENTIAL_MASTER?: string;
  NINEROUTER_EMBEDDING_MODEL?: string;
  NINEROUTER_CF_ACCESS_CLIENT_ID?: string;
  NINEROUTER_CF_ACCESS_CLIENT_SECRET?: string;
  VERCEL_AI_GATEWAY_API_KEY?: string;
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
export type RolePreset = "L1" | "L2" | "L3" | "L4";
export type AuthRole = "agent" | "human" | "none";

export type AuthResult =
  | {
      ok: true;
      actor: string;
      role: "agent" | "human";
      scope?: KeyScope;
      preset?: RolePreset;
      capabilities?: string[];
      allowedPrefixes?: string[];
      keyId?: string;
      label?: string;
    }
  | {
      ok: false;
      status: number;
      error: string;
      message: string;
      actor: string;
      role: "none";
    };
