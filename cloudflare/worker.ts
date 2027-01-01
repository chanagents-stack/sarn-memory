/**
 * SARN — Cloudflare Worker
 *
 * รวมความสามารถหลักไว้ใน Worker เดียว:
 *   1. เสิร์ฟ static export ของ Next.js จาก binding `ASSETS`
 *   2. Shared Wiki Memory API บน R2 (`WIKI_BUCKET`) พร้อม optimistic locking ด้วย etag
 *   3. Agent-to-Agent (A2A) Communication ผ่าน wiki/agents และ wiki/inbox
 *   4. Auth: Scoped per-agent Bearer Token หรือ Google OAuth 2.0 + TOTP 2FA
 *      (session cookie ที่ลงนามด้วย HMAC)
 *
 * โมดูลที่เกี่ยวข้อง:
 *   - cloudflare/types.ts                     shared types
 *   - cloudflare/security/crypto-totp.ts      HMAC, PKCE, base32, RFC 6238 TOTP
 *   - cloudflare/routes/auth.routes.ts        Google OAuth / 2FA / session routes
 *   - cloudflare/middleware/path-guard.ts     path sanitization, CORS, agent ids
 */

import { McpServer, createMcpHandler } from "@modelcontextprotocol/server";
import * as z from "zod/v4";
import type { Env, R2Bucket } from "./types";
import { graphFile, wikiGraph } from "./graph";
import {
  buildCorsHeaders,
  listEnv,
  normalizePrefix,
  parseAgentId,
  sanitizeRawFilename,
  sanitizeStorageKey,
} from "./middleware/path-guard";
import { authenticateRequest, handleAuthRoutes } from "./routes/auth.routes";
import { accountTotp } from "./security/auth-state";
import { randomToken, sha256Base64Url } from "./security/crypto-totp";
import { actorLimited, overloaded, shouldLimit, type RateContext } from "./middleware/rate-observe";
import { readBoundedJson, BodyTooLarge } from "./middleware/body";
import {
  acquireDocLock,
  isFeatureEnabled,
  isPathRetired,
  isPathTrashed,
  isProtectedRelativePath,
  releaseDocLock,
} from "./policy/access";
import {
  hasCapability,
  isKnownCapability,
  isPathWithinAllowedPrefixes,
  isToolAllowedForPrincipal,
  resolvePrincipal,
  type Capability,
} from "./policy/rbac";
import { getIndexStatus, listDocuments } from "./services/catalog";
import { drainOutbox, promoteAcceptedVectors, recordWriteAndEnqueue, reconcileCatalog } from "./services/indexer";
import { findRelatedDocuments, hybridSearch } from "./services/retrieval";
import { cancelIndexJob, getIndexJob, stepIndexJobs, submitReindex } from "./services/jobs";
import { finishCronRun, startCronRun, type CronRunSummary } from "./services/console-metrics";
import { mkdirFolder, moveDocument, moveFolder, renameDocument } from "./services/structure";
import { diffVersions, listHistory, readVersion, recordRevision, restoreVersion } from "./services/history";
import { listActivity, listTrash, restoreTrash, trashDocument } from "./services/trash";

export { drainOutbox, reconcileCatalog };

const MAX_WIKI_CONTENT_CHARS = 1_500_000;
const MAX_RAW_CONTENT_CHARS = 4_000_000;
const DEMO_PATH = /^\/wiki(?:\/|$)/;
const PATH_SEGMENT_RE = /^[a-zA-Z0-9._-]+$/;
const MCP_PROTOCOL_VERSION = "2025-06-18";
const MCP_PROTOCOL_VERSIONS = new Set([
  "2024-11-05",
  "2025-03-26",
  MCP_PROTOCOL_VERSION,
]);

type JsonRpcResponse = {
  jsonrpc: "2.0";
  id: string | number | null;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
};

const MCP_TOOLS = [
  {
    name: "wiki_read",
    description: "Read a wiki Markdown page through the existing Wiki Memory API.",
    inputSchema: {
      type: "object",
      properties: { path: { type: "string", description: "Wiki-relative .md path" } },
      required: ["path"],
      additionalProperties: false,
    },
  },
  {
    name: "wiki_write",
    description: "Create or update a wiki Markdown page using if_match for updates or if_none_match=* for creation.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string" },
        content: { type: "string" },
        summary: { type: "string" },
        if_none_match: { type: "string", enum: ["*"], description: "Create only when absent" },
        if_match: { type: "string", description: "ETag returned by wiki_read" },
      },
      required: ["path", "content"],
      additionalProperties: false,
    },
  },
  {
    name: "wiki_index",
    description: "Read the wiki index and optional agent inbox preview.",
    inputSchema: {
      type: "object",
      properties: { agent_id: { type: "string" } },
      additionalProperties: false,
    },
  },
  {
    name: "wiki_list",
    description: "List authorized wiki Markdown documents from the catalog with optional prefix, substring query, tags, sorting, and opaque cursor pagination.",
    inputSchema: {
      type: "object",
      properties: {
        prefix: { type: "string", description: "Optional folder prefix such as notes/" },
        query: { type: "string", description: "Optional filename, title, or tag substring" },
        tags: { type: "array", items: { type: "string" }, description: "Optional tag filters" },
        sort: { type: "string", enum: ["updated_desc", "path_asc", "title_asc"] },
        limit: { type: "integer", minimum: 1, maximum: 50, description: "Max items per page (default 20, max 50)" },
        cursor: { type: "string", description: "Opaque pagination cursor from previous call" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "wiki_search",
    description: "Search authorized wiki Markdown documents by keyword/FTS5 (with automatic degradation when semantic search is unavailable).",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Search query text" },
        mode: { type: "string", enum: ["auto", "keyword", "semantic", "hybrid"] },
        prefix: { type: "string", description: "Optional folder prefix such as notes/" },
        tags: { type: "array", items: { type: "string" }, description: "Optional tag filters" },
        limit: { type: "integer", minimum: 1, maximum: 25, description: "Max hits per page (default 10, max 25)" },
        cursor: { type: "string", description: "Opaque pagination cursor from previous call" },
      },
      required: ["query"],
      additionalProperties: false,
    },
  },
  {
    name: "wiki_index_status",
    description: "Return scoped catalog indexing status summary for visible wiki documents.",
    inputSchema: {
      type: "object",
      properties: {
        prefix: { type: "string", description: "Optional folder prefix such as notes/" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "wiki_related",
    description: "Find related wiki documents via wikilinks and shared tags under current access policy.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "Wiki-relative .md path" },
        limit: { type: "integer", minimum: 1, maximum: 25 },
        prefix: { type: "string" },
      },
      required: ["path"],
      additionalProperties: false,
    },
  },
  {
    name: "wiki_reindex",
    description: "Preview (dry_run=true default) or execute a bounded scoped reindex job. Requires index.manage.",
    inputSchema: {
      type: "object",
      properties: {
        mode: { type: "string", enum: ["missing", "stale", "rebuild"] },
        prefix: { type: "string" },
        dry_run: { type: "boolean" },
        max_documents: { type: "integer", minimum: 1, maximum: 200 },
        max_input_tokens: { type: "integer", minimum: 100, maximum: 500000 },
        idempotency_key: { type: "string" },
        approved_plan_id: { type: "string" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "wiki_index_job",
    description: "Check status of an authorized reindex job.",
    inputSchema: {
      type: "object",
      properties: { job_id: { type: "string" } },
      required: ["job_id"],
      additionalProperties: false,
    },
  },
  {
    name: "wiki_index_cancel",
    description: "Cancel a running or pending reindex job without deleting any source files.",
    inputSchema: {
      type: "object",
      properties: { job_id: { type: "string" } },
      required: ["job_id"],
      additionalProperties: false,
    },
  },
  {
    name: "wiki_mkdir",
    description: "Create an idempotent logical folder in the wiki catalog. Requires structure.manage.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string" },
        idempotency_key: { type: "string" },
      },
      required: ["path"],
      additionalProperties: false,
    },
  },
  {
    name: "wiki_rename",
    description: "Preview or execute a safe document rename within the same folder. Requires structure.manage.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string" },
        new_name: { type: "string" },
        if_match: { type: "string" },
        dry_run: { type: "boolean" },
        approved_plan_id: { type: "string" },
      },
      required: ["path", "new_name", "if_match"],
      additionalProperties: false,
    },
  },
  {
    name: "wiki_move",
    description: "Preview or execute a safe document move with Markdown-aware backlink updates. Requires structure.manage.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string" },
        destination: { type: "string" },
        if_match: { type: "string" },
        dry_run: { type: "boolean" },
        approved_plan_id: { type: "string" },
      },
      required: ["path", "destination", "if_match"],
      additionalProperties: false,
    },
  },
  {
    name: "wiki_folder_move",
    description: "Preview or execute a bounded folder move. Requires structure.manage.",
    inputSchema: {
      type: "object",
      properties: {
        prefix: { type: "string" },
        destination_prefix: { type: "string" },
        dry_run: { type: "boolean" },
        approved_plan_id: { type: "string" },
        max_documents: { type: "integer", minimum: 1, maximum: 50 },
      },
      required: ["prefix", "destination_prefix"],
      additionalProperties: false,
    },
  },
  {
    name: "wiki_history",
    description: "List authorized revision timeline for a document. Requires history.read.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string" },
        limit: { type: "integer", minimum: 1, maximum: 50 },
        cursor: { type: "string" },
      },
      required: ["path"],
      additionalProperties: false,
    },
  },
  {
    name: "wiki_version_read",
    description: "Read an immutable historical snapshot of a document. Requires history.read.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string" },
        version_id: { type: "string" },
      },
      required: ["path", "version_id"],
      additionalProperties: false,
    },
  },
  {
    name: "wiki_diff",
    description: "Return a bounded diff between two authorized versions of a document. Requires history.read.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string" },
        from_version: { type: "string" },
        to_version: { type: "string" },
        limit: { type: "integer", minimum: 10, maximum: 400 },
      },
      required: ["path", "from_version", "to_version"],
      additionalProperties: false,
    },
  },
  {
    name: "wiki_restore",
    description: "Preview or execute restoring an earlier version as a new revision. Requires history.restore.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string" },
        version_id: { type: "string" },
        if_match: { type: "string" },
        dry_run: { type: "boolean" },
        approved_plan_id: { type: "string" },
      },
      required: ["path", "version_id", "if_match"],
      additionalProperties: false,
    },
  },
  {
    name: "wiki_activity",
    description: "Query scoped cross-document activity timeline (never exposes raw log.md). Requires activity.read.",
    inputSchema: {
      type: "object",
      properties: {
        prefix: { type: "string" },
        query: { type: "string" },
        actor: { type: "string" },
        action: { type: "string" },
        since: { type: "string" },
        until: { type: "string" },
        limit: { type: "integer", minimum: 1, maximum: 50 },
        cursor: { type: "string" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "wiki_trash",
    description: "Preview or execute reversible soft-delete of a single exact document. Requires trash.move.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string" },
        if_match: { type: "string" },
        dry_run: { type: "boolean" },
        approved_plan_id: { type: "string" },
        reason: { type: "string" },
      },
      required: ["path", "if_match"],
      additionalProperties: false,
    },
  },
  {
    name: "wiki_trash_list",
    description: "List authorized trashed documents (metadata only). Requires trash.read.",
    inputSchema: {
      type: "object",
      properties: {
        prefix: { type: "string" },
        limit: { type: "integer", minimum: 1, maximum: 50 },
        cursor: { type: "string" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "wiki_trash_restore",
    description: "Preview or execute restoring a trashed document without overwriting. Requires trash.restore.",
    inputSchema: {
      type: "object",
      properties: {
        trash_id: { type: "string" },
        destination: { type: "string" },
        dry_run: { type: "boolean" },
        approved_plan_id: { type: "string" },
      },
      required: ["trash_id"],
      additionalProperties: false,
    },
  },
  {
    name: "memory_ingest",
    description: "Ingest a raw source file and optionally assign it to an agent.",
    inputSchema: {
      type: "object",
      properties: {
        filename: { type: "string" },
        content: { type: "string" },
        assign_to_agent: { type: "string" },
        note: { type: "string" },
      },
      required: ["filename", "content"],
      additionalProperties: false,
    },
  },
  {
    name: "agent_register",
    description: "Register or refresh an agent profile.",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string" },
        agent_id: { type: "string" },
        model: { type: "string" },
        capabilities: { type: "array", items: { type: "string" } },
        description: { type: "string" },
      },
      required: ["name"],
      additionalProperties: false,
    },
  },
  {
    name: "agent_send",
    description: "Send a task to an agent inbox or broadcast inbox.",
    inputSchema: {
      type: "object",
      properties: {
        to_agent: { type: "string" },
        subject: { type: "string" },
        task: { type: "string" },
        target_page: { type: "string" },
        priority: { type: "string", enum: ["low", "normal", "high"] },
      },
      required: ["to_agent", "subject", "task"],
      additionalProperties: false,
    },
  },
  {
    name: "agent_inbox",
    description: "Read an agent inbox and the broadcast inbox.",
    inputSchema: {
      type: "object",
      properties: { agent_id: { type: "string" } },
      additionalProperties: false,
    },
  },
] as const;

