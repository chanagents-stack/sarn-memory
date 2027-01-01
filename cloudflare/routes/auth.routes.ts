/**
 * SARN — authentication routes
 *
 * Google OAuth 2.0 (Authorization Code + PKCE), HMAC-signed HttpOnly session
 * cookies, and RFC 6238 TOTP 2FA. No third-party runtime dependencies.
 */

import type { AuthResult, Env, OAuthFlowPayload, SessionPayload } from "../types";
import { buildCorsHeaders, listEnv, parseAgentId } from "../middleware/path-guard";
import {
  randomToken,
  sha256Base64Url,
  signToken,
  timingSafeEqual,
  verifyToken,
  verifyTotp,
} from "../security/crypto-totp";

import { accountTotp, consumeStep, factorId, maxAttempts, reserveAttempt, revoke, revoked, sessionId } from "../security/auth-state";
import { overloaded } from "../middleware/rate-observe";
import { managedAuth, manageKeys } from "./keys.routes";
import { handleEmbeddingAdmin } from "./embedding-admin.routes";
import { handleConsoleAdmin } from "./console.routes";
import { handleIndexAdmin } from "./index-admin.routes";
import { handleWikiAdmin } from "./wiki-admin.routes";
import { handleSystemAdmin } from "./system-admin.routes";
import { readBoundedJson, BodyTooLarge } from "../middleware/body";

const SESSION_COOKIE = "sarn_session";
const OAUTH_COOKIE = "sarn_oauth";
const SESSION_TTL_SECONDS = 60 * 60 * 8;
const PENDING_2FA_TTL_SECONDS = 10 * 60;
const OAUTH_FLOW_TTL_SECONDS = 10 * 60;
const TOTP_PERIOD_SECONDS = 30;
const TOTP_DIGITS = 6;
const TOTP_WINDOW_STEPS = 1;

function baseHeaders(extra: Record<string, string> = {}): Record<string, string> {
  return {
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer",
    ...extra,
  };
}

function jsonFor(
  request: Request,
  env: Env,
  data: unknown,
  status = 200,
  extraHeaders: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(data, null, 2), {
    status,
    headers: baseHeaders({
      "content-type": "application/json; charset=utf-8",
      ...buildCorsHeaders(request, env),
      ...extraHeaders,
    }),
  });
}

function methodNotAllowed(request: Request, env: Env, allow: string): Response {
  return jsonFor(
    request,
    env,
    { error: "method_not_allowed", message: `Use ${allow} for this endpoint` },
    405,
    { allow },
  );
}

