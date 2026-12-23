import type { AuthResult, Env, KeyScope, SessionPayload } from "../types";
import { parseAgentId, listEnv } from "../middleware/path-guard";
import { overloaded } from "../middleware/rate-observe";
import { BodyTooLarge, readBoundedJson } from "../middleware/body";
import { hmacSign, isValidTotpSecret, randomToken, sha256Base64Url, timingSafeEqual } from "../security/crypto-totp";

type Row = {
  id: string; agent: string; scope: KeyScope; expires_at: number;
  revoked_at: number | null; last_used: number | null;
};
const fields = "id,agent,scope,created_at,created_by,expires_at,last_used,revoked_at,revoked_by,replaces";
const keyId = /^[A-Za-z0-9_-]{16}$/;
const tokenFormat = /^sarn_v1_([A-Za-z0-9_-]{16})\.([A-Za-z0-9_-]{43})$/;

function reply(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: {
    "content-type": "application/json; charset=utf-8", "cache-control": "private, no-store",
    "x-content-type-options": "nosniff", "cross-origin-resource-policy": "same-origin"
  } });
}

export async function managedAuth(request: Request, env: Env, token: string): Promise<AuthResult> {
  const denied = (status = 401): AuthResult => ({
    ok: false, actor: "", role: "none", status, error: status === 429 ? "rate_limited" :
      status === 503 ? "key_service_unavailable" : "unauthorized", message: "Agent access denied"
  });
  const match = tokenFormat.exec(token);
  if (!match) return denied();
  const db = env.KEY_DB;
  if (!db) return denied(503);
  if (await overloaded(env, "key-lookup")) return denied(429);
  try {
    const row = await db.prepare("SELECT agent,scope,last_used,expires_at,revoked_at FROM agent_keys WHERE id=? AND digest=?")
      .bind(match[1], await sha256Base64Url(token)).first<Row>();
    const now = Date.now();
    const claimed = request.headers.get("X-Sarn-Agent-Id");
    if (!row || row.revoked_at !== null || row.expires_at <= now ||
        (claimed !== null && claimed !== row.agent) || !["read","edit","ingest"].includes(row.scope)) return denied();
    // Coalesce usage writes without caching authorization decisions.
    if (!row.last_used || row.last_used < now - 60000) {
      await db.prepare("UPDATE agent_keys SET last_used=? WHERE id=? AND revoked_at IS NULL AND (last_used IS NULL OR last_used<?)")
        .bind(now, match[1], now - 60000).run();
    }
    return { ok: true, actor: row.agent, role: "agent", scope: row.scope };
  } catch {
    console.warn("managed_key_lookup_failed");
    return denied(503);
  }
}

export async function manageKeys(req: Request, env: Env, session: SessionPayload | null): Promise<Response> {
  if (req.headers.has("Authorization") || !session) return reply({ error: "login_required" }, 401);
  if (!env.SESSION_SECRET || !isValidTotpSecret(env.TOTP_SECRET_BASE32) || !session.google_sub ||
      !listEnv(env.KEY_ADMIN_EMAILS).some(a => a.toLowerCase() === session.sub.toLowerCase())) {
    return reply({ error: "admin_required" }, 403);
  }
  const now = Date.now();
  if (!session.mfa_verified || !session.totp_at || session.totp_at > now) {
    return reply({ error: "reauthenticate" }, 401);
  }
  const writeUntil = Math.min(session.exp, session.totp_at + 900000);
  if (req.method === "POST" && now >= writeUntil) {
    return reply({ error: "step_up_required" }, 401);
  }
  const db = env.KEY_DB;
  if (!db) return reply({ error: "database_unavailable" }, 503);
  const csrf = await hmacSign("keys:" + session.sub + ":" + session.totp_at, env.SESSION_SECRET);
  try {
    if (req.method === "GET") {
      const { results } = await db.prepare("SELECT " + fields + " FROM agent_keys ORDER BY created_at DESC").all<Row>();
      return reply({ keys: results, csrf, validUntil: session.exp, writeUntil });
    }
    if (req.method !== "POST") return reply({ error: "method_not_allowed" }, 405);
    if (req.headers.get("Origin") !== new URL(req.url).origin ||
        !timingSafeEqual(req.headers.get("X-Sarn-CSRF") || "", csrf) ||
        req.headers.get("Content-Type")?.split(";")[0] !== "application/json") {
      return reply({ error: "origin_forbidden" }, 403);
    }
    const input = await readBoundedJson(req, 4096);
    if (!input || typeof input !== "object") return reply({ error: "invalid_body" }, 400);
    const { action, id, agent, scope, days } = input as Record<string, unknown>;
    if (action !== "create" && (typeof id !== "string" || !keyId.test(id))) return reply({ error: "invalid_id" }, 400);
    if (action === "revoke") {
      const result = await db.prepare("UPDATE agent_keys SET revoked_at=?,revoked_by=? WHERE id=? AND revoked_at IS NULL")
        .bind(now, session.sub, String(id)).run();
      return result.meta.changes ? reply({ ok: true }) : reply({ error: "key_changed" }, 409);
    }
    if (typeof days !== "number" || ![7,30,90].includes(days)) return reply({ error: "invalid_days" }, 400);
    const newId = randomToken(12);
    const secret = "sarn_v1_" + newId + "." + randomToken(32);
    const digest = await sha256Base64Url(secret);
    const expiry = now + days * 86400000;
    const insert = "INSERT INTO agent_keys(id,digest,created_at,created_by,expires_at,agent,scope,replaces) ";
    if (action === "rotate") {
      const result = await db.prepare(insert +
        "SELECT ?,?,?,?,?,agent,scope,id FROM agent_keys WHERE id=? AND revoked_at IS NULL AND expires_at>? " +
        "AND NOT EXISTS (SELECT 1 FROM agent_keys WHERE replaces=? AND revoked_at IS NULL AND expires_at>?)")
        .bind(newId, digest, now, session.sub, expiry, String(id), now, String(id), now).run();
      if (!result.meta.changes) return reply({ error: "key_changed" }, 409);
    } else if (action === "create" && typeof agent === "string" && parseAgentId(agent) === agent &&
        agent !== "broadcast" && typeof scope === "string" && ["read","edit","ingest"].includes(scope)) {
      await db.prepare(insert + "VALUES (?,?,?,?,?,?,?,NULL)")
        .bind(newId, digest, now, session.sub, expiry, agent, scope).run();
    } else return reply({ error: "invalid_request" }, 400);
    return reply({ id: newId, secret }, 201);
  } catch (error) {
    if (error instanceof BodyTooLarge) return reply({ error: "body_too_large" }, 413);
    if (error instanceof SyntaxError) return reply({ error: "invalid_json" }, 400);
    console.warn("managed_keys_unavailable");
    return reply({ error: "database_unavailable" }, 503);
  }
}
