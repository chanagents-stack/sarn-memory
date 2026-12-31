/**
 * SARN — Central Path & Access Policy + Signed Opaque Cursor
 *
 * Single source of truth for canonical wiki path validation, protected-path
 * enforcement, indexability rules, and principal-bound pagination cursors.
 * Reused across REST API, MCP tools, Catalog, Search, and Indexer.
 */

import type { Env, KeyScope } from "../types";
import { hmacSign, randomToken, sha256Base64Url, timingSafeEqual } from "../security/crypto-totp";

const PATH_SEGMENT_RE = /^[a-zA-Z0-9._-]+$/;
const MAX_WIKI_PATH_CHARS = 200;
const PROTECTED_TOP_DIRS = new Set(["inbox", "agents", "raw", "_events", "_history", "_trash"]);
const PROTECTED_ROOT_FILES = new Set(["log.md", "agents.md"]);

// Lazily initialized per-isolate fallback secret when SESSION_SECRET is absent
// (Cloudflare Workers disallow crypto.getRandomValues in global scope).
let ephemeralCursorSecret: string | null = null;

export interface PrincipalContext {
  actor: string;
  role: "agent" | "human";
  scope?: KeyScope;
  allowedPrefixes?: string[];
}

export function isFeatureEnabled(value: string | undefined): boolean {
  if (!value) return false;
  const normalized = value.trim().toLowerCase();
  return normalized === "1" || normalized === "true" || normalized === "on";
}

/**
 * Normalizes and validates a wiki-relative `.md` path.
 * Returns the canonical relative path (without R2 prefix), or null if invalid.
 */
export function normalizeWikiPath(rawSubPath: string): string | null {
  if (!rawSubPath || rawSubPath.length > MAX_WIKI_PATH_CHARS || /%2f/i.test(rawSubPath)) {
    return null;
  }

  let decoded: string;
  try {
    decoded = decodeURIComponent(rawSubPath);
  } catch {
    return null;
  }

  if (!decoded || decoded.length > MAX_WIKI_PATH_CHARS) return null;
  if (decoded.startsWith("/") || decoded.endsWith("/")) return null;
  if (decoded.includes("\\") || decoded.includes("\0")) return null;

  const segments = decoded.split("/");
  if (
    segments.some(
      (segment) =>
        !segment ||
        segment === "." ||
        segment === ".." ||
        !PATH_SEGMENT_RE.test(segment),
    )
  ) {
    return null;
  }

  if (!decoded.toLowerCase().endsWith(".md")) return null;
  return decoded;
}

/**
 * Normalizes an optional folder prefix for discovery/search (e.g., "notes/").
 * Empty/undefined returns "". Returns null if traversal, encoded separators,
 * hidden segments, or protected namespaces are requested.
 */
export function normalizeFolderPrefix(rawPrefix: string | null | undefined): string | null {
  if (rawPrefix === undefined || rawPrefix === null || rawPrefix === "") return "";
  if (typeof rawPrefix !== "string" || rawPrefix.length > MAX_WIKI_PATH_CHARS || /%2f/i.test(rawPrefix)) {
    return null;
  }

  let decoded: string;
  try {
    decoded = decodeURIComponent(rawPrefix);
  } catch {
    return null;
  }

  const trimmed = decoded.replace(/\/+$/, "");
  if (!trimmed) return "";
  if (trimmed.startsWith("/") || trimmed.includes("\\") || trimmed.includes("\0")) return null;

  const segments = trimmed.split("/");
  if (
    segments.some(
      (segment) =>
        !segment ||
        segment === "." ||
        segment === ".." ||
        /^[._]/.test(segment) ||
        !PATH_SEGMENT_RE.test(segment),
    )
  ) {
    return null;
  }

  if (PROTECTED_TOP_DIRS.has(segments[0].toLowerCase())) return null;
  return `${segments.join("/")}/`;
}

/**
 * Returns true if the relative path is protected/system/private and must never
 * appear in general wiki discovery, search indexes, or generic agent reads.
 */
export function isProtectedRelativePath(relativePath: string): boolean {
  if (!relativePath) return true;
  const lower = relativePath.toLowerCase();
  if (PROTECTED_ROOT_FILES.has(lower)) return true;
  const segments = relativePath.split("/");
  if (segments.length === 0) return true;
  if (PROTECTED_TOP_DIRS.has(segments[0].toLowerCase())) return true;
  if (segments.some((part) => !part || part === "." || part === ".." || /^[._]/.test(part))) {
    return true;
  }
  return false;
}