function isSecureRequest(request: Request): boolean {
  return new URL(request.url).protocol === "https:";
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

function buildCookie(name: string, value: string, maxAgeSeconds: number, secure: boolean): string {
  const flags = `Path=/; HttpOnly; SameSite=Lax;${secure ? " Secure;" : ""}`;
  return `${name}=${encodeURIComponent(value)}; ${flags} Max-Age=${maxAgeSeconds}`;
}

function clearCookie(name: string, secure: boolean): string {
  const flags = `Path=/; HttpOnly; SameSite=Lax;${secure ? " Secure;" : ""}`;
  return `${name}=; ${flags} Max-Age=0`;
}

function safeNextPath(value: string | null | undefined): string {
  if (!value || !value.startsWith("/") || value.startsWith("//")) return "/";
  if (value.includes("\\") || /[\u0000-\u001f]/.test(value)) return "/";
  return value;
}

function allowedEmails(env: Env): string[] {
  return Array.from(
    new Set(
      [...listEnv(env.ALLOWED_EMAILS), ...listEnv(env.ALLOWED_GOOGLE_EMAILS)].map((email) =>
        email.toLowerCase(),
      ),
    ),
  );
}

function googleRedirectUri(env: Env, url: URL): string | null {
  const configured = env.GOOGLE_REDIRECT_URI?.trim();
  if (!configured) return `${url.origin}/api/auth/google/callback`;
  try {
    const parsed = new URL(configured);
    const isLocalHttp =
      parsed.protocol === "http:" &&
      (parsed.hostname === "localhost" ||
        parsed.hostname === "127.0.0.1" ||
        parsed.hostname === "[::1]");
    if (parsed.protocol === "https:" || isLocalHttp) return configured;
  } catch {
    // Invalid values fail closed below.
  }
  return null;
}

function oauthError(
  request: Request,
  env: Env,
  code: string,
  message: string,
  status: number,
): Response {
  const accept = request.headers.get("Accept") || "";
  if (accept.includes("text/html")) {
    const target = new URL("/connect/", new URL(request.url).origin);
    target.searchParams.set("auth", "error");
    target.searchParams.set("reason", code);
    return new Response(null, {
      status: 302,
      headers: baseHeaders({ location: target.toString() }),
    });
  }
  return jsonFor(request, env, { error: code, message }, status);
}

function agentKey(env: Env, id: string) {
  if (!env.AGENT_KEYS_JSON || id === "broadcast") return;
  try {
    const keys = JSON.parse(env.AGENT_KEYS_JSON);
    if (!keys || typeof keys !== "object" || Array.isArray(keys)) return;
    const seen = new Set<string>();
    let found: { key: string; scope: "read" | "edit" | "ingest" } | undefined;
    for (const [name, value] of Object.entries(keys)) {
      const item = typeof value === "string" ? {key:value,scope:"read"} : value;
      if (!item || typeof item !== "object" || !("key" in item) || !("scope" in item)) return;
      const {key, scope} = item;
      if (parseAgentId(name) !== name || name === "broadcast" || typeof key !== "string" ||
          key.length < 32 || key.length > 8192 || /\s/.test(key) || seen.has(key) ||
          key.startsWith("sarn_v1_") || key === env.AGENT_API_KEY ||
          (scope !== "read" && scope !== "edit" && scope !== "ingest")) return;
      seen.add(key);
      if (id === name) found = {key, scope};
    }
    return found;
  } catch { return; }
}

async function verifyAgentAuth(request: Request, env: Env): Promise<AuthResult | null> {
  const header = request.headers.get("Authorization");
  if (header === null) return null;
  const denied: AuthResult = { ok:false, status:401, error:"unauthorized", message:"Agent access denied", actor:"",role:"none" };
  if (!header.startsWith("Bearer ")) return denied;
  const token = header.slice(7).trim();
  if (!token || token.length > 8192 || (env.AGENT_API_KEY && timingSafeEqual(token,env.AGENT_API_KEY))) return denied;
  if (token.startsWith("sarn_v1_")) return managedAuth(request, env, token);
  const agentId = parseAgentId(request.headers.get("X-Sarn-Agent-Id"));
  if (!agentId) return denied;
  const expected = agentKey(env,agentId);
  if (!expected || !timingSafeEqual(token,expected.key)) return denied;
  return { ok:true, actor:agentId, role:"agent", scope:expected.scope };
}

async function readSession(request: Request, env: Env): Promise<SessionPayload | null> {
  if (!env.SESSION_SECRET) return null;
  const raw = getCookie(request, SESSION_COOKIE);
  if (!raw) return null;
  const payload = await verifyToken<SessionPayload>(raw, env.SESSION_SECRET);
  if (!payload || typeof payload.sub !== "string" || !payload.sub) return null;
  if (!allowedEmails(env).includes(payload.sub.toLowerCase())) return null;
  if (typeof payload.mfa_verified !== "boolean" || !payload.google_sub) return null;
  if (payload.mfa_verified && (!payload.totp_at || payload.totp_at > Date.now())) return null;
  const seed = accountTotp(env, payload.sub);
  if (!seed) return null;
  if (payload.factor) {
    if (payload.factor !== await factorId(seed, env)) return null;
  } else if (env.TOTP_SECRETS_JSON !== undefined || !payload.mfa_verified) {
    // Only existing sessions verified with the pinned single-account seed migrate.
    return null;
  }
  if (await revoked(payload, env)) return null;
  return payload;
}

async function handleGoogleLogin(request: Request, env: Env, url: URL): Promise<Response> {
  if (await overloaded(env, "login")) {
    return jsonFor(request, env, { error: "rate_limited" }, 429, { "retry-after": "10" });
  }
  const clientId = env.GOOGLE_CLIENT_ID?.trim();
  const clientSecret = env.GOOGLE_CLIENT_SECRET?.trim();
  if (!clientId || !clientSecret || !env.SESSION_SECRET) {
    return jsonFor(
      request,
      env,
      {
        error: "oauth_not_configured",
        message: "GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET and SESSION_SECRET are required",
      },
      503,
    );
  }
  if (!env.KEY_DB || !allowedEmails(env).some(email => accountTotp(env, email))) {
    return jsonFor(request, env, {error:"totp_misconfigured", message:"MFA is required"}, 503);
  }

  const redirectUri = googleRedirectUri(env, url);
  if (!redirectUri) {
    return jsonFor(
      request,
      env,
      {
        error: "oauth_redirect_uri_invalid",
        message: "GOOGLE_REDIRECT_URI must be an https URL, or http on localhost/127.0.0.1",
      },
      503,
    );
  }

  const state = randomToken(24);
  const verifier = randomToken(48);
  const challenge = await sha256Base64Url(verifier);
  const flow: OAuthFlowPayload = {
    state,
    verifier,
    next: safeNextPath(url.searchParams.get("next")),
    redirectUri,
    exp: Date.now() + OAUTH_FLOW_TTL_SECONDS * 1000,
  };
  const flowToken = await signToken(flow, env.SESSION_SECRET);

  const authUrl = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  authUrl.searchParams.set("client_id", clientId);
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
      "set-cookie": buildCookie(
        OAUTH_COOKIE,
        flowToken,
        OAUTH_FLOW_TTL_SECONDS,
        isSecureRequest(request),
      ),
    }),
  });
}

