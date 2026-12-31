import type { AuthResult, Env, KeyScope, RolePreset, SessionPayload } from "../types";
import { parseAgentId, listEnv } from "../middleware/path-guard";
import { overloaded } from "../middleware/rate-observe";
import { BodyTooLarge, readBoundedJson } from "../middleware/body";
import { hmacSign, randomToken, sha256Base64Url, timingSafeEqual } from "../security/crypto-totp";
import {
  ADDON_CAPABILITIES,
  isValidPreset,
  parseAllowedPrefixes,
  presetToLegacyScope,
} from "../policy/rbac";
import { normalizeFolderPrefix } from "../policy/access";

type Row = {
  id: string;
  agent: string;
  scope: KeyScope;
  role_preset?: RolePreset | null;
  capabilities_json?: string | null;
  allowed_prefixes_json?: string | null;
  policy_version?: number;
  label?: string | null;
  owner_label?: string | null;
  expires_at: number;
  revoked_at: number | null;
  last_used: number | null;
};
const legacyFields = "id,agent,scope,created_at,created_by,expires_at,last_used,revoked_at,revoked_by,replaces";
const v2Fields =
  "id,agent,scope,role_preset,capabilities_json,allowed_prefixes_json,policy_version,label,owner_label,created_at,created_by,expires_at,last_used,revoked_at,revoked_by,replaces";

function isMissingColumnError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? "");
  return /no such column/i.test(msg);
}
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
    const digest = await sha256Base64Url(token);
    let row: Row | null = null;
    try {
      row = await db
        .prepare(
          "SELECT agent,scope,role_preset,capabilities_json,allowed_prefixes_json,label,last_used,expires_at,revoked_at FROM agent_keys WHERE id=? AND digest=?",
        )
        .bind(match[1], digest)
        .first<Row>();
    } catch (err) {
      if (!isMissingColumnError(err)) throw err;
      // Backward-compatible fallback for existing production KEY_DB prior to 0001 migration.
      row = await db
        .prepare("SELECT agent,scope,last_used,expires_at,revoked_at FROM agent_keys WHERE id=? AND digest=?")
        .bind(match[1], digest)
        .first<Row>();
    }
    const now = Date.now();
    const claimed = request.headers.get("X-Sarn-Agent-Id");
    if (!row || row.revoked_at !== null || row.expires_at <= now ||
        (claimed !== null && claimed !== row.agent) || !["read","edit","ingest"].includes(row.scope)) return denied();
    // Coalesce usage writes without caching authorization decisions.
    if (!row.last_used || row.last_used < now - 60000) {
      await db.prepare("UPDATE agent_keys SET last_used=? WHERE id=? AND revoked_at IS NULL AND (last_used IS NULL OR last_used<?)")
        .bind(now, match[1], now - 60000).run();
    }
    let parsedCaps: string[] | undefined;
    if (row.capabilities_json) {
      try {
        const parsed = JSON.parse(row.capabilities_json);
        if (Array.isArray(parsed)) parsedCaps = parsed.filter((c): c is string => typeof c === "string");
      } catch {
        // fail closed
      }
    }
    const prefixCheck = parseAllowedPrefixes(row.allowed_prefixes_json);
    if (prefixCheck.malformed) return denied();
    const allowedPrefixes = prefixCheck.prefixes;
    return {
      ok: true,
      actor: row.agent,
      role: "agent",
      scope: row.scope,
      ...(row.role_preset && isValidPreset(row.role_preset) ? { preset: row.role_preset } : {}),
      ...(parsedCaps ? { capabilities: parsedCaps } : {}),
      ...(allowedPrefixes.length > 0 ? { allowedPrefixes } : {}),
      keyId: match[1],
      ...(row.label ? { label: row.label } : {}),
    };
  } catch {
    console.warn("managed_key_lookup_failed");
    return denied(503);
  }
}

