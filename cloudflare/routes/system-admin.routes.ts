/**
 * SARN — Admin System & Security Routes (Wave C / T5 + Full L6 Scoped Operations)
 *
 * Human L5/L6 session only. Read-only operational status & sanitized audit for
 * L5/L6; L6 Owner-only scoped mutations (central policy, L5 role delegation,
 * private R2 metadata backup/restore) require same-origin + HMAC CSRF + fresh 2FA.
 * Never exposes raw secrets, key digests, or raw OAuth tokens.
 */

import type { Env, SessionPayload } from "../types";
import { BodyTooLarge, readBoundedJson } from "../middleware/body";
import { listEnv, normalizePrefix } from "../middleware/path-guard";
import { isFeatureEnabled } from "../policy/access";
import { isHumanAdmin, isHumanOwner } from "../policy/rbac";
import { timingSafeEqual } from "../security/crypto-totp";
import { recordActivityEvent } from "../services/history";
import { listActivity } from "../services/trash";
import { consoleCsrfToken } from "./index-admin.routes";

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

export interface SystemPolicyValues {
  cron_retention_days: number;
  default_max_documents: number;
  default_max_input_tokens: number;
}

const DEFAULT_POLICIES: SystemPolicyValues = {
  cron_retention_days: 30,
  default_max_documents: 50,
  default_max_input_tokens: 100_000,
};

async function loadPolicies(env: Env): Promise<SystemPolicyValues> {
  const out = { ...DEFAULT_POLICIES };
  if (!env.SEARCH_DB) return out;
  try {
    const rows = await env.SEARCH_DB.prepare("SELECT policy_key, value_json FROM system_policies").all<{
      policy_key: string;
      value_json: string;
    }>();
    for (const r of rows.results) {
      const val = JSON.parse(r.value_json);
      if (r.policy_key === "cron_retention_days" && typeof val === "number") out.cron_retention_days = val;
      if (r.policy_key === "default_max_documents" && typeof val === "number") out.default_max_documents = val;
      if (r.policy_key === "default_max_input_tokens" && typeof val === "number") out.default_max_input_tokens = val;
    }
  } catch {
    // Table may not be migrated yet; return defaults.
  }
  return out;
}