async function handleGoogleCallback(request: Request, env: Env, url: URL): Promise<Response> {
  const clientId = env.GOOGLE_CLIENT_ID?.trim();
  const clientSecret = env.GOOGLE_CLIENT_SECRET?.trim();
  if (!clientId || !clientSecret || !env.SESSION_SECRET) {
    return jsonFor(
      request,
      env,
      { error: "oauth_not_configured", message: "Google OAuth is not configured" },
      503,
    );
  }

  const providerError = url.searchParams.get("error");
  if (providerError) {
    return oauthError(request, env, "oauth_denied", providerError, 400);
  }
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  if (!code || !state) {
    return oauthError(request, env, "invalid_callback", "Missing code or state", 400);
  }

  const flowCookie = getCookie(request, OAUTH_COOKIE);
  if (!flowCookie) {
    return oauthError(request, env, "oauth_state_missing", "OAuth flow cookie is missing or expired", 400);
  }
  const flow = await verifyToken<OAuthFlowPayload>(flowCookie, env.SESSION_SECRET);
  if (
    !flow ||
    typeof flow.state !== "string" ||
    typeof flow.verifier !== "string" ||
    !timingSafeEqual(flow.state, state)
  ) {
    return oauthError(request, env, "oauth_state_mismatch", "OAuth state does not match", 400);
  }

  const redirectUri = flow.redirectUri || googleRedirectUri(env, url);
  if (!redirectUri) {
    return oauthError(
      request,
      env,
      "oauth_redirect_uri_invalid",
      "Google redirect URI is invalid",
      503,
    );
  }
  if (await overloaded(env, "callback")) {
    return jsonFor(request, env, { error: "rate_limited" }, 429, { "retry-after": "10" });
  }
  const tokenResponse = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      code,
      client_id: clientId,
      client_secret: clientSecret,
      redirect_uri: redirectUri,
      grant_type: "authorization_code",
      code_verifier: flow.verifier,
    }),
  });
  if (!tokenResponse.ok) {
    console.error("Google token exchange failed", tokenResponse.status);
    return oauthError(
      request,
      env,
      "oauth_token_exchange_failed",
      `Google token exchange failed (${tokenResponse.status})`,
      502,
    );
  }
  const tokens = (await tokenResponse.json()) as { id_token?: string };
  if (!tokens.id_token) {
    return oauthError(request, env, "oauth_missing_id_token", "Google did not return an ID token", 502);
  }

  const infoResponse = await fetch(
    `https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(tokens.id_token)}`,
  );
  if (!infoResponse.ok) {
    return oauthError(request, env, "oauth_invalid_id_token", "Google ID token is invalid", 401);
  }
  const info = (await infoResponse.json()) as {
    aud?: string;
    sub?: string;
    email?: string;
    email_verified?: string | boolean;
    iss?: string;
    exp?: string | number;
    name?: string;
    picture?: string;
  };
  if (info.aud !== clientId || !info.email || !info.sub) {
    return oauthError(request, env, "oauth_invalid_audience", "Google token audience does not match", 401);
  }
  if (
    info.iss !== "accounts.google.com" &&
    info.iss !== "https://accounts.google.com"
  ) {
    return oauthError(request, env, "oauth_invalid_issuer", "Google token issuer is invalid", 401);
  }
  const expiry = Number(info.exp);
  if (!Number.isFinite(expiry) || expiry <= 0) {
    return oauthError(request, env, "oauth_invalid_id_token", "Google ID token has no valid expiry", 401);
  }
  if (expiry * 1000 <= Date.now()) {
    return oauthError(request, env, "oauth_token_expired", "Google ID token has expired", 401);
  }
  if (info.email_verified !== true && info.email_verified !== "true") {
    return oauthError(request, env, "email_not_verified", "Google account email is not verified", 403);
  }

  const email = info.email.toLowerCase();
  const allowed = allowedEmails(env);
  if (allowed.length === 0 || !allowed.includes(email)) {
    return oauthError(
      request,
      env,
      "email_not_allowed",
      "This Google account is not on ALLOWED_EMAILS",
      403,
    );
  }

  const totpSecret = accountTotp(env, email);
  if (!totpSecret || !env.KEY_DB) {
    return oauthError(request, env, "totp_misconfigured", "Account MFA is required", 403);
  }
  const now = Date.now();
  const ttlSeconds = PENDING_2FA_TTL_SECONDS;
  const next = safeNextPath(flow.next || "/");
  const session: SessionPayload = {
    sub: email,
    google_sub: info.sub,
    name: typeof info.name === "string" ? info.name : undefined,
    picture: typeof info.picture === "string" ? info.picture : undefined,
    sid: randomToken(),
    factor: await factorId(totpSecret,env),
    mfa_verified: false,
    next,
    iat: now,
    exp: now + ttlSeconds * 1000,
  };
  const sessionToken = await signToken(session, env.SESSION_SECRET);
  const target = "/connect/?auth=2fa_required#auth";
  const headers = new Headers(baseHeaders({ location: target }));
  headers.append(
    "set-cookie",
    buildCookie(SESSION_COOKIE, sessionToken, ttlSeconds, isSecureRequest(request)),
  );
  headers.append("set-cookie", clearCookie(OAUTH_COOKIE, isSecureRequest(request)));
  return new Response(null, { status: 302, headers });
}