export async function manageKeys(req: Request, env: Env, session: SessionPayload | null): Promise<Response> {
  if (req.headers.has("Authorization") || !session) return reply({ error: "login_required" }, 401);
  if (!env.SESSION_SECRET || !session.google_sub ||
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
      let results: Row[];
      try {
        ({ results } = await db.prepare("SELECT " + v2Fields + " FROM agent_keys ORDER BY created_at DESC").all<Row>());
      } catch (err) {
        if (!isMissingColumnError(err)) throw err;
        ({ results } = await db.prepare("SELECT " + legacyFields + " FROM agent_keys ORDER BY created_at DESC").all<Row>());
      }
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
    const { action, id, agent, scope, days, role_preset, addons, allowed_prefixes, label } = input as Record<string, unknown>;
    if (action !== "create" && (typeof id !== "string" || !keyId.test(id))) return reply({ error: "invalid_id" }, 400);
    if (action === "revoke") {
      const result = await db.prepare("UPDATE agent_keys SET revoked_at=?,revoked_by=? WHERE id=? AND revoked_at IS NULL")
        .bind(now, session.sub, String(id)).run();
      return result.meta.changes ? reply({ ok: true }) : reply({ error: "key_changed" }, 409);
    }

    const parsePermissionInput = () => {
      let resolvedScope: KeyScope | null = null;
      let resolvedPreset: RolePreset | null = null;
      if (role_preset !== undefined && role_preset !== null && role_preset !== "") {
        if (!isValidPreset(role_preset)) return { error: "invalid_role_preset" as const };
        resolvedPreset = role_preset;
        resolvedScope = presetToLegacyScope(role_preset);
      } else if (typeof scope === "string" && ["read", "edit", "ingest"].includes(scope)) {
        resolvedScope = scope as KeyScope;
      } else {
        return { error: "invalid_request" as const };
      }

      let capsJson: string | null = null;
      if (addons !== undefined && addons !== null) {
        if (!Array.isArray(addons)) return { error: "invalid_addons" as const };
        const validAddons: string[] = [];
        for (const a of addons) {
          if (typeof a !== "string" || !(ADDON_CAPABILITIES as readonly string[]).includes(a)) {
            return { error: "invalid_addons" as const };
          }
          if (!validAddons.includes(a)) validAddons.push(a);
        }
        capsJson = validAddons.length > 0 ? JSON.stringify(validAddons) : null;
      }

      let prefixesJson: string | null = null;
      if (allowed_prefixes !== undefined && allowed_prefixes !== null) {
        if (!Array.isArray(allowed_prefixes) || allowed_prefixes.length > 20) {
          return { error: "invalid_allowed_prefixes" as const };
        }
        const normPrefixes: string[] = [];
        for (const p of allowed_prefixes) {
          const norm = typeof p === "string" ? normalizeFolderPrefix(p) : null;
          if (!norm) return { error: "invalid_allowed_prefixes" as const };
          if (!normPrefixes.includes(norm)) normPrefixes.push(norm);
        }
        prefixesJson = normPrefixes.length > 0 ? JSON.stringify(normPrefixes) : null;
      }

      const safeLabel = typeof label === "string" ? label.trim().slice(0, 80) || null : null;
      return { resolvedScope, resolvedPreset, capsJson, prefixesJson, safeLabel };
    };

    if (action === "update") {
      const parsedPerm = parsePermissionInput();
      if ("error" in parsedPerm) return reply({ error: parsedPerm.error }, 400);
      try {
        const result = await db
          .prepare(
            "UPDATE agent_keys SET scope=?, role_preset=?, capabilities_json=?, allowed_prefixes_json=?, label=COALESCE(?, label), policy_version=COALESCE(policy_version,1)+1 WHERE id=? AND revoked_at IS NULL AND expires_at>?",
          )
          .bind(
            parsedPerm.resolvedScope,
            parsedPerm.resolvedPreset,
            parsedPerm.capsJson,
            parsedPerm.prefixesJson,
            parsedPerm.safeLabel,
            String(id),
            now,
          )
          .run();
        if (!result.meta.changes) return reply({ error: "key_changed" }, 409);
      } catch (err) {
        if (!isMissingColumnError(err)) throw err;
        if (parsedPerm.resolvedPreset || parsedPerm.capsJson || parsedPerm.prefixesJson) {
          return reply({ error: "migration_required" }, 409);
        }
        const result = await db
          .prepare("UPDATE agent_keys SET scope=? WHERE id=? AND revoked_at IS NULL AND expires_at>?")
          .bind(parsedPerm.resolvedScope, String(id), now)
          .run();
        if (!result.meta.changes) return reply({ error: "key_changed" }, 409);
      }
      return reply({
        ok: true,
        id: String(id),
        scope: parsedPerm.resolvedScope,
        role_preset: parsedPerm.resolvedPreset,
      });
    }

    if (typeof days !== "number" || ![7,30,90].includes(days)) return reply({ error: "invalid_days" }, 400);
    const newId = randomToken(12);
    const secret = "sarn_v1_" + newId + "." + randomToken(32);
    const digest = await sha256Base64Url(secret);
    const expiry = now + days * 86400000;
    const insert =
      "INSERT INTO agent_keys(id,digest,created_at,created_by,expires_at,agent,scope,role_preset,capabilities_json,allowed_prefixes_json,policy_version,label,owner_label,replaces) ";
    if (action === "rotate") {
      const result = await db.prepare(insert +
        "SELECT ?,?,?,?,?,agent,scope,role_preset,capabilities_json,allowed_prefixes_json,policy_version,label,owner_label,id FROM agent_keys WHERE id=? AND revoked_at IS NULL AND expires_at>? " +
        "AND NOT EXISTS (SELECT 1 FROM agent_keys WHERE replaces=? AND revoked_at IS NULL AND expires_at>?)")
        .bind(newId, digest, now, session.sub, expiry, String(id), now, String(id), now).run();
      if (!result.meta.changes) return reply({ error: "key_changed" }, 409);
    } else if (action === "create" && typeof agent === "string" && parseAgentId(agent) === agent &&
        agent !== "broadcast") {
      const parsedPerm = parsePermissionInput();
      if ("error" in parsedPerm) return reply({ error: parsedPerm.error }, 400);
      await db.prepare(insert + "VALUES (?,?,?,?,?,?,?,?,?,?,2,?,?,NULL)")
        .bind(
          newId,
          digest,
          now,
          session.sub,
          expiry,
          agent,
          parsedPerm.resolvedScope,
          parsedPerm.resolvedPreset,
          parsedPerm.capsJson,
          parsedPerm.prefixesJson,
          parsedPerm.safeLabel,
          session.name || null,
        )
        .run();
    } else return reply({ error: "invalid_request" }, 400);
    return reply({ id: newId, secret }, 201);
  } catch (error) {
    if (error instanceof BodyTooLarge) return reply({ error: "body_too_large" }, 413);
    if (error instanceof SyntaxError) return reply({ error: "invalid_json" }, 400);
    console.warn("managed_keys_unavailable");
    return reply({ error: "database_unavailable" }, 503);
  }
}
