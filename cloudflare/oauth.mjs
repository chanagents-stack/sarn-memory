import {
  OAuthProvider,
  OAuthError,
  authorizationErrorRedirect,
} from "@cloudflare/workers-oauth-provider";
import worker from "./worker.ts";
import { authenticateRequest } from "./routes/auth.routes.ts";
import { randomToken, sha256Base64Url } from "./security/crypto-totp.ts";

const issuer = "https://sarn-memory.chan-agents.workers.dev";
const resource = issuer + "/oauth/mcp";
const callback = (u) =>
  typeof u === "string" &&
  /^https:\/\/chatgpt\.com\/(?:connector_platform_oauth_redirect|connector\/oauth\/[A-Za-z0-9_-]+)$/.test(
    u,
  );
const scope = "sarn.agent";
const secure = {
  "Cache-Control": "no-store",
  "Referrer-Policy": "no-referrer",
  "Content-Security-Policy":
    "default-src 'none'; style-src 'unsafe-inline'; form-action 'self' https://chatgpt.com; frame-ancestors 'none'; base-uri 'none'",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
};
const error = (status, message = "Invalid request") =>
  new Response(message, { status, headers: secure });
const cookie = "__Host-sarn-consent";
function redirect(location) {
  return new Response(null, {
    status: 303,
    headers: {
      ...secure,
      location,
      "Set-Cookie":
        cookie + "=; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=0",
    },
  });
}
function identity(key, agent) {
  const headers = new Headers({ Authorization: "Bearer " + key });
  if (agent) headers.set("X-Sarn-Agent-Id", agent);
  return new Request(issuer + "/api/mcp", { headers });
}
async function authorize(req, env) {
  if (new URL(req.url).pathname !== "/oauth/authorize") return error(404);
  const auth = env.OAUTH_PROVIDER;
  const a = await auth.parseAuthRequest(req);
  if (
    !callback(a.redirectUri) ||
    !a.state ||
    a.codeChallengeMethod !== "S256" ||
    !/^[\w-]{43}$/.test(a.codeChallenge || "") ||
    a.resource !== resource ||
    !a.scope.includes(scope) ||
    a.scope.some((s) => s !== scope && s !== "offline_access")
  )
    return error(400);
  if (req.method === "GET") {
    const nonce = randomToken();
    const binding = await sha256Base64Url(nonce + req.url);
    return new Response(
      `<!doctype html><html lang="th"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>เชื่อมต่อ ChatGPT · SARN</title>
<style>body{font:17px/1.65 system-ui;background:#181b15;color:#fff8f0;margin:8vh auto;max-width:29rem;padding:1.5rem}h1,a{color:#ffd9c8}input,select,button{font:inherit;padding:.6rem;border-radius:.5rem;border:none}input,select{display:block;width:100%;box-sizing:border-box;margin:.25rem 0 1rem}button{background:#ffd9c8;cursor:pointer}button+button{background:#ccc}</style>
<h1>SARN · เชื่อมต่อ ChatGPT</h1>
<p>อนุญาตให้ ChatGPT ใช้สิทธิ์ของคีย์นี้ผ่าน SARN MCP สูงสุด 7 วัน หรือจนกว่าคีย์จะหมดอายุหรือถูกเพิกถอน ระบบเก็บคีย์แบบเข้ารหัสใน Cloudflare KV และส่งเฉพาะโทเคน OAuth ให้ ChatGPT</p>
<p><a href="/connect/keys/" target="_blank" rel="noopener noreferrer">จัดการคีย์ผ่านบัญชี SARN</a></p>
<form method="post" autocomplete="off"><input type="hidden" name="nonce" value="${nonce}">
<label>SARN Agent Key<input name="key" type="password" required maxlength="8192" autocomplete="off"></label>
<label>Agent ID (เฉพาะคีย์เก่าที่ไม่ได้ขึ้นต้นด้วย sarn_v1_)<input name="agent" maxlength="128"></label>
<label>เลือกสิทธิ์ให้ตรงกับคีย์<select name="permission"><option value="read">อ่าน Wiki</option><option value="edit">อ่านและแก้ไข Wiki</option><option value="ingest">นำเข้าข้อมูลเท่านั้น</option></select></label>
<button name="decision" value="allow">อนุญาต</button> <button name="decision" value="deny" formnovalidate>ยกเลิก</button></form></html>`,
      {
        headers: {
          ...secure,
          // HTML form POST must send the same-origin Origin header.
          // Send only the origin as Referer (never the OAuth query string).
          "Referrer-Policy": "origin",
          "Content-Type": "text/html; charset=utf-8",
          "Set-Cookie":
            cookie +
            "=" +
            binding +
            "; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=600",
        },
      },
    );
  }
  if (
    req.method !== "POST" ||
    req.headers.get("Origin") !== issuer ||
    req.headers.get("Content-Type")?.split(";")[0] !==
      "application/x-www-form-urlencoded"
  )
    return error(403);
  const size = Number(req.headers.get("Content-Length"));
  if (!size || size > 16384) return error(413);
  const data = new URLSearchParams(await req.text());
  const nonce = data.get("nonce");
  if (
    !nonce ||
    !(req.headers.get("Cookie") || "")
      .split(/;\s*/)
      .includes(cookie + "=" + (await sha256Base64Url(nonce + req.url)))
  )
    return error(403);
  if (data.get("decision") === "deny")
    return redirect(authorizationErrorRedirect(a, "access_denied"));
  const key = data.get("key")?.trim(),
    agent = data.get("agent")?.trim() || "";
  if (
    data.get("decision") !== "allow" ||
    !key ||
    !/^[!-~]+$/.test(key) ||
    !/^[\w.-]{0,128}$/.test(agent)
  )
    return error(400);
  const who = await authenticateRequest(identity(key, agent), env);
  if (
    !who.ok ||
    who.role !== "agent" ||
    !who.scope ||
    who.scope !== data.get("permission")
  )
    return error(
      who.ok ? 403 : who.status,
      "Check your SARN key, Agent ID and permission. Go back to retry.",
    );
  const grant = await auth.completeAuthorization({
    request: a,
    userId: await sha256Base64Url(JSON.stringify([who.actor, key])),
    scope: a.scope,
    metadata: { permission: who.scope },
    props: { key, actor: who.actor, permission: who.scope, until: Date.now() + 604800000 },
  });
  return redirect(grant.redirectTo);
}
// Only the provider's encrypted grant props carry the Agent Key. Never use
// a session cookie, client-supplied identity or client metadata as an agent.
async function checkGrant({ key, actor, permission, until }, env) {
  if (!key || !actor || !permission || !(until > Date.now())) return 401;
  const who = await authenticateRequest(identity(key, actor), env);
  if (!who.ok) return [429, 503].includes(who.status) ? who.status : 401;
  return who.role === "agent" && who.actor === actor && who.scope === permission ? 200 : 401;
}