async function handleAuthMe(request: Request, env: Env): Promise<Response> {
  const agentAuth = await verifyAgentAuth(request, env);
  if (agentAuth) {
    if (!agentAuth.ok) {
      return jsonFor(
        request,
        env,
        { ok: false, authenticated: false, error: agentAuth.error, message: agentAuth.message },
        agentAuth.status,
      );
    }
    return jsonFor(request, env, {
      ok: true,
      authenticated: true,
      mfa_required: false,
      mfa_verified: true,
      actor: { id: agentAuth.actor, role: "agent" },
      scope: agentAuth.scope,
    });
  }

  const session = await readSession(request, env);
  if (!session) {
    return jsonFor(
      request,
      env,
      { ok: false, authenticated: false, error: "unauthorized", message: "Not signed in" },
      401,
    );
  }
  const mfaRequired = !session.mfa_verified;
  return jsonFor(request, env, {
    ok: true,
    authenticated: true,
    mfa_required: mfaRequired,
    expiresAt: session.exp,
    mfa_verified: !mfaRequired,
    actor: {
      id: session.sub,
      role: "human",
      name: session.name ?? null,
      picture: session.picture ?? null,
    },
    ...(mfaRequired ? {} : { redirect: safeNextPath(session.next || "/") }),
  });
}

