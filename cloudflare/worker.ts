/**
 * SARN — Cloudflare Worker
 *
 * รวมความสามารถหลักไว้ใน Worker เดียว:
 *   1. เสิร์ฟ static export ของ Next.js จาก binding `ASSETS`
 *   2. Shared Wiki Memory API บน R2 (`WIKI_BUCKET`) พร้อม optimistic locking ด้วย etag
 *   3. Agent-to-Agent (A2A) Communication ผ่าน wiki/agents และ wiki/inbox
 *   4. Dual Auth: Agent Bearer Token (`AGENT_API_KEY`) หรือ Google OAuth session cookie
 *
 * หมายเหตุความปลอดภัย:
 *   - ค่า SESSION_SECRET ใช้ลงนาม HMAC ของ cookie ไม่ถูกส่งกลับเป็นค่า cookie โดยตรง
 *   - ค่า AGENT_API_KEY ตรวจด้วย timing-safe comparison
 *   - ถ้าไม่ได้ตั้งค่า secret ใดเลย ระบบจะปฏิเสธคำขอ เว้นแต่เปิด DEV_ALLOW_ANONYMOUS=true
 */

interface Fetcher {
  fetch(request: Request): Promise<Response>;
}

interface R2ObjectBody {
  text(): Promise<string>;
  etag: string;
  httpEtag?: string;
}

interface R2Object {
  etag: string;
  httpEtag?: string;
}

interface R2Bucket {
  get(key: string): Promise<R2ObjectBody | null>;
  put(key: string, value: string): Promise<R2Object | null>;
  delete(key: string): Promise<void>;
  list(options?: { prefix?: string; limit?: number }): Promise<{
    objects: Array<{ key: string; size: number; uploaded: Date }>;
  }>;
}

interface Env {
  ASSETS: Fetcher;
  WIKI_BUCKET?: R2Bucket;
  WIKI_PREFIX?: string;
  AUTH_MODE?: string;
  SESSION_SECRET?: string;
  AGENT_API_KEY?: string;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  ALLOWED_GOOGLE_EMAILS?: string;
  ALLOWED_ORIGINS?: string;
  DEV_ALLOW_ANONYMOUS?: string;
}

type Role = "agent" | "human";

type AuthResult =
  | { authorized: true; actorId: string; role: Role }
  | { authorized: false; status: number; error: string; message: string };

type SessionPayload = {
  sub?: string;
  email?: string;
  role: Role;
  exp: number;
};

type OAuthFlowPayload = {
  state: string;
  verifier: string;
  next?: string;
  exp: number;
};

const SESSION_COOKIE = "sarn_session";
const OAUTH_COOKIE = "sarn_oauth";
const SESSION_TTL_SECONDS = 60 * 60 * 8;
const AGENT_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/;
const PATH_SEGMENT_RE = /^[a-zA-Z0-9._-]+$/;
const MAX_WIKI_CONTENT_CHARS = 1_500_000;
const MAX_RAW_CONTENT_CHARS = 4_000_000;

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

function corsHeaders(request: Request, env: Env): Record<string, string> {
  const origin = request.headers.get("Origin");
  if (!origin) return {};
  const ownOrigin = new URL(request.url).origin;
  const allowed = listEnv(env.ALLOWED_ORIGINS);
  if (origin === ownOrigin || allowed.includes(origin)) {
    return {
      "access-control-allow-origin": origin,
      "access-control-allow-credentials": "true",
      "access-control-allow-methods": "GET, POST, PUT, DELETE, OPTIONS",
      "access-control-allow-headers": "Content-Type, Authorization, X-Sarn-Agent-Id, If-Match",
      "access-control-max-age": "86400",
      vary: "Origin",
    };
  }
  return {};
}

function apiJson(
  request: Request,
  env: Env,
  data: unknown,
  status = 200,
  extraHeaders: Record<string, string> = {},
): Response {
  return json(data, status, { ...corsHeaders(request, env), ...extraHeaders });
}