function maskEmail(email: string): string {
  const [local, domain] = email.split("@");
  if (!local || !domain) return "unknown";
  const prefix = local.slice(0, Math.min(3, local.length));
  return `${prefix}***@${domain}`;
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

  const isOwner = isHumanOwner(env, session.sub);
  const role = isOwner ? "owner" : "admin";
  const actorLabel = session.name?.trim() || session.sub.split("@")[0] || "owner";

  // Read-only GET routes
  if (url.pathname === "/api/admin/system/overview") {
    if (req.method !== "GET" && req.method !== "HEAD") return reply({ error: "method_not_allowed" }, 405, { allow: "GET" });

    const owners = listEnv(env.OWNER_EMAILS);
    const admins = listEnv(env.KEY_ADMIN_EMAILS);
    const effectiveOwners = new Set((owners.length > 0 ? owners : admins).map(e => e.toLowerCase()));
    const effectiveAdmins = new Set([...admins.map(e => e.toLowerCase()), ...effectiveOwners]);

    let delegatedCount = 0;
    if (env.SEARCH_DB) {
      try {
        const d = await env.SEARCH_DB.prepare(
          "SELECT COUNT(*) AS n FROM admin_role_delegations WHERE revoked_at IS NULL",
        ).first<{ n: number }>();
        delegatedCount = Number(d?.n ?? 0);
      } catch {
        // Table optional before migration 0005.
      }
    }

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

    const policies = await loadPolicies(env);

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
        admin_count: effectiveAdmins.size + delegatedCount,
      },
      policies,
      keys_summary: keysSummary,
      l6_scoped_operations: [
        { id: "policy_update", label: "ปรับนโยบายการเข้าถึงส่วนกลาง", available: true, reason: "owner_l6_2fa" },
        { id: "admin_role_assign", label: "แต่งตั้งหรือถอดถอนสิทธิ์ผู้ดูแล L5", available: true, reason: "owner_l6_2fa" },
        { id: "backup_restore_approval", label: "สำรองและกู้คืน Metadata Backup", available: true, reason: "owner_l6_2fa" },
      ],
    });
  }

  if (url.pathname === "/api/admin/system/activity") {
    if (req.method !== "GET" && req.method !== "HEAD") return reply({ error: "method_not_allowed" }, 405, { allow: "GET" });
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

  if (url.pathname === "/api/admin/system/policy" && (req.method === "GET" || req.method === "HEAD")) {
    return reply({ policies: await loadPolicies(env) });
  }

  if (url.pathname === "/api/admin/system/roles" && (req.method === "GET" || req.method === "HEAD")) {
    if (!isOwner) return reply({ error: "owner_required" }, 403);
    if (!env.SEARCH_DB) return reply({ error: "search_db_not_bound" }, 503);
    try {
      const rows = await env.SEARCH_DB.prepare(
        "SELECT email, role, granted_at, revoked_at FROM admin_role_delegations ORDER BY granted_at DESC LIMIT 50",
      ).all<{ email: string; role: string; granted_at: number; revoked_at: number | null }>();
      return reply({
        delegations: rows.results.map(r => ({
          id: r.email,
          masked_email: maskEmail(r.email),
          role: r.role,
          active: r.revoked_at === null,
          granted_at: new Date(r.granted_at).toISOString(),
          revoked_at: r.revoked_at ? new Date(r.revoked_at).toISOString() : null,
        })),
      });
    } catch {
      return reply({ delegations: [] });
    }
  }

  if (url.pathname === "/api/admin/system/backups" && (req.method === "GET" || req.method === "HEAD")) {
    if (!isOwner) return reply({ error: "owner_required" }, 403);
    if (!env.SEARCH_DB) return reply({ error: "search_db_not_bound" }, 503);
    try {
      const rows = await env.SEARCH_DB.prepare(
        "SELECT backup_id, created_at, summary_json, restored_at FROM system_backups ORDER BY created_at DESC LIMIT 20",
      ).all<{ backup_id: string; created_at: number; summary_json: string; restored_at: number | null }>();
      return reply({
        backups: rows.results.map(r => ({
          backup_id: r.backup_id,
          created_at: new Date(r.created_at).toISOString(),
          summary: JSON.parse(r.summary_json || "{}"),
          restored_at: r.restored_at ? new Date(r.restored_at).toISOString() : null,
        })),
      });
    } catch {
      return reply({ backups: [] });
    }
  }

  // L6 Owner-only POST mutations (CSRF + fresh MFA step-up required)
  if (req.method !== "POST") return reply({ error: "method_not_allowed" }, 405, { allow: "GET, POST" });
  if (!isOwner) return reply({ error: "owner_required" }, 403);

  const csrf = await consoleCsrfToken(env, session);
  if (
    req.headers.get("Origin") !== new URL(req.url).origin ||
    !timingSafeEqual(req.headers.get("X-Sarn-CSRF") || "", csrf) ||
    req.headers.get("Content-Type")?.split(";")[0] !== "application/json"
  ) {
    return reply({ error: "origin_forbidden" }, 403);
  }
  const writeUntil = Math.min(session.exp, session.totp_at + 900_000);
  if (now >= writeUntil) return reply({ error: "step_up_required" }, 401);

  let body: Record<string, unknown>;
  try {
    const parsed = await readBoundedJson(req, 8192);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return reply({ error: "invalid_body" }, 400);
    }
    body = parsed as Record<string, unknown>;
  } catch (err) {
    if (err instanceof BodyTooLarge) return reply({ error: "body_too_large" }, 413);
    return reply({ error: "invalid_json" }, 400);
  }

  if (!env.SEARCH_DB) return reply({ error: "search_db_not_bound" }, 503);

  if (url.pathname === "/api/admin/system/policy") {
    const current = await loadPolicies(env);
    const nextRetention = body.cron_retention_days !== undefined ? Number(body.cron_retention_days) : current.cron_retention_days;
    const nextDocs = body.default_max_documents !== undefined ? Number(body.default_max_documents) : current.default_max_documents;
    const nextTokens = body.default_max_input_tokens !== undefined ? Number(body.default_max_input_tokens) : current.default_max_input_tokens;

    if (!Number.isInteger(nextRetention) || nextRetention < 7 || nextRetention > 90) {
      return reply({ error: "invalid_cron_retention_days" }, 400);
    }
    if (!Number.isInteger(nextDocs) || nextDocs < 1 || nextDocs > 200) {
      return reply({ error: "invalid_default_max_documents" }, 400);
    }
    if (!Number.isInteger(nextTokens) || nextTokens < 1000 || nextTokens > 500_000) {
      return reply({ error: "invalid_default_max_input_tokens" }, 400);
    }

    const entries: Array<[string, number]> = [
      ["cron_retention_days", nextRetention],
      ["default_max_documents", nextDocs],
      ["default_max_input_tokens", nextTokens],
    ];
    for (const [k, v] of entries) {
      await env.SEARCH_DB.prepare(
        `INSERT INTO system_policies(policy_key, value_json, updated_by, updated_at) VALUES (?, ?, ?, ?)
         ON CONFLICT(policy_key) DO UPDATE SET value_json = excluded.value_json, updated_by = excluded.updated_by, updated_at = excluded.updated_at`,
      )
        .bind(k, JSON.stringify(v), session.sub, now)
        .run();
    }
    await recordActivityEvent(env, {
      path: "_system/policy",
      actorType: "human",
      actorId: session.sub,
      actorLabel,
      channel: "web",
      action: "update",
      summary: `Updated central policy (retention=${nextRetention}d, docs=${nextDocs}, tokens=${nextTokens})`,
    });
    return reply({
      ok: true,
      policies: {
        cron_retention_days: nextRetention,
        default_max_documents: nextDocs,
        default_max_input_tokens: nextTokens,
      },
    });
  }

  if (url.pathname === "/api/admin/system/roles") {
    const action = body.action === "grant" ? "grant" : body.action === "revoke" ? "revoke" : null;
    const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
    if (!action || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 160) {
      return reply({ error: "invalid_role_input" }, 400);
    }
    if (isHumanOwner(env, email)) {
      return reply({ error: "cannot_modify_root_owner" }, 409);
    }
    if (action === "grant") {
      await env.SEARCH_DB.prepare(
        `INSERT INTO admin_role_delegations(email, role, granted_by, granted_at, revoked_at, revoked_by)
         VALUES (?, 'admin', ?, ?, NULL, NULL)
         ON CONFLICT(email) DO UPDATE SET granted_by = excluded.granted_by, granted_at = excluded.granted_at, revoked_at = NULL, revoked_by = NULL`,
      )
        .bind(email, session.sub, now)
        .run();
    } else {
      await env.SEARCH_DB.prepare(
        "UPDATE admin_role_delegations SET revoked_at = ?, revoked_by = ? WHERE email = ? AND revoked_at IS NULL",
      )
        .bind(now, session.sub, email)
        .run();
    }
    await recordActivityEvent(env, {
      path: "_system/roles",
      actorType: "human",
      actorId: session.sub,
      actorLabel,
      channel: "web",
      action: action === "grant" ? "create" : "update",
      summary: `${action === "grant" ? "Granted" : "Revoked"} L5 admin delegation (${maskEmail(email)})`,
    });
    return reply({ ok: true, action, masked_email: maskEmail(email) });
  }

  if (url.pathname === "/api/admin/system/backups") {
    if (!env.WIKI_BUCKET) return reply({ error: "wiki_bucket_not_bound" }, 503);
    const action = body.action === "create" ? "create" : body.action === "restore" ? "restore" : null;
    if (!action) return reply({ error: "invalid_backup_action" }, 400);
    const wikiPrefix = normalizePrefix(env);

    if (action === "create") {
      const policies = await loadPolicies(env);
      const docCount = await env.SEARCH_DB.prepare("SELECT COUNT(*) AS n FROM documents WHERE state = 'active'").first<{ n: number }>().catch(() => ({ n: 0 }));
      const profile = await env.SEARCH_DB.prepare(
        "SELECT provider, model_id, expected_dimensions, enabled, auto_index, daily_token_budget FROM embedding_profiles WHERE profile_id = 'default'",
      ).first<Record<string, unknown>>().catch(() => null);

      const backupId = `bkp_${now.toString(36)}_${crypto.randomUUID().replace(/-/g, "").slice(0, 8)}`;
      const snapshotRef = `${wikiPrefix}_backups/${backupId}.json`;
      const snapshot = {
        version: 1,
        backup_id: backupId,
        created_at: new Date(now).toISOString(),
        policies,
        embedding_profile_meta: profile,
        active_documents: Number(docCount?.n ?? 0),
      };
      await env.WIKI_BUCKET.put(snapshotRef, JSON.stringify(snapshot, null, 2));
      const summary = { active_documents: snapshot.active_documents, has_profile: Boolean(profile) };
      await env.SEARCH_DB.prepare(
        "INSERT INTO system_backups(backup_id, snapshot_ref, created_by, created_at, summary_json) VALUES (?, ?, ?, ?, ?)",
      )
        .bind(backupId, snapshotRef, session.sub, now, JSON.stringify(summary))
        .run();
      await recordActivityEvent(env, {
        path: "_system/backups",
        actorType: "human",
        actorId: session.sub,
        actorLabel,
        channel: "web",
        action: "create",
        summary: `Created metadata backup snapshot ${backupId}`,
      });
      return reply({ ok: true, backup_id: backupId, summary });
    }

    // Restore approved metadata backup (policies only — never touches raw secrets or Wiki Markdown)
    const backupId = typeof body.backup_id === "string" ? body.backup_id.trim() : "";
    if (!/^bkp_[a-z0-9_]{4,40}$/.test(backupId)) return reply({ error: "invalid_backup_id" }, 400);
    const row = await env.SEARCH_DB.prepare("SELECT backup_id, snapshot_ref FROM system_backups WHERE backup_id = ?")
      .bind(backupId)
      .first<{ backup_id: string; snapshot_ref: string }>();
    if (!row) return reply({ error: "backup_not_found" }, 404);
    const obj = await env.WIKI_BUCKET.get(row.snapshot_ref);
    if (!obj) return reply({ error: "backup_snapshot_missing" }, 404);
    const snap = JSON.parse(await obj.text()) as { policies?: Partial<SystemPolicyValues> };
    if (snap.policies) {
      const p = snap.policies;
      const entries: Array<[string, unknown]> = [
        ["cron_retention_days", p.cron_retention_days],
        ["default_max_documents", p.default_max_documents],
        ["default_max_input_tokens", p.default_max_input_tokens],
      ];
      for (const [k, v] of entries) {
        if (typeof v === "number" && Number.isInteger(v)) {
          await env.SEARCH_DB.prepare(
            `INSERT INTO system_policies(policy_key, value_json, updated_by, updated_at) VALUES (?, ?, ?, ?)
             ON CONFLICT(policy_key) DO UPDATE SET value_json = excluded.value_json, updated_by = excluded.updated_by, updated_at = excluded.updated_at`,
          )
            .bind(k, JSON.stringify(v), session.sub, now)
            .run();
        }
      }
    }
    await env.SEARCH_DB.prepare("UPDATE system_backups SET restored_at = ?, restored_by = ? WHERE backup_id = ?")
      .bind(now, session.sub, backupId)
      .run();
    await recordActivityEvent(env, {
      path: "_system/backups",
      actorType: "human",
      actorId: session.sub,
      actorLabel,
      channel: "web",
      action: "restore",
      summary: `Restored central policies from backup ${backupId}`,
    });
    return reply({ ok: true, backup_id: backupId, restored: true });
  }

  return reply({ error: "not_found" }, 404);
}