async function handleTwoFactorVerify(request: Request, env: Env): Promise<Response> {
  if (!env.SESSION_SECRET) {
    return jsonFor(
      request,
      env,
      { error: "auth_not_configured", message: "SESSION_SECRET is required" },
      503,
    );
  }
  const session = await readSession(request, env);
  if (!session) {
    return jsonFor(
      request,
      env,
      { error: "mfa_session_required", message: "Sign in with Google before entering a 2FA code" },
      401,
    );
  }
  const stepUp = request.headers.get("X-Sarn-Step-Up") === "keys";
  if (stepUp && (!session.mfa_verified || !session.google_sub || !session.totp_at ||
      request.headers.get("Origin") !== new URL(request.url).origin ||
      !listEnv(env.KEY_ADMIN_EMAILS).some(a => a.toLowerCase() === session.sub.toLowerCase()))) {
    return jsonFor(request, env, { error: "admin_required" }, 403);
  }
  if (session.mfa_verified && !stepUp) {
    return jsonFor(request, env, {
      ok: true,
      mfa_verified: true,
      redirect: safeNextPath(session.next || "/"),
    });
  }

  const totpSecret = accountTotp(env, session.sub);
  if (!totpSecret) return jsonFor(request, env, {error:"totp_misconfigured"}, 403);

  if (await overloaded(env, "mfa")) {
    return jsonFor(request, env, { error: "rate_limited" }, 429, { "retry-after": "10" });
  }
  const email = session.sub.toLowerCase();
  const now = Date.now();
  const attempt = await reserveAttempt(env, email, now);
  if (attempt.retryAfter) {
    const retryAfter = attempt.retryAfter;
    return jsonFor(
      request,
      env,
      {
        error: "too_many_attempts",
        message: "Too many invalid codes. Try again later.",
        retry_after: retryAfter,
      },
      429,
      { "retry-after": String(retryAfter) },
    );
  }

  let body: unknown;
  try {
    body = await readBoundedJson(request, 4096);
  } catch (error) {
    if (error instanceof BodyTooLarge) {
      return jsonFor(request, env, { error: "body_too_large" }, 413);
    }
    return jsonFor(
      request,
      env,
      { error: "invalid_json", message: "Request body is not valid JSON" },
      400,
    );
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return jsonFor(
      request,
      env,
      { error: "invalid_body", message: "Request body must be a JSON object" },
      400,
    );
  }

  const rawCode = (body as { code?: unknown }).code;
  let code = "";
  if (typeof rawCode === "string") code = rawCode.trim();
  else if (typeof rawCode === "number" && Number.isFinite(rawCode)) {
    code = String(rawCode).padStart(TOTP_DIGITS, "0");
  }
  code = code.replace(/\s+/g, "");
  if (!new RegExp(`^\\d{${TOTP_DIGITS}}$`).test(code)) {
    return jsonFor(
      request,
      env,
      { error: "invalid_code", message: "Enter the 6-digit code from your authenticator app" },
      400,
    );
  }

  const result = await verifyTotp(totpSecret, code, {
    nowMs: now,
    period: TOTP_PERIOD_SECONDS,
    digits: TOTP_DIGITS,
    window: TOTP_WINDOW_STEPS,
  });
  if (!result.valid || typeof result.step !== "number") {
    const remaining = Math.max(0, maxAttempts - attempt.attempts);
    return jsonFor(
      request,
      env,
      {
        error: "invalid_totp",
        message: "Invalid or expired 6-digit code",
        attempts_remaining: remaining,
      },
      401,
    );
  }

  if (!await consumeStep(env, attempt.account, result.step)) {
    return jsonFor(
      request,
      env,
      { error: "totp_reused", message: "This code was already used. Wait for the next code." },
      401,
    );
  }
  if (!stepUp && !await revoke(session, env)) {
    return jsonFor(request, env, { error:"mfa_session_required" }, 401);
  }
  const fullSession: SessionPayload = {
    ...session,
    sid: stepUp ? await sessionId(session, env) : randomToken(),
    factor: await factorId(totpSecret, env),
    totp_at: now,
    mfa_verified: true,
    iat: stepUp ? session.iat : now,
    exp: stepUp ? session.exp : now + SESSION_TTL_SECONDS * 1000,
  };
  const token = await signToken(fullSession, env.SESSION_SECRET);
  return jsonFor(
    request,
    env,
    { ok: true, mfa_verified: true, redirect: safeNextPath(session.next || "/") },
    200,
    {
      "set-cookie": buildCookie(
        SESSION_COOKIE,
        token,
        Math.floor((fullSession.exp - now) / 1000),
        isSecureRequest(request),
      ),
    },
  );
}

async function handleLogout(request: Request, env: Env): Promise<Response> {
  const session = await readSession(request, env);
  if (session) await revoke(session, env);
  const secure = isSecureRequest(request);
  const headers = new Headers(
    baseHeaders({
      "content-type": "application/json; charset=utf-8",
      ...buildCorsHeaders(request, env),
    }),
  );
  headers.append("set-cookie", clearCookie(SESSION_COOKIE, secure));
  headers.append("set-cookie", clearCookie(OAUTH_COOKIE, secure));
  return new Response(JSON.stringify({ ok: true }, null, 2), { status: 200, headers });
}