/**
 * Returns true iff a relative path is eligible to be cataloged, indexed, and
 * returned in wiki_list / wiki_search / wiki_related.
 */
export function isIndexableWikiPath(relativePath: string): boolean {
  const canonical = normalizeWikiPath(relativePath);
  if (!canonical || canonical !== relativePath) return false;
  return !isProtectedRelativePath(canonical);
}

/**
 * Central path authorization check reused by REST, MCP, Catalog, and Search.
 */
export function canAccessWikiPath(
  principal: PrincipalContext,
  relativePath: string,
  action: "read" | "write" | "discover",
): boolean {
  const canonical = normalizeWikiPath(relativePath);
  if (!canonical) return false;

  if (action === "discover") {
    if (!isIndexableWikiPath(canonical)) return false;
  } else if (principal.role === "agent" && isProtectedRelativePath(canonical)) {
    return false;
  }

  if (principal.role === "agent") {
    if (!principal.scope || principal.scope === "ingest") return false;
    if (action === "write" && principal.scope !== "edit") return false;
    if (
      principal.allowedPrefixes &&
      principal.allowedPrefixes.length > 0 &&
      !principal.allowedPrefixes.some((p) => canonical.startsWith(p))
    ) {
      return false;
    }
  }

  return true;
}

/**
 * Generates a truly immutable opaque document ID (NEVER derived from path).
 */
export function newImmutableDocId(): string {
  return `doc_${crypto.randomUUID().replace(/-/g, "")}`;
}

/**
 * Resolves the active immutable doc_id for a canonical wiki path, or null if absent.
 */
export async function resolveActiveDocId(env: Env, relativePath: string): Promise<string | null> {
  if (!env.SEARCH_DB) return null;
  const row = await env.SEARCH_DB.prepare(
    "SELECT doc_id FROM documents WHERE path = ? AND state = 'active' LIMIT 1",
  )
    .bind(relativePath)
    .first<{ doc_id: string }>();
  return row?.doc_id ?? null;
}

/**
 * Acquires a short-lived exclusive mutation lease for a canonical wiki path
 * (R04 serialization across write, move, restore, and trash).
 */
export async function acquireDocLock(
  env: Env,
  relativePath: string,
  leaseMs = 15_000,
): Promise<string | null> {
  if (!env.SEARCH_DB) return "no-search-db";
  const now = Date.now();
  const ownerId = `lock_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
  try {
    await env.SEARCH_DB.prepare("DELETE FROM doc_locks WHERE path = ? AND lease_until <= ?")
      .bind(relativePath, now)
      .run();
    const res = await env.SEARCH_DB.prepare(
      "INSERT OR IGNORE INTO doc_locks(path, owner_id, lease_until) VALUES (?, ?, ?)",
    )
      .bind(relativePath, ownerId, now + leaseMs)
      .run();
    return res.meta.changes ? ownerId : null;
  } catch {
    return null;
  }
}

/**
 * Verifies AND renews an active mutation lease owned by `ownerId` (F2 fencing).
 * Returns false if the lease expired or was acquired by another writer.
 */
export async function verifyDocLock(
  env: Env,
  relativePath: string,
  ownerId: string | null,
  renewMs = 15_000,
): Promise<boolean> {
  if (!env.SEARCH_DB) return ownerId === "no-search-db";
  if (!ownerId || ownerId === "no-search-db") return false;
  const now = Date.now();
  try {
    const res = await env.SEARCH_DB.prepare(
      "UPDATE doc_locks SET lease_until = ? WHERE path = ? AND owner_id = ? AND lease_until > ?",
    )
      .bind(now + renewMs, relativePath, ownerId, now)
      .run();
    return Boolean(res.meta.changes);
  } catch {
    return false;
  }
}

export async function releaseDocLock(env: Env, relativePath: string, ownerId: string | null): Promise<void> {
  if (!env.SEARCH_DB || !ownerId || ownerId === "no-search-db") return;
  try {
    await env.SEARCH_DB.prepare("DELETE FROM doc_locks WHERE path = ? AND owner_id = ?")
      .bind(relativePath, ownerId)
      .run();
  } catch {
    // lease expires automatically
  }
}

/**
 * Records a durable logical tombstone for a moved or trashed source path + ETag (F2).
 */
export async function recordRetiredPath(
  env: Env,
  input: {
    path: string;
    retiredEtag: string;
    docId: string;
    reason: "moved" | "trashed";
    targetPath?: string | null;
  },
): Promise<void> {
  if (!env.SEARCH_DB) return;
  await env.SEARCH_DB.prepare(
    `INSERT OR REPLACE INTO retired_paths(path, retired_etag, doc_id, reason, target_path, retired_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  )
    .bind(input.path, input.retiredEtag, input.docId, input.reason, input.targetPath ?? null, Date.now())
    .run();
}

