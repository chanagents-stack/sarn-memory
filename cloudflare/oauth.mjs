import {
  OAuthProvider,
  OAuthError,
  authorizationErrorRedirect,
} from "@cloudflare/workers-oauth-provider";
import worker from "./worker.ts";
import { authenticateRequest } from "./routes/auth.routes.ts";
import { randomToken, sha256Base64Url } from "./security/crypto-totp.ts";
import { ADDON_CAPABILITIES, PRESET_CAPABILITIES, resolveCapabilitiesForKey } from "./policy/rbac.ts";

const defaultIssuer = "https://sarn-memory.chan-agents.workers.dev";
function createOAuthHandler(issuer) {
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
  new Response(message, { status, headers: status === 429 ? { ...secure, "Retry-After":"60" } : secure });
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
const permissionPreset = { read: "L1", edit: "L2", curator: "L3", maintainer: "L4" };

function oauthGrantCapabilities(permission) {
  if (permission === "ingest") return ["memory.ingest"];
  return PRESET_CAPABILITIES[permissionPreset[permission]] ?? [];
}

function keyMatchesOAuthPermission(who, permission) {
  if (!who?.ok || who.role !== "agent") return false;
  if (permission === "read") return who.scope === "read";
  if (permission === "edit") return who.scope === "edit";
  if (permission === "curator") return who.scope === "edit" && (who.preset === "L3" || who.preset === "L4");
  if (permission === "maintainer") return who.scope === "edit" && who.preset === "L4";
  if (permission === "ingest") return who.scope === "ingest";
  return false;
}

function allowedOAuthPermissions(env) {
  const perms = ["read"];
  if (env.OAUTH_ALLOW_EDIT === "true") perms.push("edit");
  if (env.OAUTH_ALLOW_STRUCTURE === "true") perms.push("curator");
  if (env.OAUTH_ALLOW_MAINTAINER === "true") perms.push("maintainer");
  if (env.OAUTH_ALLOW_ADDONS === "true") perms.push("ingest");
  return perms;
}

function allowedOAuthAddons(env) {
  if (env.OAUTH_ALLOW_ADDONS !== "true") return [];
  return ADDON_CAPABILITIES.filter(c => !c.startsWith("agent.") || env.A2A_TOOLS === "true");
}

const addonLabels = {
  "memory.ingest": "นำเข้าไฟล์ต้นทาง",
  "index.manage": "จัดการ Index และงาน Reindex",
  "history.read": "อ่านประวัติเอกสาร",
  "activity.read": "อ่านไทม์ไลน์กิจกรรม",
  "agent.register": "ลงทะเบียน Agent ของตนเอง",
  "agent.send": "ส่งงานไปยัง Agent และ Broadcast",
  "agent.inbox": "อ่าน Inbox ของตนเองและ Broadcast",
};

function effectiveGrantCaps(props, env) {
  // Previously issued grants never gain newly introduced capabilities.
  const base = oauthGrantCapabilities(props.permission);
  const selected = Array.isArray(props.grantCaps) ? props.grantCaps : base;
  const allowed = new Set([...base, ...allowedOAuthAddons(env)]);
  return selected.filter(c => allowed.has(c));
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
  const allowedPerms = allowedOAuthPermissions(env);
  if (req.method === "GET") {
    const nonce = randomToken();
    const binding = await sha256Base64Url(nonce + req.url);
    const hasElevated = allowedPerms.length > 1;
    const addons = allowedOAuthAddons(env);
    const addonControl = addons.length ? `<fieldset><legend>สิทธิ์เสริม (เลือกเฉพาะที่คีย์ได้รับอนุญาต)</legend>${addons.map(c => `<label><input type="checkbox" name="addon" value="${c}"> ${addonLabels[c]}</label>`).join("")}</fieldset>` : "";
    const summaryText = hasElevated
      ? "อนุญาตให้ Dot / ChatGPT เชื่อมต่อ SARN MCP ตามระดับสิทธิ์ที่เลือกสูงสุด 7 วัน หรือจนกว่าคีย์จะหมดอายุหรือถูกเพิกถอน ระบบจะจำกัดสิทธิ์ไม่เกินขอบเขตที่ยินยอมในหน้านี้เสมอ"
      : "อนุญาตให้ ChatGPT อ่าน Wiki เท่านั้นผ่าน SARN MCP สูงสุด 7 วัน หรือจนกว่าคีย์จะหมดอายุหรือถูกเพิกถอน ระบบเก็บคีย์แบบเข้ารหัสใน Cloudflare KV และส่งเฉพาะโทเคน OAuth ให้ ChatGPT";
    const permissionControl = hasElevated
      ? `<label>ระดับสิทธิ์ที่อนุญาต<select name="permission" required>
<option value="read">อ่านและค้นหาเท่านั้น (L1 Reader)</option>
${allowedPerms.includes("edit") ? '<option value="edit">อ่าน ค้นหา และเขียนแก้ไข Wiki (L2 Contributor — แนะนำสำหรับ Dot)</option>' : ""}
${allowedPerms.includes("curator") ? '<option value="curator">อ่าน เขียน และจัดระเบียบโฟลเดอร์/ย้ายไฟล์ (L3 Curator)</option>' : ""}
${allowedPerms.includes("maintainer") ? '<option value="maintainer">อ่าน เขียน จัดระเบียบ กู้คืนประวัติ และถังขยะ (L4 Maintainer)</option>' : ""}
${allowedPerms.includes("ingest") ? '<option value="ingest">นำเข้าข้อมูลเท่านั้น (Legacy Ingest)</option>' : ""}
</select></label>
<p>คีย์ต้องมีสิทธิ์ตรงกับระดับที่เลือก สิทธิ์เสริมต้องเลือกและมีอยู่ในคีย์จริง</p>`
      : `<p>ใช้คีย์เฉพาะ ChatGPT ที่มีสิทธิ์อ่าน Wiki เท่านั้น คีย์แก้ไขและนำเข้าใช้เชื่อมต่อไม่ได้</p>
<input type="hidden" name="permission" value="read">`;
    return new Response(
      `<!doctype html><html lang="th"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>เชื่อมต่อ ChatGPT · SARN</title>
<style>body{font:17px/1.65 system-ui;background:#181b15;color:#fff8f0;margin:8vh auto;max-width:29rem;padding:1.5rem}h1,a{color:#ffd9c8}input,select,button{font:inherit;padding:.6rem;border-radius:.5rem;border:none}input,select{display:block;width:100%;box-sizing:border-box;margin:.25rem 0 1rem}button{background:#ffd9c8;cursor:pointer}button+button{background:#ccc}input[type=checkbox]{display:inline;width:auto;margin:.35rem}fieldset label{display:block}</style>
<h1>SARN · เชื่อมต่อ ChatGPT</h1>
<p>${summaryText}</p>
<p><a href="/connect/keys/" target="_blank" rel="noopener noreferrer">จัดการคีย์ผ่านบัญชี SARN</a></p>
<form method="post" autocomplete="off"><input type="hidden" name="nonce" value="${nonce}">
<label>SARN Agent Key<input name="key" type="password" required maxlength="8192" autocomplete="off"></label>
${permissionControl}
${addonControl}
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
  const key = data.get("key")?.trim();
  if (
    data.get("decision") !== "allow" ||
    !key ||
    !/^[!-~]+$/.test(key) || data.has("agent")
  )
    return error(400);
  const requestedPerm = data.get("permission");
  if (!key.startsWith("sarn_v1_")) {
    return error(401, "ต้องใช้ Managed Agent Key (ขึ้นต้นด้วย sarn_v1_) ที่สร้างจากหน้า /connect/keys/");
  }
  const who = await authenticateRequest(identity(key), env);
  if (!allowedPerms.includes(requestedPerm) || !keyMatchesOAuthPermission(who, requestedPerm))
    return error(
      who.ok ? 403 : who.status,
      who.ok
        ? "ระดับสิทธิ์ของคีย์ไม่ตรงกับระดับที่เลือก (เช่น เลือก L3 Curator แต่คีย์เป็น L1/L2) — กรุณาปรับระดับคีย์ที่หน้า /connect/keys/ หรือเลือกระดับให้ตรงกับคีย์แล้วลองใหม่"
        : "คีย์ไม่ถูกต้อง หมดอายุ หรือถูกเพิกถอนแล้ว — กรุณาตรวจสอบคีย์ในหน้า /connect/keys/ แล้วลองใหม่",
    );
  const requestedAddons = [...new Set(data.getAll("addon"))];
  const keyCaps = resolveCapabilitiesForKey({
    scope: who.scope,
    preset: who.preset,
    capabilitiesJson: JSON.stringify(who.capabilities ?? []),
    catalogEnabled: env.SEARCH_CATALOG === "true",
  });
  if (requestedAddons.some(c => !allowedOAuthAddons(env).includes(c) || !keyCaps.has(c))) {
    return error(403, "สิทธิ์เสริม (Add-on) ที่เลือกไม่ได้ถูกเปิดให้คีย์นี้ — กรุณาเอาติ๊กออกหรือเพิ่ม Add-on ให้คีย์ที่หน้า /connect/keys/ ก่อนแล้วลองใหม่");
  }
  const grantCaps = [...new Set([...oauthGrantCapabilities(requestedPerm), ...requestedAddons])].filter(c => keyCaps.has(c));
  if (!grantCaps.length) return error(403, "คีย์นี้ไม่มีสิทธิ์ที่สามารถอนุญาตผ่าน OAuth ได้");
  const grant = await auth.completeAuthorization({
    request: a,
    userId: await sha256Base64Url(JSON.stringify([who.actor, key])),
    scope: a.scope,
    metadata: { permission: requestedPerm, grantCaps },
    props: { key, actor: who.actor, permission: requestedPerm, grantCaps, until: Date.now() + 604800000 },
  });
  return redirect(grant.redirectTo);
}
// Only the provider's encrypted grant props carry the Agent Key. Never use
// a session cookie, client-supplied identity or client metadata as an agent.
async function checkGrant({ key, actor, permission, until }, env) {
  const allowedPerms = allowedOAuthPermissions(env);
  if (!key?.startsWith("sarn_v1_") || !actor || !allowedPerms.includes(permission) || !(until > Date.now())) return 401;
  const who = await authenticateRequest(identity(key, actor), env);
  if (!who.ok) return [429, 503].includes(who.status) ? who.status : 401;
  return who.actor === actor && keyMatchesOAuthPermission(who, permission) ? 200 : 401;
}

const provider = new OAuthProvider({
  apiRoute: "/oauth/mcp",
  // Do not log provider descriptions, redirect URLs or client-supplied metadata.
  onError() {},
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
  async tokenExchangeCallback({ props, env, resource: audience }) {
    if (audience !== resource) throw new OAuthError("invalid_grant", {description:"Wrong resource"});
    const status = await checkGrant(props, env);
    if (status === 401) throw new OAuthError("invalid_grant", { description: "Reconnect SARN" });
    if (status !== 200) throw new OAuthError("temporarily_unavailable", { description: "Retry later" });
  },
  defaultHandler: { fetch: authorize },
  apiHandler: {
    async fetch(req, env, ctx) {
      const status = await checkGrant(ctx.props, env);
      if (status !== 200) {
        if (status !== 401) return error(status, "Retry later");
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
      const grantCaps = effectiveGrantCaps(ctx.props, env);
      forward.headers.set("X-Sarn-OAuth-Grant-Caps", grantCaps.join(","));
      return worker.fetch(forward, env, ctx);
    },
  },
});
const router = {
  async fetch(req, env, ctx) {
    // Strip any client-supplied internal OAuth grant header before routing.
    if (req.headers.has("X-Sarn-OAuth-Grant-Caps")) {
      const cleaned = new Headers(req.headers);
      cleaned.delete("X-Sarn-OAuth-Grant-Caps");
      req = new Request(req, { headers: cleaned });
    }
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
        env.RATE_MODE !== "off" &&
        !u.pathname.startsWith("/.well-known/") &&
        u.pathname !== "/oauth/mcp"
      ) {
        if (!env.AUTH_RATE_LIMITER || !req.headers.has("CF-Connecting-IP")) return error(503);
        const { success } = await env.AUTH_RATE_LIMITER.limit({
          key: u.pathname + ":" + req.headers.get("CF-Connecting-IP"),
        }).catch(() => ({success:false}));
        if (!success) return error(429, "Retry later");
      }
      if (u.pathname === "/oauth/mcp" && env.RATE_MODE === "enforce") {
        const ip = req.headers.get("CF-Connecting-IP");
        if (!ip || !env.RATE_OBSERVER) return error(503);
        if (!(await env.RATE_OBSERVER.limit({key:"oauth-mcp:" + ip})).success) return error(429);
      }
      return await provider.fetch(req, env, ctx);
    } catch {
      return error(400);
    }
  },
};

// Apply to API responses, redirects and errors without replacing the consent
// form's Origin policy or combining multiple Set-Cookie fields.
return {
  async fetch(req, env, ctx) {
    const url = new URL(req.url);
    const production = url.hostname === new URL(issuer).hostname;
    const api = /^\/(api|oauth|\.well-known)(\/|$)/.test(url.pathname);
    if (production && url.protocol !== "https:") {
      if (api || !["GET","HEAD"].includes(req.method) || req.headers.has("Authorization")) {
        return error(400, "HTTPS required");
      }
      url.protocol = "https:";
      return Response.redirect(url.href, 308);
    }
    const id = api ? crypto.randomUUID() : undefined;
    let result;
    try {
      result = await router.fetch(req,env,ctx);
    } catch {
      result = error(503,"Service unavailable");
    }
    const res = new Response(result.body,result);
    if (production) res.headers.set("Strict-Transport-Security","max-age=86400");
    res.headers.set("Permissions-Policy","camera=(), microphone=(), geolocation=(), payment=(), usb=()");
    res.headers.set("X-Content-Type-Options","nosniff");
    const hashes = res.headers.get("X-Sarn-Script-Hashes");
    res.headers.delete("X-Sarn-Script-Hashes");
    const policy = res.headers.get("Content-Security-Policy-Report-Only");
    if (!api && hashes && policy) {
      res.headers.set("Content-Security-Policy-Report-Only",policy.replace("script-src 'self'", "script-src 'self' " + hashes));
    }
    if (/^\/(?:login|connect|graph)(?:\/|$)/.test(url.pathname)) {
      res.headers.set("Cache-Control","private, no-store");
      res.headers.set("Referrer-Policy","origin");
    }
    if (api) {
      res.headers.set("Cache-Control","private, no-store");
      res.headers.set("X-Request-Id",id);
      if (!res.headers.has("Referrer-Policy")) res.headers.set("Referrer-Policy","no-referrer");
      if (!res.headers.has("Content-Security-Policy")) {
        res.headers.set("Content-Security-Policy","default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
      }
      if (res.status === 429 && !res.headers.has("Retry-After")) res.headers.set("Retry-After","60");
      const group = url.pathname.split("/").slice(1,3).join("/");
      const operation = ["oauth/register","oauth/authorize","oauth/token","oauth/mcp","api/auth",
        "api/admin","api/wiki","api/mcp","api/graph","api/memory","api/agents"].includes(group) ? group : "other";
      if (res.status >= 400 || !["GET","HEAD","OPTIONS"].includes(req.method)) {
        console.log(JSON.stringify({event:"security_result",id,operation,status:res.status,at:Date.now()}));
      }
    }
    return res;
  },
  async scheduled(event, env, ctx) {
    if (typeof worker.scheduled === "function") {
      await worker.scheduled(event, env, ctx);
    }
  },
};

}
const handlers = new Map();
function handlerFor(env) {
  const issuer = env.OAUTH_ISSUER || defaultIssuer;
  const u = new URL(issuer);
  if (u.protocol !== "https:" || u.origin !== issuer) throw new Error("OAUTH_ISSUER must be an HTTPS origin");
  if (!handlers.has(issuer)) handlers.set(issuer, createOAuthHandler(issuer));
  return handlers.get(issuer);
}
export default {
  async fetch(req, env, ctx) {
    try { return await handlerFor(env).fetch(req, env, ctx); }
    catch { return new Response("Invalid OAuth issuer configuration", { status: 503 }); }
  },
  async scheduled(event, env, ctx) { return handlerFor(env).scheduled(event, env, ctx); },
};