const provider = new OAuthProvider({
  apiRoute: "/oauth/mcp",
  authorizeEndpoint: "/oauth/authorize",
  tokenEndpoint: "/oauth/token",
  clientIdMetadataDocumentEnabled: false,
  clientRegistrationEndpoint: "/oauth/register",
  clientRegistrationTTL: 2592000,
  clientRegistrationCallback({ clientMetadata: m }) {
    if (
      !Array.isArray(m.redirect_uris) ||
      !m.redirect_uris.length ||
      !m.redirect_uris.every(callback)
    )
      return {
        code: "invalid_redirect_uri",
        description: "Only ChatGPT callbacks are allowed",
      };
  },
  resourceMetadata: { resource, authorization_servers: [issuer] },
  scopesSupported: [scope, "offline_access"],
  requiredScopes: [scope],
  accessTokenTTL: 900,
  refreshTokenTTL: 604800,
  async tokenExchangeCallback({ props, env }) {
    const status = await checkGrant(props, env);
    if (status === 401) throw new OAuthError("invalid_grant", { description: "Reconnect SARN" });
    if (status !== 200) throw new OAuthError("temporarily_unavailable", { description: "Retry later" });
  },
  defaultHandler: { fetch: authorize },
  apiHandler: {
    async fetch(req, env, ctx) {
      const status = await checkGrant(ctx.props, env);
      if (status !== 200) {
        if (status !== 401) return error(status);
        return new Response(null, {
          status: 401,
          headers: {
            "WWW-Authenticate":
              'Bearer error="invalid_token", resource_metadata="' +
              issuer +
              '/.well-known/oauth-protected-resource/oauth/mcp"',
          },
        });
      }
      const id = identity(ctx.props.key, ctx.props.actor);
      const forward = new Request(id.url, req);
      forward.headers.delete("Cookie");
      for (const [k, v] of id.headers) forward.headers.set(k, v);
      return worker.fetch(forward, env, ctx);
    },
  },
});
export default {
  async fetch(req, env, ctx) {
    const u = new URL(req.url);
    if (
      !u.pathname.startsWith("/oauth/") &&
      !u.pathname.startsWith("/.well-known/oauth-")
    )
      return worker.fetch(req, env, ctx);
    if (u.origin !== issuer) return error(400);
    if (
      u.pathname.startsWith("/oauth/") &&
      ![
        "/oauth/authorize",
        "/oauth/token",
        "/oauth/register",
        "/oauth/mcp",
      ].includes(u.pathname)
    )
      return error(404);
    if (u.pathname === "/oauth/mcp" && (u.search || req.headers.has("cookie")))
      return error(400);
    try {
      if (
        env.AUTH_RATE_LIMITER &&
        !u.pathname.startsWith("/.well-known/") &&
        u.pathname !== "/oauth/mcp"
      ) {
        const { success } = await env.AUTH_RATE_LIMITER.limit({
          key: "oauth:" + req.headers.get("CF-Connecting-IP"),
        });
        if (!success) return error(429);
      }
      return await provider.fetch(req, env, ctx);
    } catch {
      return error(400);
    }
  },
};