/**
 * Returns true if `relativePath` at `currentEtag` was logically retired (moved or trashed).
 * If a concurrent writer later saved newer bytes (different ETag), returns false so
 * newer accepted bytes are NEVER hidden or lost (F2).
 */
export async function isPathRetired(
  env: Env,
  relativePath: string,
  currentEtag: string | null | undefined,
): Promise<boolean> {
  if (!env.SEARCH_DB || !currentEtag) return false;
  try {
    const cleanEtag = currentEtag.replace(/^"|"$/g, "");
    const row = await env.SEARCH_DB.prepare(
      "SELECT 1 FROM retired_paths WHERE path = ? AND retired_etag = ? LIMIT 1",
    )
      .bind(relativePath, cleanEtag)
      .first();
    return Boolean(row);
  } catch {
    return false;
  }
}

/**
 * Checks whether a path at `currentEtag` is currently tombstoned in trash (ETag-aware).
 * If `currentEtag` differs from the trashed `source_etag`, returns false so newer
 * accepted bytes at the same path remain visible and recoverable while the old
 * trashed snapshot stays preserved in `trash_records`.
 */
export async function isPathTrashed(
  env: Env,
  relativePath: string,
  currentEtag?: string | null,
): Promise<boolean> {
  if (!env.SEARCH_DB) return false;
  try {
    const active = await env.SEARCH_DB.prepare(
      "SELECT doc_id FROM documents WHERE path = ? AND state = 'active' LIMIT 1",
    )
      .bind(relativePath)
      .first();
    if (active) return false;
    if (currentEtag) {
      const cleanEtag = currentEtag.replace(/^"|"$/g, "");
      const trashed = await env.SEARCH_DB.prepare(
        "SELECT trash_id FROM trash_records WHERE original_path = ? AND state = 'trashed' AND source_etag = ? LIMIT 1",
      )
        .bind(relativePath, cleanEtag)
        .first();
      return Boolean(trashed);
    }
    const trashed = await env.SEARCH_DB.prepare(
      "SELECT trash_id FROM trash_records WHERE original_path = ? AND state = 'trashed' LIMIT 1",
    )
      .bind(relativePath)
      .first();
    return Boolean(trashed);
  } catch {
    return false;
  }
}

function cursorSecret(env: Env): string {
  if (env.SESSION_SECRET) return `cursor:${env.SESSION_SECRET}`;
  if (!ephemeralCursorSecret) ephemeralCursorSecret = randomToken(32);
  return ephemeralCursorSecret;
}

/**
 * Builds an opaque HMAC-signed pagination cursor bound to principal, scope,
 * query filter, sort order, and generation so it cannot be replayed across
 * principals or scopes.
 */
export async function encodeSignedCursor(
  env: Env,
  binding: string,
  payload: Record<string, unknown>,
): Promise<string> {
  const body = btoa(unescape(encodeURIComponent(JSON.stringify(payload))))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
  const sig = await hmacSign(`${binding}:${body}`, cursorSecret(env));
  return `${body}.${sig}`;
}

export async function decodeSignedCursor<T extends Record<string, unknown>>(
  env: Env,
  cursor: string,
  expectedBinding: string,
): Promise<T | null> {
  if (!cursor || cursor.length > 2048) return null;
  const dot = cursor.indexOf(".");
  if (dot <= 0 || dot !== cursor.lastIndexOf(".")) return null;
  const body = cursor.slice(0, dot);
  const sig = cursor.slice(dot + 1);
  if (!sig) return null;
  const expectedSig = await hmacSign(`${expectedBinding}:${body}`, cursorSecret(env));
  if (!timingSafeEqual(sig, expectedSig)) return null;
  try {
    const padded = body.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((body.length + 3) % 4);
    const jsonText = decodeURIComponent(escape(atob(padded)));
    const parsed = JSON.parse(jsonText);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as T) : null;
  } catch {
    return null;
  }
}

export function principalCursorBinding(
  principal: PrincipalContext,
  operation: string,
  params: Record<string, unknown>,
): string {
  return JSON.stringify([
    operation,
    principal.role,
    principal.actor,
    principal.scope ?? "human",
    params,
  ]);
}