export async function authenticateRequest(request: Request, env: Env): Promise<AuthResult> {
  const agentAuth = await verifyAgentAuth(request, env);
  if (agentAuth) return agentAuth;

  const session = await readSession(request, env);
  if (session) {
    if (!session.mfa_verified) {
      return {
        ok: false,
        status: 401,
        error: "mfa_required",
        message: "Two-factor authentication is required",
        actor: session.sub,
        role: "none",
      };
    }
    return { ok: true, actor: session.sub, role: "human" };
  }

  const unconfigured = !env.KEY_DB && env.AGENT_KEYS_JSON === undefined && !env.SESSION_SECRET;
  if (unconfigured && env.DEV_ALLOW_ANONYMOUS === "true" && ["localhost", "127.0.0.1", "[::1]"].includes(new URL(request.url).hostname)) {
    const agentId = parseAgentId(request.headers.get("X-Sarn-Agent-Id")) || "dev-agent";
    return { ok: true, actor: agentId, role: "agent", scope: "read" };
  }

  if (unconfigured) {
    return {
      ok: false,
      status: 503,
      error: "auth_not_configured",
      message: "Configure per-agent credentials or browser authentication",
      actor: "",
      role: "none",
    };
  }

  return {
    ok: false,
    status: 401,
    error: "unauthorized",
    message: "Valid Bearer token or SARN session is required",
    actor: "",
    role: "none",
  };
}

/** Returns a response for /api/auth/* routes, or null to continue routing. */
export async function handleAuthRoutes(
  request: Request,
  env: Env,
  url: URL,
  ctx?: { waitUntil(p: Promise<unknown>): void },
): Promise<Response | null> {
  switch (url.pathname) {
    case "/api/admin/keys":
      return manageKeys(request, env, await readSession(request, env));
    case "/api/admin/embedding/profile":
    case "/api/admin/embedding/test":
    case "/api/admin/embedding/credential":
      return handleEmbeddingAdmin(request, env, await readSession(request, env), url.pathname);
    case "/api/admin/console/me":
    case "/api/admin/console/status":
    case "/api/admin/index/jobs":
    case "/api/admin/index/job":
      return handleConsoleAdmin(request, env, await readSession(request, env), url);
    case "/api/admin/index/preview":
    case "/api/admin/index/execute":
    case "/api/admin/index/cancel":
    case "/api/admin/index/resume":
    case "/api/admin/index/events":
    case "/api/admin/index/auto-policy":
      return handleIndexAdmin(request, env, await readSession(request, env), url, ctx);
    case "/api/admin/wiki/documents":
    case "/api/admin/wiki/history":
    case "/api/admin/wiki/version":
    case "/api/admin/wiki/diff":
    case "/api/admin/wiki/trash":
    case "/api/admin/wiki/restore-version":
    case "/api/admin/wiki/restore-trash":
    case "/api/admin/wiki/trash-doc":
    case "/api/admin/wiki/mkdir":
    case "/api/admin/wiki/rename-doc":
    case "/api/admin/wiki/move-doc":
      return handleWikiAdmin(request, env, await readSession(request, env), url);
    case "/api/admin/system/overview":
    case "/api/admin/system/activity":
    case "/api/admin/system/policy":
    case "/api/admin/system/roles":
    case "/api/admin/system/backups":
      return handleSystemAdmin(request, env, await readSession(request, env), url);
    case "/api/auth/google":
      return request.method === "GET"
        ? handleGoogleLogin(request, env, url)
        : methodNotAllowed(request, env, "GET");
    case "/api/auth/google/callback":
      return request.method === "GET"
        ? handleGoogleCallback(request, env, url)
        : methodNotAllowed(request, env, "GET");
    case "/api/auth/me":
      return request.method === "GET"
        ? handleAuthMe(request, env)
        : methodNotAllowed(request, env, "GET");
    case "/api/auth/2fa/verify":
      return request.method === "POST"
        ? handleTwoFactorVerify(request, env)
        : methodNotAllowed(request, env, "POST");
    case "/api/auth/logout":
      return request.method === "POST"
        ? handleLogout(request, env)
        : methodNotAllowed(request, env, "POST");
    default:
      return null;
  }
}
