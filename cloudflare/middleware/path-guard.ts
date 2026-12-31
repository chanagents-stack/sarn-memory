import type { Env } from "../types";
import { timingSafeEqual } from "../security/crypto-totp";

const AGENT_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/;
const PATH_SEGMENT_RE = /^[a-zA-Z0-9._-]+$/;
const MAX_WIKI_PATH_CHARS = 200;
const PROTECTED_WIKI_FILES = new Set(["log.md", "AGENTS.md"]);

export function listEnv(value: string | undefined): string[] {
  return (value || "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

/** Constant-time comparison for secrets and OAuth state values. */
export const verifySecretTimingSafe = timingSafeEqual;

/**
 * CORS headers for an allowed Origin. When the Origin is not this Worker or
 * listed in ALLOWED_ORIGIN / ALLOWED_ORIGINS, no CORS headers are emitted so
 * the browser blocks the response. Wildcards are never used with credentials.
 */
export function buildCorsHeaders(request: Request, env: Env): Record<string, string> {
  const origin = request.headers.get("Origin");
  if (!origin || origin === "null") return {};
  const ownOrigin = new URL(request.url).origin;
  const allowed = [...listEnv(env.ALLOWED_ORIGIN), ...listEnv(env.ALLOWED_ORIGINS)];
  if (origin !== ownOrigin && !allowed.includes(origin)) return {};
  return {
    "access-control-allow-origin": origin,
    "access-control-allow-credentials": "true",
    "access-control-allow-methods": "GET, POST, PUT, DELETE, OPTIONS",
    "access-control-allow-headers": "Content-Type, Authorization, X-Sarn-Agent-Id, If-Match, If-None-Match, MCP-Protocol-Version, Mcp-Method, Mcp-Name",
    "access-control-max-age": "86400",
    vary: "Origin",
  };
}

export function normalizePrefix(env: Env): string {
  const raw = (env.WIKI_PREFIX || "wiki/").trim().replace(/^\/+/, "");
  if (!raw || raw.includes("..") || raw.includes("\\") || raw.includes("\0")) return "wiki/";
  return raw.endsWith("/") ? raw : `${raw}/`;
}

export function parseAgentId(value: string | null | undefined): string | null {
  if (!value) return null;
  const trimmed = value.trim();
  return AGENT_ID_RE.test(trimmed) ? trimmed : null;
}

/**
 * Validates a wiki-relative path and returns the full R2 key.
 * Rejects traversal, encoded separators, backslashes, non-.md paths and the
 * append-only log.md managed by the Worker.
 */
export function sanitizeStorageKey(prefix: string, rawSubPath: string): string | null {
  if (!rawSubPath || rawSubPath.length > MAX_WIKI_PATH_CHARS || /%2f/i.test(rawSubPath)) return null;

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
  // log.md is append-only and written exclusively by the Worker; AGENTS.md is
  // the agent protocol document and must not be overwritten through the API.
  if (PROTECTED_WIKI_FILES.has(decoded)) return null;

  return `${prefix}${decoded}`;
}

export function sanitizeRawFilename(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const cleaned = raw
    .trim()
    .replace(/[^a-zA-Z0-9._-]/g, "-")
    .replace(/^\.+/, "")
    .slice(0, 120);
  if (!cleaned || cleaned === "." || cleaned === ".." || cleaned.includes("..")) {
    return null;
  }
  return cleaned;
}