function baseHeaders(extra: Record<string, string> = {}): Record<string, string> {
  return {
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    ...extra,
  };
}

function json(data: unknown, status = 200, extraHeaders: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data, null, 2), {
    status,
    headers: baseHeaders({
      "content-type": "application/json; charset=utf-8",
      ...extraHeaders,
    }),
  });
}

function apiJson(
  request: Request,
  env: Env,
  data: unknown,
  status = 200,
  extraHeaders: Record<string, string> = {},
): Response {
  return json(data, status, { ...buildCorsHeaders(request, env), ...extraHeaders });
}

const createOnly = { onlyIf: { etagDoesNotMatch: "*" } };

function wikiCondition(headers: Headers) {
  const match = headers.get("if-match");
  const absent = headers.get("if-none-match");
  if (match === null && absent === "*") return createOnly;
  if (!match || absent !== null) return null;
  const tag = /^(?:"([a-zA-Z0-9_-]{1,128})"|([a-zA-Z0-9_-]{1,128}))$/.exec(match);
  return tag ? { onlyIf: { etagMatches: tag[1] || tag[2] } } : null;
}

// Persist each event independently. Maintain the Markdown view with bounded CAS retries.
export async function appendEntry(bucket: R2Bucket, key: string, heading: string, entry: string) {
  const id = new Date().toISOString() + "-" + crypto.randomUUID();
  const event = "_events/" + key + "/" + id + ".json";
  try {
    if (!await bucket.put(event, JSON.stringify({key,entry}), createOnly)) throw Error("event_conflict");
  } catch {
    console.error(JSON.stringify({event:"event_storage_failed",id}));
    throw Error("event_storage_failed");
  }
  for (let attempt = 0; attempt < 6; attempt++) {
    try {
      const obj = await bucket.get(key);
      const text = obj ? await obj.text() : heading;
      const condition = obj ? { onlyIf: { etagMatches: obj.etag } } : createOnly;
      if (await bucket.put(key, text + (text.endsWith("\n") ? "" : "\n") + entry, condition)) return;
    } catch { break; }
    await new Promise(resolve => setTimeout(resolve, (2 ** attempt) * 10 + Math.random() * 15));
  }
  console.error(JSON.stringify({event:"projection_pending", id}));
}

