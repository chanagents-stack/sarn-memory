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

export async function stableDocId(relativePath: string): Promise<string> {
  return (await sha256Base64Url(`doc:${relativePath}`)).slice(0, 32);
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
