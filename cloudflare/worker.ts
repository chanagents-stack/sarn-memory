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
import { randomToken } from "./security/crypto-totp";
import { overloaded, shouldLimit, type RateContext } from "./middleware/rate-observe";
import { readBoundedJson, BodyTooLarge } from "./middleware/body";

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
    description: "Create or update a wiki Markdown page with optional optimistic locking.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string" },
        content: { type: "string" },
        summary: { type: "string" },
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

function normalizeEtag(value: string | null): string | null {
  if (!value) return null;
  const trimmed = value.trim().replace(/^W\//, "");
  if (trimmed === "*") return "*";
  return trimmed.replace(/^"|"$/g, "");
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

async function callMcpTool(
  request: Request,
  env: Env,
  ctx: RateContext,
  name: string,
  args: Record<string, unknown>,
): Promise<unknown> {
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
      if (typeof args.if_match === "string") headers.set("if-match", args.if_match);
      break;
    }
    case "wiki_index": {
      apiUrl.pathname = "/api/wiki/index";
      if (typeof args.agent_id === "string") apiUrl.searchParams.set("agent_id", args.agent_id);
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
  const response = await handleApi(apiRequest, env, apiUrl, ctx);
  let data: unknown;
  try {
    data = await response.json();
  } catch {
    data = { error: "invalid_api_response" };
  }
  return {
    content: [{ type: "text", text: JSON.stringify(data) }],
    ...(response.ok ? {} : { isError: true }),
  };
}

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

  const accept = request.headers.get("Accept") || "";
  const accepted = accept.split(",").map((item) => item.trim().split(";")[0].toLowerCase());
  if (!accepted.includes("application/json") || !accepted.includes("text/event-stream")) {
    return mcpJson(request, env, { error: "not_acceptable" }, 406);
  }
  const contentType = request.headers.get("Content-Type")?.split(";")[0].trim().toLowerCase();
  if (contentType !== "application/json") {
    return mcpJson(request, env, { error: "unsupported_media_type" }, 415);
  }

  let payload: unknown;
  try {
    payload = await readBoundedJson(request, 64 * 1024);
  } catch (error) {
    if (error instanceof BodyTooLarge) {
      return mcpJson(request, env, rpcError(null, -32600, "Request too large"), 413);
    }
    return mcpJson(request, env, rpcError(null, -32700, "Parse error"), 400);
  }

  const messages = Array.isArray(payload) ? payload : [payload];
  const listing = messages.find((message) => isRecord(message) && message.method === "tools/list");
  let listedScope: string | undefined;
  if (isRecord(listing)) {
    const auth = await authenticateRequest(request, env);
    if (!auth.ok) return mcpJson(request, env, rpcError(typeof listing.id === "string" || typeof listing.id === "number" ? listing.id : null, -32001, "Authentication required", { error: auth.error, message: auth.message }), auth.status);
    listedScope = auth.scope;
  }
  const server = new McpServer({ name: "sarn-memory", version: "1.0.0" });
  for (const tool of MCP_TOOLS) {
    if (listedScope) {
      const allowed = listedScope === "ingest" ? ["memory_ingest"] :
        listedScope === "edit" ? ["wiki_read","wiki_index","wiki_write"] : ["wiki_read","wiki_index"];
      if (!allowed.includes(tool.name)) continue;
    }
    const schema = tool.inputSchema as unknown as { properties: Record<string, { type: string; enum?: string[]; description?: string; items?: { type: string } }>; required?: string[] };
    const shape: Record<string, z.ZodType> = {};
    for (const [name, spec] of Object.entries(schema.properties)) {
      const field = spec.enum ? z.enum(spec.enum) : spec.type === "string" ? z.string() : spec.type === "array" && spec.items?.type === "string" ? z.array(z.string()) : null;
      if (!field) throw new Error("Unsupported MCP schema type");
      const described = spec.description ? field.describe(spec.description) : field;
      shape[name] = schema.required?.includes(name) ? described : described.optional();
    }
    server.registerTool(tool.name, { description: tool.description, inputSchema: z.strictObject(shape) }, async (args) => await callMcpTool(request, env, ctx, tool.name, args) as { content: { type: "text"; text: string }[]; isError?: boolean });
  }
  const handler = createMcpHandler(() => server, { legacy: "stateless", maxRequestBodySize: 64 * 1024 });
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
  const existing = await bucket.get(logKey);
  const currentText = existing ? await existing.text() : "# SARN Activity Log\n\n";
  const timestamp = new Date().toISOString();
  const entry = `- **${timestamp}** | \`${safeLogText(actorId, 80)}\` | **${safeLogText(action, 80)}** → [[${safeLogText(target, 160)}]] — ${safeLogText(summary)}\n`;
  await bucket.put(logKey, currentText + entry);
}

async function appendInboxTask(
  bucket: R2Bucket,
  prefix: string,
  targetAgent: string,
  block: string,
): Promise<void> {
  const inboxKey = `${prefix}inbox/${targetAgent}.md`;
  const existing = await bucket.get(inboxKey);
  const current = existing ? await existing.text() : `# Inbox: ${targetAgent}\n\n`;
  const separator = current.endsWith("\n") ? "" : "\n";
  await bucket.put(inboxKey, current + separator + block);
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

async function handleApi(request: Request, env: Env, url: URL, ctx: RateContext): Promise<Response> {
  const prefix = normalizePrefix(env);

  if (request.method === "OPTIONS") {
    return new Response(null, {
      status: 204,
      headers: baseHeaders(buildCorsHeaders(request, env)),
    });
  }

  // OAuth / 2FA / session routes
  const authRouteResponse = await handleAuthRoutes(request, env, url);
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
  if (auth.role === "agent" && !auth.scope) return apiJson(request, env, { error: "scope_forbidden" }, 403);
  if (auth.scope) {
    const wiki = url.pathname.startsWith("/api/wiki/");
    const permitted = auth.scope === "ingest"
      ? url.pathname === "/api/memory/ingest" && request.method === "POST"
      : wiki && (request.method === "GET" || (auth.scope === "edit" && request.method === "PUT"));
    if (!permitted) return apiJson(request, env, { error: "scope_forbidden" }, 403);
  }
  const operation = request.method === "GET" ? "read" : "write";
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
      const file = await graphFile(bucket, prefix, admin, slug);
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
    return apiJson(request, env, await wikiGraph(bucket, prefix, admin));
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

  if (url.pathname.startsWith("/api/wiki/")) {
    const r2Key = sanitizeStorageKey(prefix, url.pathname.slice("/api/wiki/".length));
    if (!r2Key) {
      return apiJson(request, env, { error: "invalid_path", message: "Wiki path must be a safe relative .md path" }, 400);
    }
    const relativePath = r2Key.slice(prefix.length);
    if (auth.role === "agent" && (/^(?:inbox|agents|raw)\//i.test(relativePath) ||
        /^(?:AGENTS|log)\.md$/i.test(relativePath) ||
        relativePath.split("/").some(part => /^[._]/.test(part)))) {
      return apiJson(request, env, { error: "forbidden" }, 403);
    }

    if (request.method === "GET") {
      const obj = await bucket.get(r2Key);
      if (!obj) return apiJson(request, env, { error: "not_found", key: r2Key }, 404);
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
      const ifMatch = normalizeEtag(request.headers.get("If-Match"));
      if (ifMatch) {
        const current = await bucket.get(r2Key);
        if (!current) {
          return apiJson(request, env, { error: "precondition_failed", message: "Page does not exist for If-Match update" }, 412);
        }
        if (ifMatch !== "*" && normalizeEtag(current.etag) !== ifMatch) {
          return apiJson(request, env, { error: "conflict", message: "File was modified by another agent", current_etag: current.etag }, 409);
        }
      }
      const saved = await bucket.put(r2Key, parsed.data.content);
      const summary = typeof parsed.data.summary === "string" ? parsed.data.summary : "Updated wiki page";
      await appendWikiLog(bucket, prefix, actorId, "WRITE_WIKI", relativePath, summary);
      return apiJson(request, env, {
        ok: true,
        key: r2Key,
        etag: saved?.etag ?? null,
        updated_by: actorId,
      });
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
    await bucket.put(rawKey, parsed.data.content);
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
    await bucket.put(agentKey, agentMarkdown);
    const existingInbox = await bucket.get(`${prefix}inbox/${targetId}.md`);
    if (!existingInbox) await bucket.put(`${prefix}inbox/${targetId}.md`, `# Inbox: ${targetId}\n\n`);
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
        const scope = url.pathname.startsWith("/api/auth/") ? "auth" : "api";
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
};