function listEnv(value: string | undefined): string[] {
  return (value || "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

function timingSafeEqual(a: string, b: string): boolean {
  const left = new TextEncoder().encode(a);
  const right = new TextEncoder().encode(b);
  if (left.length !== right.length) return false;
  let diff = 0;
  for (let i = 0; i < left.length; i++) diff |= left[i] ^ right[i];
  return diff === 0;
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function fromBase64Url(value: string): Uint8Array {
  const padded = value.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (value.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

async function hmacSign(value: string, secret: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(value));
  return toBase64Url(new Uint8Array(signature));
}

async function signToken(payload: object, secret: string): Promise<string> {
  const body = toBase64Url(new TextEncoder().encode(JSON.stringify(payload)));
  const signature = await hmacSign(body, secret);
  return `${body}.${signature}`;
}

async function verifyToken<T extends { exp: number }>(token: string, secret: string): Promise<T | null> {
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [body, signature] = parts;
  const expected = await hmacSign(body, secret);
  if (!timingSafeEqual(signature, expected)) return null;
  try {
    const payload = JSON.parse(new TextDecoder().decode(fromBase64Url(body))) as T;
    if (typeof payload.exp !== "number" || payload.exp < Date.now()) return null;
    return payload;
  } catch {
    return null;
  }
}

async function sha256Base64Url(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return toBase64Url(new Uint8Array(digest));
}

function randomToken(bytes = 32): string {
  const buffer = new Uint8Array(bytes);
  crypto.getRandomValues(buffer);
  return toBase64Url(buffer);
}

function getCookie(request: Request, name: string): string | null {
  const header = request.headers.get("Cookie") || "";
  for (const part of header.split(";")) {
    const index = part.indexOf("=");
    if (index === -1) continue;
    const key = part.slice(0, index).trim();
    if (key !== name) continue;
    try {
      return decodeURIComponent(part.slice(index + 1).trim());
    } catch {
      return null;
    }
  }
  return null;
}

function buildCookie(name: string, value: string, maxAge: number): string {
  return `${name}=${encodeURIComponent(value)}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`;
}

function clearCookie(name: string): string {
  return `${name}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`;
}

function parseAgentId(value: string | null | undefined): string | null {
  if (!value) return null;
  const trimmed = value.trim();
  return AGENT_ID_RE.test(trimmed) ? trimmed : null;
}

function sanitizeWikiPath(raw: string): string | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    return null;
  }
  if (!decoded || decoded.length > 200) return null;
  if (decoded.startsWith("/") || decoded.endsWith("/")) return null;
  if (decoded.includes("\\") || decoded.includes("\0")) return null;
  const segments = decoded.split("/");
  if (segments.some((segment) => !segment || segment === "." || segment === ".." || !PATH_SEGMENT_RE.test(segment))) {
    return null;
  }
  if (!decoded.toLowerCase().endsWith(".md")) return null;
  // log.md is append-only and managed by the Worker.
  if (decoded === "log.md" || decoded === "AGENTS.md") return null;
  return decoded;
}

function sanitizeRawFilename(raw: string): string | null {
  if (typeof raw !== "string") return null;
  const cleaned = raw.trim().replace(/[^a-zA-Z0-9._-]/g, "-").replace(/^\.+/, "").slice(0, 120);
  if (!cleaned || cleaned === "." || cleaned === ".." || cleaned.includes("..")) return null;
  return cleaned;
}

function normalizeEtag(value: string | null): string | null {
  if (!value) return null;
  const trimmed = value.trim().replace(/^W\//, "");
  if (trimmed === "*") return "*";
  return trimmed.replace(/^"|"$/g, "");
}

function normalizePrefix(env: Env): string {
  const raw = (env.WIKI_PREFIX || "wiki/").trim().replace(/^\/+/, "");
  if (!raw) return "wiki/";
  return raw.endsWith("/") ? raw : `${raw}/`;
}

function safeLogText(value: string, max = 500): string {
  return String(value).replace(/[\r\n]+/g, " ").replace(/`/g, "'").slice(0, max);
}

async function readJsonBody<T>(request: Request): Promise<{ ok: true; data: T } | { ok: false; response: Response }> {
  try {
    const data = (await request.json()) as T;
    if (!data || typeof data !== "object") {
      return { ok: false, response: json({ error: "invalid_body", message: "Request body must be a JSON object" }, 400) };
    }
    return { ok: true, data };
  } catch {
    return { ok: false, response: json({ error: "invalid_json", message: "Request body is not valid JSON" }, 400) };
  }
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

async function verifyAccess(request: Request, env: Env): Promise<AuthResult> {
  const authHeader = request.headers.get("Authorization");

  if (authHeader?.startsWith("Bearer ")) {
    const token = authHeader.slice(7).trim();
    if (!env.AGENT_API_KEY || !timingSafeEqual(token, env.AGENT_API_KEY)) {
      return { authorized: false, status: 401, error: "unauthorized", message: "Invalid or missing Authorization Bearer token" };
    }
    const agentId = parseAgentId(request.headers.get("X-Sarn-Agent-Id"));
    if (!agentId) {
      return {
        authorized: false,
        status: 400,
        error: "invalid_agent_id",
        message: "X-Sarn-Agent-Id must match ^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$",
      };
    }
    return { authorized: true, actorId: agentId, role: "agent" };
  }

  const sessionCookie = getCookie(request, SESSION_COOKIE);
  if (sessionCookie && env.SESSION_SECRET) {
    const payload = await verifyToken<SessionPayload>(sessionCookie, env.SESSION_SECRET);
    if (payload && payload.role === "human" && payload.email) {
      return { authorized: true, actorId: payload.email, role: "human" };
    }
  }

  if (!env.AGENT_API_KEY && !env.SESSION_SECRET && env.DEV_ALLOW_ANONYMOUS === "true") {
    const agentId = parseAgentId(request.headers.get("X-Sarn-Agent-Id")) || "dev-agent";
    return { authorized: true, actorId: agentId, role: "agent" };
  }

  if (!env.AGENT_API_KEY && !env.SESSION_SECRET) {
    return {
      authorized: false,
      status: 503,
      error: "auth_not_configured",
      message: "Set AGENT_API_KEY and/or SESSION_SECRET before enabling the SARN API",
    };
  }

  return { authorized: false, status: 401, error: "unauthorized", message: "Valid Bearer token or SARN session is required" };
}

function safeNextPath(value: string | null): string {
  if (!value || !value.startsWith("/") || value.startsWith("//")) return "/";
  return value;
}

async function handleGoogleLogin(request: Request, env: Env, url: URL): Promise<Response> {
  if (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET || !env.SESSION_SECRET) {
    return json({ error: "oauth_not_configured", message: "GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET and SESSION_SECRET are required" }, 503);
  }
  const state = randomToken(24);
  const verifier = randomToken(48);
  const challenge = await sha256Base64Url(verifier);
  const flow: OAuthFlowPayload = {
    state,
    verifier,
    next: safeNextPath(url.searchParams.get("next")),
    exp: Date.now() + 10 * 60 * 1000,
  };
  const flowToken = await signToken(flow, env.SESSION_SECRET);
  const redirectUri = `${url.origin}/api/auth/google/callback`;
  const authUrl = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  authUrl.searchParams.set("client_id", env.GOOGLE_CLIENT_ID);
  authUrl.searchParams.set("redirect_uri", redirectUri);
  authUrl.searchParams.set("response_type", "code");
  authUrl.searchParams.set("scope", "openid email profile");
  authUrl.searchParams.set("state", state);
  authUrl.searchParams.set("code_challenge", challenge);
  authUrl.searchParams.set("code_challenge_method", "S256");
  authUrl.searchParams.set("access_type", "online");
  authUrl.searchParams.set("prompt", "select_account");
  return new Response(null, {
    status: 302,
    headers: baseHeaders({
      location: authUrl.toString(),
      "set-cookie": buildCookie(OAUTH_COOKIE, flowToken, 600),
    }),
  });
}

async function handleGoogleCallback(request: Request, env: Env, url: URL): Promise<Response> {
  if (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET || !env.SESSION_SECRET) {
    return json({ error: "oauth_not_configured", message: "Google OAuth is not configured" }, 503);
  }
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  if (url.searchParams.get("error")) {
    return json({ error: "oauth_denied", message: url.searchParams.get("error") }, 400);
  }
  if (!code || !state) {
    return json({ error: "invalid_callback", message: "Missing code or state" }, 400);
  }
  const flowCookie = getCookie(request, OAUTH_COOKIE);
  if (!flowCookie) {
    return json({ error: "oauth_state_missing", message: "OAuth flow cookie is missing or expired" }, 400);
  }
  const flow = await verifyToken<OAuthFlowPayload>(flowCookie, env.SESSION_SECRET);
  if (!flow || !timingSafeEqual(flow.state, state)) {
    return json({ error: "oauth_state_mismatch", message: "OAuth state does not match" }, 400);
  }

  const tokenResponse = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      code,
      client_id: env.GOOGLE_CLIENT_ID,
      client_secret: env.GOOGLE_CLIENT_SECRET,
      redirect_uri: `${url.origin}/api/auth/google/callback`,
      grant_type: "authorization_code",
      code_verifier: flow.verifier,
    }),
  });
  if (!tokenResponse.ok) {
    return json({ error: "oauth_token_exchange_failed", status: tokenResponse.status }, 502);
  }
  const tokens = (await tokenResponse.json()) as { id_token?: string };
  if (!tokens.id_token) {
    return json({ error: "oauth_missing_id_token" }, 502);
  }

  const infoResponse = await fetch(`https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(tokens.id_token)}`);
  if (!infoResponse.ok) {
    return json({ error: "oauth_invalid_id_token" }, 401);
  }
  const info = (await infoResponse.json()) as {
    aud?: string;
    sub?: string;
    email?: string;
    email_verified?: string | boolean;
  };
  if (info.aud !== env.GOOGLE_CLIENT_ID || !info.email) {
    return json({ error: "oauth_invalid_audience" }, 401);
  }
  if (info.email_verified !== true && info.email_verified !== "true") {
    return json({ error: "email_not_verified", message: "Google account email is not verified" }, 403);
  }
  const allowedEmails = listEnv(env.ALLOWED_GOOGLE_EMAILS).map((email) => email.toLowerCase());
  if (allowedEmails.length === 0 || !allowedEmails.includes(info.email.toLowerCase())) {
    return json({ error: "email_not_allowed", message: "This Google account is not on ALLOWED_GOOGLE_EMAILS" }, 403);
  }

  const session: SessionPayload = {
    sub: info.sub,
    email: info.email,
    role: "human",
    exp: Date.now() + SESSION_TTL_SECONDS * 1000,
  };
  const sessionToken = await signToken(session, env.SESSION_SECRET);
  const headers = new Headers(baseHeaders({
    location: flow.next || "/",
  }));
  headers.append("set-cookie", buildCookie(SESSION_COOKIE, sessionToken, SESSION_TTL_SECONDS));
  headers.append("set-cookie", clearCookie(OAUTH_COOKIE));
  return new Response(null, { status: 302, headers });
}

async function handleApi(request: Request, env: Env, url: URL): Promise<Response> {
  const prefix = normalizePrefix(env);
  const cors = corsHeaders(request, env);

  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: baseHeaders(cors) });
  }

  // OAuth endpoints
  if (url.pathname === "/api/auth/google" && request.method === "GET") {
    return handleGoogleLogin(request, env, url);
  }
  if (url.pathname === "/api/auth/google/callback" && request.method === "GET") {
    return handleGoogleCallback(request, env, url);
  }
  if (url.pathname === "/api/auth/logout" && request.method === "POST") {
    return apiJson(request, env, { ok: true }, 200, { "set-cookie": clearCookie(SESSION_COOKIE) });
  }

  if (url.pathname === "/api/health" && request.method === "GET") {
    return apiJson(request, env, {
      ok: true,
      service: "sarn-memory",
      auth: env.AUTH_MODE ?? "dual-auth",
      auth_configured: Boolean(env.AGENT_API_KEY || env.SESSION_SECRET),
      google_oauth_configured: Boolean(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET && env.SESSION_SECRET),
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

  const auth = await verifyAccess(request, env);
  if (!auth.authorized) {
    return apiJson(request, env, { error: auth.error, message: auth.message }, auth.status);
  }
  const bucket = env.WIKI_BUCKET;
  const actorId = auth.actorId;

  if (url.pathname === "/api/auth/me" && request.method === "GET") {
    return apiJson(request, env, { ok: true, actor: { id: auth.actorId, role: auth.role } });
  }

  // --- Shared Wiki Memory ---

  if (url.pathname === "/api/wiki/index" && request.method === "GET") {
    const indexObj = await bucket.get(`${prefix}index.md`);
    const queryAgent = url.searchParams.get("agent_id");
    const inboxAgent = auth.role === "agent" ? auth.actorId : queryAgent ? parseAgentId(queryAgent) : null;
    const inboxObj = inboxAgent ? await bucket.get(`${prefix}inbox/${inboxAgent}.md`) : null;
    return apiJson(request, env, {
      agent_id: inboxAgent,
      index_etag: indexObj?.etag ?? null,
      index_markdown: indexObj ? await indexObj.text() : "# Index\n(ยังไม่มีข้อมูล)",
      has_inbox_messages: Boolean(inboxObj),
      inbox_preview: inboxObj ? (await inboxObj.text()).slice(0, 500) : null,
    });
  }

  if (url.pathname.startsWith("/api/wiki/")) {
    const subPath = sanitizeWikiPath(url.pathname.slice("/api/wiki/".length));
    if (!subPath) {
      return apiJson(request, env, { error: "invalid_path", message: "Wiki path must be a safe relative .md path" }, 400);
    }
    const r2Key = `${prefix}${subPath}`;

    if (request.method === "GET") {
      const obj = await bucket.get(r2Key);
      if (!obj) return apiJson(request, env, { error: "not_found", key: r2Key }, 404);
      return apiJson(request, env, { key: r2Key, etag: obj.etag, content: await obj.text() });
    }

    if (request.method === "PUT") {
      const parsed = await readJsonBody<{ content?: unknown; summary?: unknown }>(request);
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
      await appendWikiLog(bucket, prefix, actorId, "WRITE_WIKI", subPath, summary);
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
    }>(request);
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
    const rawKey = `raw/${cleanName}`;
    await bucket.put(rawKey, parsed.data.content);
    await appendWikiLog(bucket, prefix, actorId, "INGEST_RAW", rawKey, note || "Ingested new raw source");

    let assignedTo: string | null = null;
    if (parsed.data.assign_to_agent !== undefined && parsed.data.assign_to_agent !== null && parsed.data.assign_to_agent !== "") {
      assignedTo = typeof parsed.data.assign_to_agent === "string" ? parseAgentId(parsed.data.assign_to_agent) : null;
      if (!assignedTo) {
        return apiJson(request, env, { error: "invalid_agent_id", message: "assign_to_agent is not a valid agent id" }, 400);
      }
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
    }>(request);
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
      ? parsed.data.capabilities.filter((item): item is string => typeof item === "string").map((item) => item.slice(0, 80)).slice(0, 32)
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
    }>(request);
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
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    try {
      if (url.pathname === "/api" || url.pathname.startsWith("/api/")) {
        return await handleApi(request, env, url);
      }
      return await env.ASSETS.fetch(request);
    } catch (error) {
      console.error("Unhandled SARN worker error", error);
      return apiJson(request, env, { error: "internal_error", message: "Unexpected server error" }, 500);
    }
  },
};
