/**
 * SARN — Admin System & Security Routes (Wave C / T5)
 *
 * Human L5/L6 session only, read-only operational status & sanitized activity
 * audit. Never exposes raw secrets, key digests, admin emails, or full OAuth
 * logs. Unsupported L6-only operations are explicitly marked `available: false`.
 */

import type { Env, SessionPayload } from "../types";
import { listEnv } from "../middleware/path-guard";
import { isFeatureEnabled } from "../policy/access";
import { isHumanAdmin, isHumanOwner } from "../policy/rbac";
import { listActivity } from "../services/trash";

function reply(body: unknown, status = 200, extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "private, no-store",
      "x-content-type-options": "nosniff",
      "cross-origin-resource-policy": "same-origin",
      ...extra,
    },
  });
}

export async function handleSystemAdmin(
  req: Request,
  env: Env,
  session: SessionPayload | null,
  url: URL,
): Promise<Response> {
  if (req.headers.has("Authorization") || !session) return reply({ error: "login_required" }, 401);
  const now = Date.now();
  if (!session.mfa_verified || !session.totp_at || session.totp_at > now) {
    return reply({ error: "reauthenticate" }, 401);
  }
  if (!env.SESSION_SECRET || !session.google_sub || !isHumanAdmin(env, session.sub)) {
    return reply({ error: "admin_required" }, 403);
  }
  if (req.method !== "GET" && req.method !== "HEAD") {
    return reply({ error: "method_not_allowed" }, 405, { allow: "GET" });
  }

  const role = isHumanOwner(env, session.sub) ? "owner" : "admin";

  if (url.pathname === "/api/admin/system/overview") {
    const owners = listEnv(env.OWNER_EMAILS);
    const admins = listEnv(env.KEY_ADMIN_EMAILS);
    const effectiveOwners = new Set((owners.length > 0 ? owners : admins).map(e => e.toLowerCase()));
    const effectiveAdmins = new Set([...admins.map(e => e.toLowerCase()), ...effectiveOwners]);

    let keysSummary: Record<string, unknown> = {
      available: false,
      total: 0,
      active: 0,
      revoked: 0,
      expired: 0,
      expiring_within_7d: 0,
      allowed_expiry_days: [7, 30, 90],
    };
    if (env.KEY_DB) {
      try {
        const soon = now + 7 * 86_400_000;
        const row = await env.KEY_DB.prepare(
          `SELECT
             COUNT(*) AS total,
             SUM(CASE WHEN revoked_at IS NULL AND expires_at > ? THEN 1 ELSE 0 END) AS active,
             SUM(CASE WHEN revoked_at IS NOT NULL THEN 1 ELSE 0 END) AS revoked,
             SUM(CASE WHEN revoked_at IS NULL AND expires_at <= ? THEN 1 ELSE 0 END) AS expired,
             SUM(CASE WHEN revoked_at IS NULL AND expires_at > ? AND expires_at <= ? THEN 1 ELSE 0 END) AS soon
           FROM agent_keys`,
        )
          .bind(now, now, now, soon)
          .first<Record<string, number | null>>();
        keysSummary = {
          available: true,
          total: Number(row?.total ?? 0),
          active: Number(row?.active ?? 0),
          revoked: Number(row?.revoked ?? 0),
          expired: Number(row?.expired ?? 0),
          expiring_within_7d: Number(row?.soon ?? 0),
          allowed_expiry_days: [7, 30, 90],
        };
      } catch {
        // Keep available: false
      }
    }

    return reply({
      checked_at: new Date(now).toISOString(),
      role,
      auth: {
        mode: env.AUTH_MODE || "dual-auth",
        rate_mode: env.RATE_MODE || "off",
        mfa_enforced: true,
        universal_admin_bearer: false,
      },
      bindings: {
        key_db: Boolean(env.KEY_DB),
        search_db: Boolean(env.SEARCH_DB),
        wiki_bucket: Boolean(env.WIKI_BUCKET),
        wiki_vectorize: Boolean(env.WIKI_VECTORIZE),
        workers_ai: Boolean(env.AI),
        credential_store: Boolean(env.NINEROUTER_CREDENTIAL_MASTER),
      },
      flags: {
        SEARCH_CATALOG: isFeatureEnabled(env.SEARCH_CATALOG),
        AUTO_INDEX: isFeatureEnabled(env.AUTO_INDEX),
        SEARCH_VECTOR: isFeatureEnabled(env.SEARCH_VECTOR),
        RBAC_V2: isFeatureEnabled(env.RBAC_V2),
        STRUCTURE_TOOLS: isFeatureEnabled(env.STRUCTURE_TOOLS),
        HISTORY_TOOLS: isFeatureEnabled(env.HISTORY_TOOLS),
        TRASH_TOOLS: isFeatureEnabled(env.TRASH_TOOLS),
        A2A_TOOLS: isFeatureEnabled(env.A2A_TOOLS),
      },
      rbac: {
        current_role: role,
        owner_count: effectiveOwners.size,
        admin_count: effectiveAdmins.size,
      },
      keys_summary: keysSummary,
      l6_scoped_operations: [
        { id: "policy_update", label: "ปรับนโยบายการเข้าถึงส่วนกลาง", available: false, reason: "future_scoped_operation" },
        { id: "admin_role_assign", label: "แต่งตั้งหรือถอดถอนสิทธิ์ผู้ดูแล L5/L6", available: false, reason: "managed_via_cloudflare_vars" },
        { id: "backup_restore_approval", label: "อนุมัติกู้คืนฐานข้อมูล/Backup ระดับระบบ", available: false, reason: "future_scoped_operation" },
      ],
    });
  }

  if (url.pathname === "/api/admin/system/activity") {
    if (!env.SEARCH_DB) return reply({ error: "search_db_not_bound" }, 503);
    const limit = Number(url.searchParams.get("limit") || 20);
    const res = await listActivity(env, { actor: session.sub, role: "human" }, {
      prefix: url.searchParams.get("prefix") || undefined,
      action: url.searchParams.get("action") || undefined,
      actor: url.searchParams.get("actor") || undefined,
      cursor: url.searchParams.get("cursor") || undefined,
      limit: Number.isFinite(limit) ? Math.max(1, Math.min(50, Math.trunc(limit))) : 20,
    });
    if (!res.ok) return reply({ error: res.error, message: res.message }, res.status);
    return reply(res.data);
  }

  return reply({ error: "not_found" }, 404);
}