function safeLogText(value: string, max = 500): string {
  return String(value).replace(/[\r\n]+/g, " ").replace(/`/g, "'").slice(0, max);
}

async function readJsonBody<T>(
  request: Request,
  env: Env,
): Promise<{ ok: true; data: T } | { ok: false; response: Response }> {
  try {
    const path = new URL(request.url).pathname;
    const limit = path === "/api/memory/ingest" ? 16 * 1024 * 1024
      : path.startsWith("/api/wiki/") ? 6 * 1024 * 1024 : 64 * 1024;
    const data = await readBoundedJson(request, limit) as T;
    if (!data || typeof data !== "object" || Array.isArray(data)) {
      return {
        ok: false,
        response: apiJson(
          request,
          env,
          { error: "invalid_body", message: "Request body must be a JSON object" },
          400,
        ),
      };
    }
    return { ok: true, data };
  } catch (error) {
    if (error instanceof BodyTooLarge) {
      return { ok: false, response: apiJson(request, env, { error: "body_too_large" }, 413) };
    }
    return {
      ok: false,
      response: apiJson(
        request,
        env,
        { error: "invalid_json", message: "Request body is not valid JSON" },
        400,
      ),
    };
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function rpcError(
  id: string | number | null,
  code: number,
  message: string,
  data?: unknown,
): JsonRpcResponse {
  return {
    jsonrpc: "2.0",
    id,
    error: data === undefined ? { code, message } : { code, message, data },
  };
}

function mcpJson(
  request: Request,
  env: Env,
  data: unknown,
  status = 200,
  extraHeaders: Record<string, string> = {},
): Response {
  return apiJson(request, env, data, status, {
    "content-type": "application/json; charset=utf-8",
    ...extraHeaders,
  });
}

function toolArgs(params: Record<string, unknown>): Record<string, unknown> | null {
  const args = params.arguments;
  return isRecord(args) ? args : null;
}

function requiredString(args: Record<string, unknown>, key: string): string | null {
  const value = args[key];
  return typeof value === "string" ? value : null;
}

function parseOAuthGrantCaps(request: Request): Set<Capability> | null {
  const raw = request.headers.get("X-Sarn-OAuth-Grant-Caps");
  if (raw === null) return null;
  const set = new Set<Capability>();
  for (const part of raw.split(",")) {
    const trimmed = part.trim();
    if (isKnownCapability(trimmed)) set.add(trimmed);
  }
  return set;
}

async function callMcpTool(
  request: Request,
  env: Env,
  ctx: RateContext,
  name: string,
  args: Record<string, unknown>,
  precheckedActorOp?: "read" | "write" | null,
): Promise<unknown> {
  // Listing is not authorization: recheck every invocation (including batches).
  const auth = await authenticateRequest(request, env);
  if (!auth.ok) {
    return { isError: true, content: [{ type: "text", text: JSON.stringify({ error: auth.error, ...(auth.status === 429 ? { retry_after: "60" } : {}) }) }] };
  }
  if (auth.role !== "agent" || !auth.scope ||
      !isToolAllowedForPrincipal(env, resolvePrincipal(env, auth, parseOAuthGrantCaps(request)), name)) {
    return { isError: true, content: [{ type: "text", text: JSON.stringify({ error: "scope_forbidden" }) }] };
  }
  if ((name === "wiki_read" || name === "wiki_write") && typeof args.path === "string" &&
      args.path.split("/").some(part => !PATH_SEGMENT_RE.test(part) || part === "." || part === "..")) {
    return { isError:true, content:[{type:"text",text:JSON.stringify({error:"invalid_path"})}] };
  }
  const apiUrl = new URL(request.url);
  apiUrl.search = "";
  let method = "GET";
  let body: string | undefined;
  const headers = new Headers(request.headers);
  headers.set("content-type", "application/json");

  switch (name) {
    case "wiki_read": {
      const path = requiredString(args, "path");
      if (path === null) throw new Error("invalid_tool_arguments");
      apiUrl.pathname = "/api/wiki/" + path;
      break;
    }
    case "wiki_write": {
      const path = requiredString(args, "path");
      const content = requiredString(args, "content");
      if (path === null || content === null) throw new Error("invalid_tool_arguments");
      apiUrl.pathname = "/api/wiki/" + path;
      method = "PUT";
      body = JSON.stringify({
        content,
        ...(typeof args.summary === "string" ? { summary: args.summary } : {}),
      });
      headers.delete("if-match");
      headers.delete("if-none-match");
      if (typeof args.if_none_match === "string") headers.set("if-none-match", args.if_none_match);
      if (typeof args.if_match === "string") headers.set("if-match", args.if_match);
      break;
    }
    case "wiki_index": {
      apiUrl.pathname = "/api/wiki/index";
      if (typeof args.agent_id === "string") apiUrl.searchParams.set("agent_id", args.agent_id);
      break;
    }
    case "wiki_list": {
      apiUrl.pathname = "/api/wiki/list";
      if (typeof args.prefix === "string") apiUrl.searchParams.set("prefix", args.prefix);
      if (typeof args.query === "string") apiUrl.searchParams.set("query", args.query);
      if (Array.isArray(args.tags)) {
        for (const t of args.tags) {
          if (typeof t === "string") apiUrl.searchParams.append("tag", t);
        }
      }
      if (typeof args.sort === "string") apiUrl.searchParams.set("sort", args.sort);
      if (typeof args.limit === "number") apiUrl.searchParams.set("limit", String(args.limit));
      if (typeof args.cursor === "string") apiUrl.searchParams.set("cursor", args.cursor);
      break;
    }
    case "wiki_search": {
      const query = requiredString(args, "query");
      if (query === null) throw new Error("invalid_tool_arguments");
      apiUrl.pathname = "/api/wiki/search";
      method = "POST";
      body = JSON.stringify(args);
      break;
    }
    case "wiki_index_status": {
      apiUrl.pathname = "/api/wiki/index/status";
      if (typeof args.prefix === "string") apiUrl.searchParams.set("prefix", args.prefix);
      break;
    }
    case "wiki_related": {
      const path = requiredString(args, "path");
      if (path === null) throw new Error("invalid_tool_arguments");
      apiUrl.pathname = "/api/wiki/related";
      apiUrl.searchParams.set("path", path);
      if (typeof args.limit === "number") apiUrl.searchParams.set("limit", String(args.limit));
      if (typeof args.prefix === "string") apiUrl.searchParams.set("prefix", args.prefix);
      break;
    }
    case "wiki_reindex": {
      apiUrl.pathname = "/api/wiki/index/reindex";
      method = "POST";
      body = JSON.stringify(args);
      break;
    }
    case "wiki_index_job": {
      const jobId = requiredString(args, "job_id");
      if (jobId === null) throw new Error("invalid_tool_arguments");
      apiUrl.pathname = "/api/wiki/index/job";
      apiUrl.searchParams.set("job_id", jobId);
      break;
    }
    case "wiki_index_cancel": {
      const jobId = requiredString(args, "job_id");
      if (jobId === null) throw new Error("invalid_tool_arguments");
      apiUrl.pathname = "/api/wiki/index/cancel";
      method = "POST";
      body = JSON.stringify({ job_id: jobId });
      break;
    }
    case "wiki_mkdir": {
      apiUrl.pathname = "/api/wiki/structure/mkdir";
      method = "POST";
      body = JSON.stringify(args);
      break;
    }
    case "wiki_rename": {
      apiUrl.pathname = "/api/wiki/structure/rename";
      method = "POST";
      body = JSON.stringify(args);
      break;
    }
    case "wiki_move": {
      apiUrl.pathname = "/api/wiki/structure/move";
      method = "POST";
      body = JSON.stringify(args);
      break;
    }
    case "wiki_folder_move": {
      apiUrl.pathname = "/api/wiki/structure/folder-move";
      method = "POST";
      body = JSON.stringify(args);
      break;
    }
    case "wiki_history": {
      const path = requiredString(args, "path");
      if (path === null) throw new Error("invalid_tool_arguments");
      apiUrl.pathname = "/api/wiki/history/list";
      apiUrl.searchParams.set("path", path);
      if (typeof args.limit === "number") apiUrl.searchParams.set("limit", String(args.limit));
      if (typeof args.cursor === "string") apiUrl.searchParams.set("cursor", args.cursor);
      break;
    }
    case "wiki_version_read": {
      const path = requiredString(args, "path");
      const versionId = requiredString(args, "version_id");
      if (path === null || versionId === null) throw new Error("invalid_tool_arguments");
      apiUrl.pathname = "/api/wiki/history/version";
      apiUrl.searchParams.set("path", path);
      apiUrl.searchParams.set("version_id", versionId);
      break;
    }
    case "wiki_diff": {
      const path = requiredString(args, "path");
      const fromV = requiredString(args, "from_version");
      const toV = requiredString(args, "to_version");
      if (path === null || fromV === null || toV === null) throw new Error("invalid_tool_arguments");
      apiUrl.pathname = "/api/wiki/history/diff";
      apiUrl.searchParams.set("path", path);
      apiUrl.searchParams.set("from_version", fromV);
      apiUrl.searchParams.set("to_version", toV);
      if (typeof args.limit === "number") apiUrl.searchParams.set("limit", String(args.limit));
      break;
    }
    case "wiki_restore": {
      apiUrl.pathname = "/api/wiki/history/restore";
      method = "POST";
      body = JSON.stringify(args);
      break;
    }
    case "wiki_activity": {
      apiUrl.pathname = "/api/wiki/activity";
      for (const k of ["prefix", "query", "actor", "action", "since", "until", "cursor"]) {
        if (typeof args[k] === "string") apiUrl.searchParams.set(k, String(args[k]));
      }
      if (typeof args.limit === "number") apiUrl.searchParams.set("limit", String(args.limit));
      break;
    }
    case "wiki_trash": {
      apiUrl.pathname = "/api/wiki/trash/move";
      method = "POST";
      body = JSON.stringify(args);
      break;
    }
    case "wiki_trash_list": {
      apiUrl.pathname = "/api/wiki/trash/list";
      if (typeof args.prefix === "string") apiUrl.searchParams.set("prefix", args.prefix);
      if (typeof args.limit === "number") apiUrl.searchParams.set("limit", String(args.limit));
      if (typeof args.cursor === "string") apiUrl.searchParams.set("cursor", args.cursor);
      break;
    }
    case "wiki_trash_restore": {
      apiUrl.pathname = "/api/wiki/trash/restore";
      method = "POST";
      body = JSON.stringify(args);
      break;
    }
    case "memory_ingest": {
      const filename = requiredString(args, "filename");
      const content = requiredString(args, "content");
      if (filename === null || content === null) throw new Error("invalid_tool_arguments");
      apiUrl.pathname = "/api/memory/ingest";
      method = "POST";
      body = JSON.stringify(args);
      break;
    }
    case "agent_register": {
      const agentName = requiredString(args, "name");
      if (agentName === null) throw new Error("invalid_tool_arguments");
      apiUrl.pathname = "/api/agents/register";
      method = "POST";
      body = JSON.stringify(args);
      break;
    }
    case "agent_send": {
      const toAgent = requiredString(args, "to_agent");
      const subject = requiredString(args, "subject");
      const task = requiredString(args, "task");
      if (toAgent === null || subject === null || task === null) {
        throw new Error("invalid_tool_arguments");
      }
      apiUrl.pathname = "/api/agents/send";
      method = "POST";
      body = JSON.stringify(args);
      break;
    }
    case "agent_inbox": {
      apiUrl.pathname = "/api/agents/inbox";
      if (typeof args.agent_id === "string") apiUrl.searchParams.set("agent_id", args.agent_id);
      break;
    }
    default:
      throw new Error("unknown_tool");
  }

  const apiRequest = new Request(apiUrl, { method, headers, body });
  let response: Response;
  try {
    response = await handleApi(apiRequest, env, apiUrl, ctx, precheckedActorOp);
  } catch {
    return {
      content: [{ type: "text", text: JSON.stringify({ error: "internal_error", message: "Tool execution failed" }) }],
      isError: true,
    };
  }
  let data: unknown;
  try {
    data = await response.json();
  } catch {
    data = { error: "invalid_api_response" };
  }
  if (response.status === 429 && isRecord(data)) data.retry_after = response.headers.get("retry-after") || "60";
  return {
    content: [{ type: "text", text: JSON.stringify(data) }],
    ...(response.ok ? {} : { isError: true }),
  };
}

const MCP_ANON_MAX_BODY_BYTES = 64 * 1024;
const MCP_AUTH_MAX_BODY_BYTES = 2 * 1024 * 1024;

async function handleMcp(
  request: Request,
  env: Env,
  url: URL,
  ctx: RateContext,
): Promise<Response> {
  if (request.method === "OPTIONS") {
    return handleApi(request, env, url, ctx);
  }
  if (request.method !== "POST") {
    return mcpJson(request, env, { error: "method_not_allowed" }, 405, { allow: "POST, OPTIONS" });
  }

  if (request.headers.has("Cookie")) return mcpJson(request, env, {error:"agent_credentials_required"}, 401);
  const accept = request.headers.get("Accept") || "";
  const accepted = accept.split(",").map((item) => item.trim().split(";")[0].toLowerCase());
  if (!accepted.includes("application/json") || !accepted.includes("text/event-stream")) {
    return mcpJson(request, env, { error: "not_acceptable" }, 406);
  }
  const contentType = request.headers.get("Content-Type")?.split(";")[0].trim().toLowerCase();
  if (contentType !== "application/json") {
    return mcpJson(request, env, { error: "unsupported_media_type" }, 415);
  }

  // Authenticate and enforce rate limits BEFORE reading bodies larger than 64 KiB.
  // Anonymous requests (initialize/ping) remain strictly capped at 64 KiB; only
  // verified agent credentials that pass rate limiting may send up to 2 MiB.
  let maxBodyBytes = MCP_ANON_MAX_BODY_BYTES;
  let preAuth: (Awaited<ReturnType<typeof authenticateRequest>> & { ok: true }) | null = null;
  let precheckedActorOp: "read" | "write" | null = null;
  if (request.headers.has("Authorization")) {
    const auth = await authenticateRequest(request, env);
    if (!auth.ok) {
      return mcpJson(
        request,
        env,
        rpcError(null, -32001, "Authentication required", { error: auth.error, message: auth.message }),
        auth.status,
        auth.status === 429 ? { "retry-after": "60" } : undefined,
      );
    }
    if (auth.role !== "agent" || !auth.scope) {
      return mcpJson(request, env, rpcError(null, -32001, "Agent key required"), 401);
    }
    const rawContentLength = request.headers.get("Content-Length");
    const parsedLength = rawContentLength !== null ? Number(rawContentLength) : Number.NaN;
    const isLargeCandidate =
      rawContentLength === null || !Number.isFinite(parsedLength) || parsedLength > MCP_ANON_MAX_BODY_BYTES;
    const preOp: "read" | "write" = isLargeCandidate ? "write" : "read";
    if (env.ACTOR_MODE) {
      const actorHash = (await sha256Base64Url("agent:" + auth.actor)).slice(0, 20);
      if (await actorLimited(env, actorHash, preOp)) {
        return mcpJson(request, env, rpcError(null, -32000, "Rate limited"), 429, { "retry-after": "60" });
      }
      precheckedActorOp = preOp;
    }
    if (isLargeCandidate && await overloaded(env, "agent:write")) {
      return mcpJson(request, env, rpcError(null, -32000, "Rate limited"), 429, { "retry-after": "10" });
    }
    preAuth = auth;
    maxBodyBytes = MCP_AUTH_MAX_BODY_BYTES;
  }

  let payload: unknown;
  try {
    payload = await readBoundedJson(request, maxBodyBytes);
  } catch (error) {
    if (error instanceof BodyTooLarge) {
      return mcpJson(request, env, rpcError(null, -32600, "Request too large"), 413);
    }
    return mcpJson(request, env, rpcError(null, -32700, "Parse error"), 400);
  }


  const messages = Array.isArray(payload) ? payload : [payload];
  const listing = messages.find((message) => isRecord(message) && message.method === "tools/list");
  let listedPrincipal: ReturnType<typeof resolvePrincipal> | undefined;
  if (isRecord(listing)) {
    if (!preAuth) {
      const auth = await authenticateRequest(request, env);
      if (!auth.ok) return mcpJson(request, env, rpcError(typeof listing.id === "string" || typeof listing.id === "number" ? listing.id : null, -32001, "Authentication required", { error: auth.error, message: auth.message }), auth.status);
      if (auth.role !== "agent" || !auth.scope) return mcpJson(request, env, rpcError(null,-32001,"Agent key required"),401);
      if (env.ACTOR_MODE && await actorLimited(env,(await sha256Base64Url("agent:" + auth.actor)).slice(0,20),"read")) {
        return mcpJson(request,env,rpcError(null,-32000,"Rate limited"),429,{"retry-after":"60"});
      }
      listedPrincipal = resolvePrincipal(env, auth, parseOAuthGrantCaps(request));
    } else {
      listedPrincipal = resolvePrincipal(env, preAuth, parseOAuthGrantCaps(request));
    }
  }
  const server = new McpServer({ name: "sarn-memory", version: "1.1.0" });
  for (const tool of MCP_TOOLS) {
    if (listedPrincipal && !isToolAllowedForPrincipal(env, listedPrincipal, tool.name)) {
      continue;
    }
    const schema = tool.inputSchema as unknown as {
      properties: Record<string, {
        type: string;
        enum?: string[];
        description?: string;
        items?: { type: string };
        minimum?: number;
        maximum?: number;
      }>;
      required?: string[];
    };
    const shape: Record<string, z.ZodType> = {};
    for (const [name, spec] of Object.entries(schema.properties)) {
      let field: z.ZodType | null = null;
      if (spec.enum) {
        field = z.enum(spec.enum as [string, ...string[]]);
      } else if (spec.type === "string") {
        field = z.string();
      } else if (spec.type === "integer" || spec.type === "number") {
        let num = spec.type === "integer" ? z.number().int() : z.number();
        if (typeof spec.minimum === "number") num = num.min(spec.minimum);
        if (typeof spec.maximum === "number") num = num.max(spec.maximum);
        field = num;
      } else if (spec.type === "boolean") {
        field = z.boolean();
      } else if (spec.type === "array" && spec.items?.type === "string") {
        field = z.array(z.string());
      }
      if (!field) throw new Error("Unsupported MCP schema type");
      const described = spec.description ? field.describe(spec.description) : field;
      shape[name] = schema.required?.includes(name) ? described : described.optional();
    }
    server.registerTool(tool.name, { description: tool.description, inputSchema: z.strictObject(shape) }, async (args) => await callMcpTool(request, env, ctx, tool.name, args, precheckedActorOp) as { content: { type: "text"; text: string }[]; isError?: boolean });
  }
  const handler = createMcpHandler(() => server, { legacy: "stateless", maxRequestBodySize: maxBodyBytes });
  const headers = new Headers(request.headers);
  headers.delete("content-length");
  const sdkRequest = new Request(request.url, { method: "POST", headers, body: JSON.stringify(payload) });
  const response = await handler.fetch(sdkRequest);
  const responseHeaders = new Headers(response.headers);
  for (const [name, value] of Object.entries(baseHeaders(buildCorsHeaders(request, env)))) responseHeaders.set(name, value);
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers: responseHeaders });
}

async function appendWikiLog(
  bucket: R2Bucket,
  prefix: string,
  actorId: string,
  action: string,
  target: string,
  summary: string,
): Promise<void> {
  const logKey = `${prefix}log.md`;
  const timestamp = new Date().toISOString();
  const entry = `- **${timestamp}** | \`${safeLogText(actorId, 80)}\` | **${safeLogText(action, 80)}** → [[${safeLogText(target, 160)}]] — ${safeLogText(summary)}\n`;
  await appendEntry(bucket, logKey, "# SARN Activity Log\n\n", entry);
}

async function appendInboxTask(
  bucket: R2Bucket,
  prefix: string,
  targetAgent: string,
  block: string,
): Promise<void> {
  const inboxKey = `${prefix}inbox/${targetAgent}.md`;
  await appendEntry(bucket, inboxKey, "# Inbox: " + targetAgent + "\n\n", block);
}

function taskBlock(input: {
  id: string;
  subject: string;
  from: string;
  status?: string;
  priority?: string;
  targetPage?: string;
  sourceRef?: string;
  task: string;
}): string {
  return [
    `\n## [${input.id}] ${input.subject}`,
    `- **From:** \`${safeLogText(input.from, 80)}\``,
    `- **Timestamp:** ${new Date().toISOString()}`,
    `- **Status:** \`${input.status || "PENDING"}\``,
    `- **Priority:** \`${input.priority || "normal"}\``,
    input.targetPage ? `- **Target Page:** [[${input.targetPage}]]` : null,
    input.sourceRef ? `- **Source Ref:** [[${input.sourceRef}]]` : null,
    `- **Task:** ${input.task}\n`,
  ]
    .filter(Boolean)
    .join("\n");
}

async function handleApi(
  request: Request,
  env: Env,
  url: URL,
  ctx: RateContext,
  precheckedActorOp?: "read" | "write" | null,
): Promise<Response> {
  const audit: {actorId?:string} = {};
  let status = 500;
  try {
    const result = await dispatchApi(request, env, url, ctx, audit, precheckedActorOp);
    status = result.status;
    return result;
  } finally {
    if (audit.actorId && (request.method !== "GET" || status >= 400)) {
      console.log(JSON.stringify({
        event:"actor_result", actorId:audit.actorId, operation:request.method === "GET" ? "read" : "write",
        status, at:Date.now(), id:crypto.randomUUID()
      }));
    }
  }
}

async function dispatchApi(
  request: Request,
  env: Env,
  url: URL,
  ctx: RateContext,
  audit: {actorId?:string},
  precheckedActorOp?: "read" | "write" | null,
): Promise<Response> {
  const prefix = normalizePrefix(env);

  if (request.method === "OPTIONS") {
    return new Response(null, {
      status: 204,
      headers: baseHeaders(buildCorsHeaders(request, env)),
    });
  }

  // OAuth / 2FA / session routes
  const authRouteResponse = await handleAuthRoutes(request, env, url, ctx);
  if (authRouteResponse) return authRouteResponse;

  if (url.pathname === "/api/health" && request.method === "GET") {
    if (await overloaded(env, "health")) {
      return apiJson(request, env, { error: "rate_limited" }, 429, { "retry-after": "10" });
    }
    return apiJson(request, env, {
      ok: true,
      service: "sarn-memory",
      auth: env.AUTH_MODE ?? "dual-auth",
      auth_configured: Boolean(env.AGENT_KEYS_JSON || env.KEY_DB || env.SESSION_SECRET),
      google_oauth_configured: Boolean(
        env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET && env.SESSION_SECRET,
      ),
      totp_2fa_configured: [...listEnv(env.ALLOWED_EMAILS), ...listEnv(env.ALLOWED_GOOGLE_EMAILS)].some(email => accountTotp(env, email)),
      api: env.WIKI_BUCKET ? "active" : "r2-not-bound",
      storage: env.WIKI_BUCKET ? "r2-ready" : "r2-not-bound",
    });
  }

  if (!url.pathname.startsWith("/api/")) {
    return env.ASSETS.fetch(request);
  }

  if (!env.WIKI_BUCKET) {
    return apiJson(request, env, { error: "r2_not_bound", message: "WIKI_BUCKET is not bound in wrangler.jsonc" }, 503);
  }

  const auth = await authenticateRequest(request, env);
  if (!auth.ok) {
    return apiJson(request, env, { error: auth.error, message: auth.message }, auth.status);
  }
  if (env.ACTOR_MODE) audit.actorId = (await sha256Base64Url(auth.role + ":" + auth.actor)).slice(0,20);
  if (auth.role === "agent" && !auth.scope) return apiJson(request, env, { error: "scope_forbidden" }, 403);
  const oauthGrantCaps = parseOAuthGrantCaps(request);
  const principal = resolvePrincipal(env, auth, oauthGrantCaps);
  const isWikiSearchPost = url.pathname === "/api/wiki/search" && request.method === "POST";
  if (auth.scope) {
    const wiki = url.pathname.startsWith("/api/wiki/");
    // Apply the same capability/flag policy during REST dispatch, not only MCP listing.
    // This also closes any gap if a key is downgraded immediately before dispatch.
    const scopedRoutes: Record<string, string> = {
      "POST /api/agents/register": "agent_register",
      "POST /api/agents/send": "agent_send",
      "GET /api/agents/inbox": "agent_inbox",
      "POST /api/memory/ingest": "memory_ingest",
      "GET /api/wiki/list": "wiki_list",
      "POST /api/wiki/search": "wiki_search",
      "GET /api/wiki/search": "wiki_search",
      "GET /api/wiki/index/status": "wiki_index_status",
      "GET /api/wiki/related": "wiki_related",
      "POST /api/wiki/index/reindex": "wiki_reindex",
      "GET /api/wiki/index/job": "wiki_index_job",
      "POST /api/wiki/index/cancel": "wiki_index_cancel",
      "POST /api/wiki/structure/mkdir": "wiki_mkdir",
      "POST /api/wiki/structure/rename": "wiki_rename",
      "POST /api/wiki/structure/move": "wiki_move",
      "POST /api/wiki/structure/folder-move": "wiki_folder_move",
      "GET /api/wiki/history/list": "wiki_history",
      "GET /api/wiki/history/version": "wiki_version_read",
      "GET /api/wiki/history/diff": "wiki_diff",
      "POST /api/wiki/history/restore": "wiki_restore",
      "GET /api/wiki/activity": "wiki_activity",
      "POST /api/wiki/trash/move": "wiki_trash",
      "GET /api/wiki/trash/list": "wiki_trash_list",
      "POST /api/wiki/trash/restore": "wiki_trash_restore",
    };
    const scopedTool = scopedRoutes[request.method + " " + url.pathname];
    const permitted = scopedTool
      ? isToolAllowedForPrincipal(env, principal, scopedTool)
      : wiki &&
          ((request.method === "GET" && hasCapability(principal, "document.read")) ||
            (request.method === "PUT" && hasCapability(principal, "document.write")));
    if (!permitted) return apiJson(request, env, { error: "scope_forbidden" }, 403);
  }
  const operation = (request.method === "GET" || isWikiSearchPost) ? "read" : "write";
  if (audit.actorId && precheckedActorOp !== operation && await actorLimited(env, audit.actorId, operation)) {
    return apiJson(request, env, {error:"rate_limited"}, 429, {"retry-after":"60"});
  }
  if (await overloaded(env, `${auth.role}:${operation}`)) {
    return apiJson(request, env, { error: "rate_limited" }, 429, { "retry-after": "10" });
  }
  if (auth.role === "agent") await shouldLimit(ctx, env, request, "agent");
  const bucket = env.WIKI_BUCKET;
  const actorId = auth.actor;

  if (url.pathname === "/api/graph" || url.pathname === "/api/graph/page") {
    if (auth.role !== "human" || request.headers.has("Authorization")) {
      return apiJson(request, env, { error: "forbidden" }, 403);
    }
    if (request.method !== "GET") return apiJson(request, env, { error: "method_not_allowed" }, 405);
    const admin = listEnv(env.KEY_ADMIN_EMAILS).some(email => email.toLowerCase() === actorId.toLowerCase());
    if (url.pathname === "/api/graph/page") {
      const slug = url.searchParams.get("page");
      if (!slug || slug.length > 200) return json({ error: "invalid_page" }, 400);
      const file = await graphFile(bucket, prefix, admin, slug, env);
      if (!file) return json({ error: "not_found" }, 404);
      const maxBytes = 5 * 1024 * 1024;
      if (file.size > maxBytes) return json({ error: "too_large" }, 413);
      const body = await bucket.get(file.key);
      if (!body) return json({ error: "not_found" }, 404);
      if ((body.size ?? file.size) > maxBytes) return json({ error: "too_large" }, 413);
      return json({ content: await body.text() }, 200, {
        "cache-control": "private, no-store", "cross-origin-resource-policy": "same-origin",
      });
    }
    return apiJson(request, env, await wikiGraph(bucket, prefix, admin, env));
  }

  // --- Shared Wiki Memory ---

  // Keep the protocol outside the general wiki path resolver and write handler.
  if (url.pathname === "/api/wiki/AGENTS.md") {
    if (request.method !== "GET" || auth.role !== "agent" ||
        (auth.scope !== "read" && auth.scope !== "edit")) {
      return apiJson(request, env, { error: "forbidden" }, 403);
    }
    const key = prefix + "AGENTS.md";
    const obj = await bucket.get(key);
    if (!obj) return apiJson(request, env, { error: "not_found", key }, 404);
    return apiJson(request, env, { key, etag: obj.etag, content: await obj.text() });
  }

  if (url.pathname === "/api/wiki/index" && request.method === "GET") {
    // R08: Prefix-restricted agents cannot read unscoped root index.md.
    if (auth.role === "agent" && principal.allowedPrefixes.length > 0) {
      return apiJson(request, env, { error: "prefix_forbidden", message: "wiki_index is restricted for prefix-scoped keys; use wiki_list" }, 403);
    }
    const indexObj = await bucket.get(`${prefix}index.md`);
    const queryAgent = url.searchParams.get("agent_id");
    const inboxAgent = auth.role === "agent" ? auth.actor : queryAgent ? parseAgentId(queryAgent) : null;
    const inboxObj = auth.role !== "agent" && inboxAgent ? await bucket.get(`${prefix}inbox/${inboxAgent}.md`) : null;
    return apiJson(request, env, {
      agent_id: inboxAgent,
      index_etag: indexObj?.etag ?? null,
      index_markdown: indexObj ? await indexObj.text() : "# Index\n(ยังไม่มีข้อมูล)",
      has_inbox_messages: Boolean(inboxObj),
      inbox_preview: inboxObj ? (await inboxObj.text()).slice(0, 500) : null,
    });
  }

  if (url.pathname === "/api/wiki/list" && request.method === "GET") {
    if (!isFeatureEnabled(env.SEARCH_CATALOG)) {
      return apiJson(request, env, { error: "feature_disabled", message: "SEARCH_CATALOG is not enabled" }, 503);
    }
    const rawLimit = url.searchParams.get("limit");
    const parsedLimit = rawLimit !== null ? Number(rawLimit) : undefined;
    const tags = url.searchParams.getAll("tag").filter(Boolean);
    const result = await listDocuments(env, principal, {
      prefix: url.searchParams.get("prefix") ?? undefined,
      query: url.searchParams.get("query") ?? undefined,
      tags: tags.length > 0 ? tags : undefined,
      sort: url.searchParams.get("sort") ?? undefined,
      limit: parsedLimit,
      cursor: url.searchParams.get("cursor") ?? undefined,
    });
    if (!result.ok) {
      return apiJson(request, env, { error: result.error, message: result.message }, result.status);
    }
    return apiJson(request, env, result.data);
  }

  if (url.pathname === "/api/wiki/search" && (request.method === "POST" || request.method === "GET")) {
    if (!isFeatureEnabled(env.SEARCH_CATALOG)) {
      return apiJson(request, env, { error: "feature_disabled", message: "SEARCH_CATALOG is not enabled" }, 503);
    }
    let input: {
      query: string;
      mode?: string;
      prefix?: string;
      tags?: string[];
      limit?: number;
      cursor?: string;
    };
    if (request.method === "POST") {
      const parsed = await readJsonBody<Record<string, unknown>>(request, env);
      if (!parsed.ok) return parsed.response;
      input = {
        query: typeof parsed.data.query === "string" ? parsed.data.query : "",
        mode: typeof parsed.data.mode === "string" ? parsed.data.mode : undefined,
        prefix: typeof parsed.data.prefix === "string" ? parsed.data.prefix : undefined,
        tags: Array.isArray(parsed.data.tags) ? (parsed.data.tags as string[]) : undefined,
        limit: typeof parsed.data.limit === "number" ? parsed.data.limit : undefined,
        cursor: typeof parsed.data.cursor === "string" ? parsed.data.cursor : undefined,
      };
    } else {
      const rawLimit = url.searchParams.get("limit");
      const tags = url.searchParams.getAll("tag").filter(Boolean);
      input = {
        query: url.searchParams.get("query") ?? "",
        mode: url.searchParams.get("mode") ?? undefined,
        prefix: url.searchParams.get("prefix") ?? undefined,
        tags: tags.length > 0 ? tags : undefined,
        limit: rawLimit !== null ? Number(rawLimit) : undefined,
        cursor: url.searchParams.get("cursor") ?? undefined,
      };
    }
    const result = await hybridSearch(env, principal, input);
    if (!result.ok) {
      return apiJson(request, env, { error: result.error, message: result.message }, result.status);
    }
    return apiJson(request, env, result.data);
  }

  if (url.pathname === "/api/wiki/related" && request.method === "GET") {
    if (!isFeatureEnabled(env.SEARCH_CATALOG)) {
      return apiJson(request, env, { error: "feature_disabled", message: "SEARCH_CATALOG is not enabled" }, 503);
    }
    if (!hasCapability(principal, "document.discover")) {
      return apiJson(request, env, { error: "scope_forbidden" }, 403);
    }
    const rawLimit = url.searchParams.get("limit");
    const result = await findRelatedDocuments(env, principal, {
      path: url.searchParams.get("path") ?? "",
      limit: rawLimit !== null ? Number(rawLimit) : undefined,
      prefix: url.searchParams.get("prefix") ?? undefined,
    });
    if (!result.ok) {
      return apiJson(request, env, { error: result.error, message: result.message }, result.status);
    }
    return apiJson(request, env, result.data);
  }

  if (url.pathname === "/api/wiki/index/reindex" && request.method === "POST") {
    if (!isFeatureEnabled(env.SEARCH_CATALOG)) {
      return apiJson(request, env, { error: "feature_disabled" }, 503);
    }
    if (!hasCapability(principal, "index.manage")) {
      return apiJson(request, env, { error: "scope_forbidden" }, 403);
    }
    const parsed = await readJsonBody<Record<string, unknown>>(request, env);
    if (!parsed.ok) return parsed.response;
    const result = await submitReindex(env, principal, parsed.data as Parameters<typeof submitReindex>[2]);
    if (!result.ok) return apiJson(request, env, { error: result.error, message: result.message }, result.status);
    return apiJson(request, env, result.data);
  }

  if (url.pathname === "/api/wiki/index/job" && request.method === "GET") {
    if (!isFeatureEnabled(env.SEARCH_CATALOG)) return apiJson(request, env, { error: "feature_disabled" }, 503);
    if (!hasCapability(principal, "index.manage")) return apiJson(request, env, { error: "scope_forbidden" }, 403);
    const result = await getIndexJob(env, principal, url.searchParams.get("job_id") ?? "");
    if (!result.ok) return apiJson(request, env, { error: result.error, message: result.message }, result.status);
    return apiJson(request, env, result.data);
  }

  if (url.pathname === "/api/wiki/index/cancel" && request.method === "POST") {
    if (!isFeatureEnabled(env.SEARCH_CATALOG)) return apiJson(request, env, { error: "feature_disabled" }, 503);
    if (!hasCapability(principal, "index.manage")) return apiJson(request, env, { error: "scope_forbidden" }, 403);
    const parsed = await readJsonBody<{ job_id?: string }>(request, env);
    if (!parsed.ok) return parsed.response;
    const result = await cancelIndexJob(env, principal, String(parsed.data.job_id || ""));
    if (!result.ok) return apiJson(request, env, { error: result.error, message: result.message }, result.status);
    return apiJson(request, env, result.data);
  }

  if (url.pathname.startsWith("/api/wiki/structure/") && request.method === "POST") {
    if (!isFeatureEnabled(env.STRUCTURE_TOOLS)) return apiJson(request, env, { error: "feature_disabled" }, 503);
    if (!hasCapability(principal, "structure.manage") || !hasCapability(principal, "document.write")) {
      return apiJson(request, env, { error: "scope_forbidden" }, 403);
    }
    const parsed = await readJsonBody<Record<string, unknown>>(request, env);
    if (!parsed.ok) return parsed.response;
    let result;
    if (url.pathname === "/api/wiki/structure/mkdir") {
      result = await mkdirFolder(env, principal, parsed.data as { path: string });
    } else if (url.pathname === "/api/wiki/structure/rename") {
      result = await renameDocument(env, principal, parsed.data as Parameters<typeof renameDocument>[2]);
    } else if (url.pathname === "/api/wiki/structure/move") {
      result = await moveDocument(env, principal, parsed.data as Parameters<typeof moveDocument>[2]);
    } else if (url.pathname === "/api/wiki/structure/folder-move") {
      result = await moveFolder(env, principal, parsed.data as Parameters<typeof moveFolder>[2]);
    } else {
      return apiJson(request, env, { error: "not_found" }, 404);
    }
    if (!result.ok) return apiJson(request, env, { error: result.error, message: result.message }, result.status);
    return apiJson(request, env, result.data);
  }

  if (url.pathname.startsWith("/api/wiki/history/")) {
    if (!isFeatureEnabled(env.HISTORY_TOOLS)) return apiJson(request, env, { error: "feature_disabled" }, 503);
    if (url.pathname === "/api/wiki/history/restore" && request.method === "POST") {
      if (!hasCapability(principal, "history.restore") || !hasCapability(principal, "history.read") || !hasCapability(principal, "document.write")) {
        return apiJson(request, env, { error: "scope_forbidden" }, 403);
      }
      const parsed = await readJsonBody<Record<string, unknown>>(request, env);
      if (!parsed.ok) return parsed.response;
      const result = await restoreVersion(env, principal, parsed.data as Parameters<typeof restoreVersion>[2]);
      if (!result.ok) return apiJson(request, env, { error: result.error, message: result.message }, result.status);
      return apiJson(request, env, result.data);
    }
    if (!hasCapability(principal, "history.read")) return apiJson(request, env, { error: "scope_forbidden" }, 403);
    if (url.pathname === "/api/wiki/history/list" && request.method === "GET") {
      const rawLimit = url.searchParams.get("limit");
      const result = await listHistory(env, principal, {
        path: url.searchParams.get("path") ?? "",
        limit: rawLimit !== null ? Number(rawLimit) : undefined,
        cursor: url.searchParams.get("cursor") ?? undefined,
      });
      if (!result.ok) return apiJson(request, env, { error: result.error, message: result.message }, result.status);
      return apiJson(request, env, result.data);
    }
    if (url.pathname === "/api/wiki/history/version" && request.method === "GET") {
      const result = await readVersion(env, principal, {
        path: url.searchParams.get("path") ?? "",
        version_id: url.searchParams.get("version_id") ?? "",
      });
      if (!result.ok) return apiJson(request, env, { error: result.error, message: result.message }, result.status);
      return apiJson(request, env, result.data);
    }
    if (url.pathname === "/api/wiki/history/diff" && request.method === "GET") {
      const rawLimit = url.searchParams.get("limit");
      const result = await diffVersions(env, principal, {
        path: url.searchParams.get("path") ?? "",
        from_version: url.searchParams.get("from_version") ?? "",
        to_version: url.searchParams.get("to_version") ?? "",
        limit: rawLimit !== null ? Number(rawLimit) : undefined,
      });
      if (!result.ok) return apiJson(request, env, { error: result.error, message: result.message }, result.status);
      return apiJson(request, env, result.data);
    }
    return apiJson(request, env, { error: "not_found" }, 404);
  }

  if (url.pathname === "/api/wiki/activity" && request.method === "GET") {
    if (!isFeatureEnabled(env.HISTORY_TOOLS) && !isFeatureEnabled(env.TRASH_TOOLS)) {
      return apiJson(request, env, { error: "feature_disabled" }, 503);
    }
    if (!hasCapability(principal, "activity.read")) return apiJson(request, env, { error: "scope_forbidden" }, 403);
    const rawLimit = url.searchParams.get("limit");
    const result = await listActivity(env, principal, {
      prefix: url.searchParams.get("prefix") ?? undefined,
      query: url.searchParams.get("query") ?? undefined,
      actor: url.searchParams.get("actor") ?? undefined,
      action: url.searchParams.get("action") ?? undefined,
      since: url.searchParams.get("since") ?? undefined,
      until: url.searchParams.get("until") ?? undefined,
      limit: rawLimit !== null ? Number(rawLimit) : undefined,
      cursor: url.searchParams.get("cursor") ?? undefined,
    });
    if (!result.ok) return apiJson(request, env, { error: result.error, message: result.message }, result.status);
    return apiJson(request, env, result.data);
  }

  if (url.pathname.startsWith("/api/wiki/trash/")) {
    if (!isFeatureEnabled(env.TRASH_TOOLS)) return apiJson(request, env, { error: "feature_disabled" }, 503);
    if (url.pathname === "/api/wiki/trash/list" && request.method === "GET") {
      if (!hasCapability(principal, "trash.read")) return apiJson(request, env, { error: "scope_forbidden" }, 403);
      const rawLimit = url.searchParams.get("limit");
      const result = await listTrash(env, principal, {
        prefix: url.searchParams.get("prefix") ?? undefined,
        limit: rawLimit !== null ? Number(rawLimit) : undefined,
        cursor: url.searchParams.get("cursor") ?? undefined,
      });
      if (!result.ok) return apiJson(request, env, { error: result.error, message: result.message }, result.status);
      return apiJson(request, env, result.data);
    }
    if (url.pathname === "/api/wiki/trash/move" && request.method === "POST") {
      if (!hasCapability(principal, "trash.move") || !hasCapability(principal, "document.write")) {
        return apiJson(request, env, { error: "scope_forbidden" }, 403);
      }
      const parsed = await readJsonBody<Record<string, unknown>>(request, env);
      if (!parsed.ok) return parsed.response;
      const result = await trashDocument(env, principal, parsed.data as Parameters<typeof trashDocument>[2]);
      if (!result.ok) return apiJson(request, env, { error: result.error, message: result.message }, result.status);
      return apiJson(request, env, result.data);
    }
    if (url.pathname === "/api/wiki/trash/restore" && request.method === "POST") {
      if (!hasCapability(principal, "trash.restore") || !hasCapability(principal, "document.write")) {
        return apiJson(request, env, { error: "scope_forbidden" }, 403);
      }
      const parsed = await readJsonBody<Record<string, unknown>>(request, env);
      if (!parsed.ok) return parsed.response;
      const result = await restoreTrash(env, principal, parsed.data as Parameters<typeof restoreTrash>[2]);
      if (!result.ok) return apiJson(request, env, { error: result.error, message: result.message }, result.status);
      return apiJson(request, env, result.data);
    }
    return apiJson(request, env, { error: "not_found" }, 404);
  }

  if (url.pathname === "/api/wiki/index/status" && request.method === "GET") {
    if (!isFeatureEnabled(env.SEARCH_CATALOG)) {
      return apiJson(request, env, { error: "feature_disabled", message: "SEARCH_CATALOG is not enabled" }, 503);
    }
    const result = await getIndexStatus(env, principal, {
      prefix: url.searchParams.get("prefix") ?? undefined,
    });
    if (!result.ok) {
      return apiJson(request, env, { error: result.error, message: result.message }, result.status);
    }
    return apiJson(request, env, result.data);
  }

  if (url.pathname.startsWith("/api/wiki/")) {
    const r2Key = sanitizeStorageKey(prefix, url.pathname.slice("/api/wiki/".length));
    if (!r2Key) {
      return apiJson(request, env, { error: "invalid_path", message: "Wiki path must be a safe relative .md path" }, 400);
    }
    const relativePath = r2Key.slice(prefix.length);
    if (
      auth.role === "agent" &&
      (isProtectedRelativePath(relativePath) ||
        !isPathWithinAllowedPrefixes(relativePath, principal.allowedPrefixes))
    ) {
      return apiJson(request, env, { error: "forbidden" }, 403);
    }

    if (request.method === "GET") {
      // F2/R04: Authoritative tombstone gate hides moved/trashed objects at their retired ETag
      // while still serving newer bytes written by a concurrent writer.
      const obj = await bucket.get(r2Key);
      if (!obj) return apiJson(request, env, { error: "not_found", key: r2Key }, 404);
      if (
        (isFeatureEnabled(env.SEARCH_CATALOG) || isFeatureEnabled(env.TRASH_TOOLS) || isFeatureEnabled(env.STRUCTURE_TOOLS)) &&
        ((await isPathRetired(env, relativePath, obj.etag)) || (await isPathTrashed(env, relativePath, obj.etag)))
      ) {
        return apiJson(request, env, { error: "not_found", key: r2Key }, 404);
      }
      return apiJson(request, env, { key: r2Key, etag: obj.etag, content: await obj.text() });
    }

    if (request.method === "PUT") {
      const parsed = await readJsonBody<{ content?: unknown; summary?: unknown }>(request, env);
      if (!parsed.ok) return parsed.response;
      if (typeof parsed.data.content !== "string") {
        return apiJson(request, env, { error: "invalid_content", message: "content must be a string" }, 400);
      }
      if (parsed.data.content.length > MAX_WIKI_CONTENT_CHARS) {
        return apiJson(request, env, { error: "content_too_large", max_chars: MAX_WIKI_CONTENT_CHARS }, 413);
      }
      const condition = wikiCondition(request.headers);
      if (!condition) return apiJson(request, env, {
        error: "precondition_required", message: "Use If-Match with one strong ETag or If-None-Match: * for create"
      }, 428);
      const lockOwner = await acquireDocLock(env, relativePath);
      if (!lockOwner) {
        return apiJson(request, env, { error: "conflict", message: "Concurrent mutation in progress; retry" }, 409);
      }
      try {
        const isCreate = request.headers.get("if-none-match") === "*";
        let saved = await bucket.put(r2Key, parsed.data.content, condition);
        // Round 4 fix: If conditional create (If-None-Match: *) hits a logically retired
        // (moved/trashed) old R2 object, verify its exact retired ETag and conditionally replace
        // against that ETag (never blind overwrite), minting a fresh immutable doc_id.
        if (!saved && isCreate && env.SEARCH_DB) {
          const existingObj = await bucket.get(r2Key);
          if (
            existingObj &&
            ((await isPathRetired(env, relativePath, existingObj.etag)) ||
              (await isPathTrashed(env, relativePath, existingObj.etag)))
          ) {
            saved = await bucket.put(r2Key, parsed.data.content, {
              onlyIf: { etagMatches: existingObj.etag },
            });
            if (saved) {
              await env.SEARCH_DB.prepare("DELETE FROM retired_paths WHERE path = ? AND retired_etag = ?")
                .bind(relativePath, existingObj.etag)
                .run();
            }
          }
        }
        if (!saved) return apiJson(request, env, { error: "conflict", message: "Read the page again and merge changes" }, 412);
        const summary = typeof parsed.data.summary === "string" ? parsed.data.summary : "Updated wiki page";
        await appendWikiLog(bucket, prefix, actorId, "WRITE_WIKI", relativePath, summary);
        const catalogHook = isFeatureEnabled(env.SEARCH_CATALOG) && env.SEARCH_DB
          ? await recordWriteAndEnqueue(env, {
              relativePath,
              content: parsed.data.content,
              etag: saved?.etag ?? null,
              actorId,
              actorLabel: principal.label,
            })
          : null;
        const revHook = (isFeatureEnabled(env.HISTORY_TOOLS) || isFeatureEnabled(env.TRASH_TOOLS)) && env.SEARCH_DB
          ? await recordRevision(env, {
              relativePath,
              content: parsed.data.content,
              etag: saved?.etag ?? null,
              parentEtag: request.headers.get("if-match")?.replace(/^"|"$/g, "") ?? null,
              actorType: auth.role,
              actorId,
              actorLabel: principal.label,
              channel: auth.role === "human" ? "web" : "mcp",
              action: isCreate ? "create" : "update",
              summary,
              docIdOverride: catalogHook?.doc_id ?? undefined,
            })
          : null;
        if (catalogHook?.event_id && isFeatureEnabled(env.AUTO_INDEX)) {
          ctx.waitUntil(drainOutbox(env, 5).then(() => {}, () => {}));
        }
        return apiJson(request, env, {
          ok: true,
          key: r2Key,
          etag: saved?.etag ?? null,
          updated_by: actorId,
          ...(catalogHook ? { doc_id: catalogHook.doc_id, index_state: catalogHook.index_state, job_id: catalogHook.event_id } : {}),
          ...(revHook ? { revision_id: revHook.revision_id, version: revHook.rev_num, history_status: "recorded" } : {}),
        });
      } finally {
        await releaseDocLock(env, relativePath, lockOwner);
      }
    }

    return apiJson(request, env, { error: "method_not_allowed" }, 405);
  }

  // --- Ingest raw source ---

  if (url.pathname === "/api/memory/ingest" && request.method === "POST") {
    const parsed = await readJsonBody<{
      filename?: unknown;
      content?: unknown;
      assign_to_agent?: unknown;
      note?: unknown;
    }>(request, env);
    if (!parsed.ok) return parsed.response;
    const cleanName = typeof parsed.data.filename === "string" ? sanitizeRawFilename(parsed.data.filename) : null;
    if (!cleanName) {
      return apiJson(request, env, { error: "invalid_filename", message: "filename must be a safe file name" }, 400);
    }
    if (typeof parsed.data.content !== "string") {
      return apiJson(request, env, { error: "invalid_content", message: "content must be a string" }, 400);
    }
    if (parsed.data.content.length > MAX_RAW_CONTENT_CHARS) {
      return apiJson(request, env, { error: "content_too_large", max_chars: MAX_RAW_CONTENT_CHARS }, 413);
    }
    const note = typeof parsed.data.note === "string" ? parsed.data.note : undefined;

    let assignedTo: string | null = null;
    if (
      parsed.data.assign_to_agent !== undefined &&
      parsed.data.assign_to_agent !== null &&
      parsed.data.assign_to_agent !== ""
    ) {
      assignedTo =
        typeof parsed.data.assign_to_agent === "string"
          ? parseAgentId(parsed.data.assign_to_agent)
          : null;
      if (!assignedTo) {
        return apiJson(request, env, { error: "invalid_agent_id", message: "assign_to_agent is not a valid agent id" }, 400);
      }
    }

    const rawKey = `raw/${cleanName}`;
    if (auth.scope && assignedTo) return apiJson(request, env, { error: "scope_forbidden" }, 403);
    if (!await bucket.put(rawKey, parsed.data.content, createOnly)) return apiJson(request, env, {error:"source_exists"}, 409);
    await appendWikiLog(bucket, prefix, actorId, "INGEST_RAW", rawKey, note || "Ingested new raw source");

    if (assignedTo) {
      const sourceStem = cleanName.replace(/\.[^.]+$/, "");
      const block = taskBlock({
        id: `INGEST-${Date.now().toString(36).toUpperCase()}`,
        subject: `สรุปข้อมูลใหม่จากไฟล์ต้นทาง: ${cleanName}`,
        from: actorId,
        status: "PENDING",
        priority: "normal",
        sourceRef: rawKey,
        targetPage: `sources/${sourceStem}`,
        task: `อ่านไฟล์ต้นทางใน \`${rawKey}\` แล้วสร้างหน้าสรุปใน \`wiki/sources/\` พร้อมเชื่อมโยง \`[[wikilinks]]\` เข้ากับหน้าที่เกี่ยวข้อง (${note || "ไม่มีหมายเหตุเพิ่มเติม"})`,
      });
      await appendInboxTask(bucket, prefix, assignedTo, block);
    }
    return apiJson(request, env, { ok: true, raw_key: rawKey, assigned_to: assignedTo });
  }

  // --- A2A: register agent ---

  if (url.pathname === "/api/agents/register" && request.method === "POST") {
    const parsed = await readJsonBody<{
      agent_id?: unknown;
      name?: unknown;
      model?: unknown;
      capabilities?: unknown;
      description?: unknown;
    }>(request, env);
    if (!parsed.ok) return parsed.response;
    if (typeof parsed.data.name !== "string" || !parsed.data.name.trim()) {
      return apiJson(request, env, { error: "invalid_name", message: "name is required" }, 400);
    }
    const requestedId = typeof parsed.data.agent_id === "string" ? parseAgentId(parsed.data.agent_id) : null;
    if (parsed.data.agent_id !== undefined && parsed.data.agent_id !== null && !requestedId) {
      return apiJson(request, env, { error: "invalid_agent_id" }, 400);
    }
    const targetId = requestedId || (auth.role === "agent" ? actorId : null);
    if (!targetId) {
      return apiJson(request, env, { error: "agent_id_required", message: "agent_id is required for human sessions" }, 400);
    }
    if (auth.role === "agent" && targetId !== actorId) {
      return apiJson(request, env, { error: "forbidden", message: "Agents may only register their own X-Sarn-Agent-Id" }, 403);
    }
    const capabilities = Array.isArray(parsed.data.capabilities)
      ? parsed.data.capabilities
          .filter((item): item is string => typeof item === "string")
          .map((item) => item.slice(0, 80))
          .slice(0, 32)
      : [];
    const name = parsed.data.name.trim().slice(0, 120);
    const model = typeof parsed.data.model === "string" ? parsed.data.model.trim().slice(0, 120) : "unspecified";
    const description = typeof parsed.data.description === "string" ? parsed.data.description.slice(0, 1000) : "Registered autonomous agent in SARN.";
    const now = new Date().toISOString();
    const agentMarkdown = [
      "---",
      `agent_id: ${JSON.stringify(targetId)}`,
      `name: ${JSON.stringify(name)}`,
      `model: ${JSON.stringify(model)}`,
      `capabilities: [${capabilities.map((cap) => JSON.stringify(cap)).join(", ")}]`,
      "status: active",
      `last_seen: ${now}`,
      "---",
      `# Agent: ${name} (\`${targetId}\`)`,
      "",
      description,
      "",
      "## Capabilities",
      ...(capabilities.length > 0 ? capabilities.map((cap) => `- \`${cap}\``) : ["- (none declared)"]),
      "",
      "## Links",
      `- **Inbox:** [[inbox/${targetId}]]`,
      "- **Activity Log:** [[log]]",
      "",
    ].join("\n");
    const agentKey = `${prefix}agents/${targetId}.md`;
    if (!await bucket.put(agentKey, agentMarkdown, createOnly)) return apiJson(request, env, {error:"agent_exists"}, 409);
    await bucket.put(`${prefix}inbox/${targetId}.md`, `# Inbox: ${targetId}\n\n`, createOnly);
    await appendWikiLog(bucket, prefix, actorId, "AGENT_REGISTER", `agents/${targetId}.md`, `Registered with capabilities: ${capabilities.join(", ") || "none"}`);
    return apiJson(request, env, { ok: true, agent_id: targetId, profile_key: agentKey });
  }

  // --- A2A: send message ---

  if (url.pathname === "/api/agents/send" && request.method === "POST") {
    const parsed = await readJsonBody<{
      to_agent?: unknown;
      subject?: unknown;
      task?: unknown;
      target_page?: unknown;
      priority?: unknown;
    }>(request, env);
    if (!parsed.ok) return parsed.response;
    let toAgent: string | null = null;
    if (typeof parsed.data.to_agent === "string" && parsed.data.to_agent === "broadcast") {
      toAgent = "broadcast";
    } else if (typeof parsed.data.to_agent === "string") {
      toAgent = parseAgentId(parsed.data.to_agent);
    }
    if (!toAgent) {
      return apiJson(request, env, { error: "invalid_to_agent", message: "to_agent must be a valid agent id or broadcast" }, 400);
    }
    if (typeof parsed.data.subject !== "string" || !parsed.data.subject.trim()) {
      return apiJson(request, env, { error: "invalid_subject", message: "subject is required" }, 400);
    }
    if (typeof parsed.data.task !== "string" || !parsed.data.task.trim()) {
      return apiJson(request, env, { error: "invalid_task", message: "task is required" }, 400);
    }
    const priority = typeof parsed.data.priority === "string" && ["low", "normal", "high"].includes(parsed.data.priority)
      ? parsed.data.priority
      : "normal";
    let targetPage: string | undefined;
    if (typeof parsed.data.target_page === "string" && parsed.data.target_page.trim()) {
      const candidate = parsed.data.target_page.trim().replace(/^\/+/, "");
      const segments = candidate.split("/");
      if (
        candidate.length > 160 ||
        candidate.includes("..") ||
        candidate.includes("\\") ||
        segments.some((segment) => !segment || !PATH_SEGMENT_RE.test(segment))
      ) {
        return apiJson(request, env, { error: "invalid_target_page" }, 400);
      }
      targetPage = candidate.replace(/\.md$/i, "");
    }
    const msgId = `MSG-${Date.now().toString(36).toUpperCase()}-${randomToken(3)}`;
    const block = taskBlock({
      id: msgId,
      subject: parsed.data.subject.trim().slice(0, 200),
      from: actorId,
      status: "PENDING",
      priority,
      targetPage,
      task: parsed.data.task.trim().slice(0, 4000),
    });
    await appendInboxTask(bucket, prefix, toAgent, block);
    await appendWikiLog(bucket, prefix, actorId, `A2A_SEND -> ${toAgent}`, `inbox/${toAgent}.md`, parsed.data.subject.trim());
    return apiJson(request, env, { ok: true, message_id: msgId, from: actorId, to: toAgent });
  }

  // --- A2A: read inbox ---

  if (url.pathname === "/api/agents/inbox" && request.method === "GET") {
    let targetAgent: string | null = null;
    if (auth.role === "agent") {
      const requested = url.searchParams.get("agent_id");
      if (requested && requested !== actorId) {
        return apiJson(request, env, { error: "forbidden", message: "Agents may only read their own inbox" }, 403);
      }
      targetAgent = actorId;
    } else {
      targetAgent = parseAgentId(url.searchParams.get("agent_id"));
      if (!targetAgent) {
        return apiJson(request, env, { error: "agent_id_required", message: "agent_id query is required for human sessions" }, 400);
      }
    }
    const personalObj = await bucket.get(`${prefix}inbox/${targetAgent}.md`);
    const broadcastObj = await bucket.get(`${prefix}inbox/broadcast.md`);
    const personal = personalObj ? await personalObj.text() : "";
    const broadcast = broadcastObj ? await broadcastObj.text() : "";
    const pendingCount = (personal.match(/- \*\*Status:\*\* `PENDING`/g) || []).length;
    return apiJson(request, env, {
      agent_id: targetAgent,
      pending_count: pendingCount,
      inbox_etag: personalObj?.etag ?? null,
      inbox_markdown: personal,
      broadcast_markdown: broadcast,
    });
  }

  return apiJson(request, env, { error: "not_found", path: url.pathname }, 404);
}

export default {
  async fetch(request: Request, env: Env, ctx: RateContext): Promise<Response> {
    const url = new URL(request.url);
    try {
      if (DEMO_PATH.test(url.pathname) && !["GET", "HEAD"].includes(request.method)) {
        return json({ error: "simulation_only" }, 405, { allow: "GET, HEAD" });
      }
      if (url.pathname === "/api" || url.pathname.startsWith("/api/")) {
        // Defense in depth for the simulator. Authentication below is mandatory
        // independently of Referer, which may be omitted by a client.
        const source = request.headers.get("Referer");
        if (source && URL.canParse(source)) {
          const from = new URL(source);
          if (from.origin === url.origin && DEMO_PATH.test(from.pathname)) {
            return json({ error: "simulation_only" }, 403);
          }
        }
        if (!["GET", "HEAD", "OPTIONS"].includes(request.method)) {
          const origin = request.headers.get("Origin");
          const browserCookie = /(?:^|;)\s*sarn_session=/.test(request.headers.get("Cookie") || "");
          if (origin === "null" || (origin !== null && !buildCorsHeaders(request, env)["access-control-allow-origin"]) ||
              (origin === null && browserCookie)) {
            return apiJson(request, env, { error: "origin_forbidden" }, 403);
          }
        }
        const scope = url.pathname.startsWith("/api/auth/") || url.pathname.startsWith("/api/admin/") ? "auth" : "api";
        if (request.method !== "OPTIONS" && await shouldLimit(ctx, env, request, scope)) {
          return apiJson(request, env, { error: "rate_limited" }, 429, { "retry-after": "60" });
        }
        if (url.pathname === "/api/mcp") {
          return await handleMcp(request, env, url, ctx);
        }
        return await handleApi(request, env, url, ctx);
      }
      return await env.ASSETS.fetch(request);
    } catch {
      console.error("Unhandled SARN worker error");
      if (url.pathname === "/api" || url.pathname.startsWith("/api/")) {
        return apiJson(request, env, { error: "internal_error", message: "Unexpected server error" }, 500);
      }
      return new Response("Internal Server Error", {
        status: 500,
        headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
      });
    }
  },
  async scheduled(_event: unknown, env: Env, ctx: RateContext): Promise<void> {
    // R06 & F3: Periodic durable outbox drain, bounded catalog reconciliation, and async vector promotion.
    // Respects embedding_profiles.auto_index so background Cron NEVER embeds the whole Wiki without approval.
    // Each run is summarised (counts, stage, sanitized code) in cron_runs for the Admin Console.
    if (!env.SEARCH_DB) return;
    if (!isFeatureEnabled(env.AUTO_INDEX) || !env.WIKI_BUCKET) {
      const skippedAt = Date.now();
      ctx.waitUntil(finishCronRun(env, null, skippedAt, {
        status: "skipped",
        skip_reason: !isFeatureEnabled(env.AUTO_INDEX) ? "auto_index_disabled" : "wiki_bucket_not_bound",
      }));
      return;
    }
    ctx.waitUntil(
      (async () => {
        const startedAt = Date.now();
        const runId = await startCronRun(env, startedAt);
        const summary: CronRunSummary = { status: "succeeded" };
        let stage = "outbox";
        try {
          summary.outbox = await drainOutbox(env, 25);
          stage = "profile";
          const profile = await env.SEARCH_DB!
            .prepare("SELECT auto_index FROM embedding_profiles WHERE profile_id = 'default'")
            .first<{ auto_index: number }>()
            .catch(() => null);
          const allowVectorEmbed = profile ? Boolean(profile.auto_index) : false;
          summary.vector_embed_allowed = allowVectorEmbed;
          stage = "reconcile";
          const r = await reconcileCatalog(env, { maxDocuments: 50, allowVectorEmbed });
          summary.reconcile = { scanned: r.scanned, indexed: r.indexed, deleted: r.deleted, completed_pass: r.completed_pass };
          stage = "promote";
          const p = await promoteAcceptedVectors(env, 20);
          summary.vectors = { checked: p.checked, promoted: p.promoted };
          stage = "jobs";
          await stepIndexJobs(env, { maxItems: 5 });
        } catch {
          summary.status = stage === "outbox" ? "failed" : "partial";
          summary.error_code = `${stage}_failed`;
          console.warn("scheduled_auto_index_failed");
        }
        await finishCronRun(env, runId, startedAt, summary);
      })(),
    );
  },
};
