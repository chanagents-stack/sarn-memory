/**
 * SARN — Admin Console read-only routes (Wave A / T2).
 *
 * Human L5/L6 session only. Any Authorization header (Agent Bearer, legacy key,
 * OAuth token) is rejected regardless of preset or add-ons. Nothing here
 * mutates state, calls an embedding provider, or creates a job; responses
 * carry counts, flags and sanitized codes — never secrets, note content or
 * upstream error bodies.
 */

import type { D1DatabaseLike, Env, SessionPayload } from "../types";
import { isFeatureEnabled } from "../policy/access";
import { isHumanAdmin, isHumanOwner } from "../policy/rbac";
import { buildGenerationId, type EmbeddingProfileRecord } from "../services/embedding";
import { getAdminIndexJobDetail } from "../services/jobs";
import { consoleCsrfToken } from "./index-admin.routes";

const JOB_STATUSES = new Set([
  "queued", "accepted", "pending", "running", "succeeded", "partial", "failed", "cancel_requested", "cancelled",
]);
const MAX_JOB_PAGE = 50;
const DEFAULT_JOB_PAGE = 20;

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

type Role = "owner" | "admin";

function authorize(req: Request, env: Env, session: SessionPayload | null): Response | Role {
  if (req.headers.has("Authorization") || !session) return reply({ error: "login_required" }, 401);
  if (!session.mfa_verified || !session.totp_at || session.totp_at > Date.now()) {
    return reply({ error: "reauthenticate" }, 401);
  }
  if (!env.SESSION_SECRET || !session.google_sub || !isHumanAdmin(env, session.sub)) {
    return reply({ error: "admin_required" }, 403);
  }
  return isHumanOwner(env, session.sub) ? "owner" : "admin";
}

const iso = (ms: number | null | undefined) => (typeof ms === "number" && Number.isFinite(ms) && ms > 0 ? new Date(ms).toISOString() : null);

/** Reduces an actor id to a display label: email local part or a bounded agent id. */
export function safeActorLabel(actor: unknown): string {
  const raw = typeof actor === "string" ? actor : "";
  const base = raw.includes("@") ? raw.split("@")[0] : raw;
  return base.replace(/[^\w.\-]/g, "").slice(0, 64) || "unknown";
}

async function safeFirst<T>(db: D1DatabaseLike, sql: string, ...binds: (string | number)[]): Promise<T | null | undefined> {
  try {
    const stmt = db.prepare(sql);
    return await (binds.length ? stmt.bind(...binds) : stmt).first<T>();
  } catch {
    return undefined; // table missing / binding error → unknown
  }
}

async function safeAll<T>(db: D1DatabaseLike, sql: string, ...binds: (string | number)[]): Promise<T[] | undefined> {
  try {
    const stmt = db.prepare(sql);
    return (await (binds.length ? stmt.bind(...binds) : stmt).all<T>()).results;
  } catch {
    return undefined;
  }
}

async function consoleStatus(env: Env, role: Role) {
  const db = env.SEARCH_DB;
  const flags = {
    SEARCH_CATALOG: isFeatureEnabled(env.SEARCH_CATALOG),
    AUTO_INDEX: isFeatureEnabled(env.AUTO_INDEX),
    SEARCH_VECTOR: isFeatureEnabled(env.SEARCH_VECTOR),
  };
  const bindings_status = {
    search_db: Boolean(db),
    wiki_bucket: Boolean(env.WIKI_BUCKET),
    wiki_vectorize: Boolean(env.WIKI_VECTORIZE),
    workers_ai: Boolean(env.AI),
    credential_store: Boolean(env.NINEROUTER_CREDENTIAL_MASTER),
  };

  type Counts = { total: number; ready: number; pending: number; stale: number; partial: number; failed: number };
  type VCounts = { none: number; pending: number; accepted: number; ready: number; failed: number };
  let counts: Counts | null = null;
  let vcounts: VCounts | null = null;
  let reconcile: { last_completed_at: number | null; last_status: string | null; r2_cursor: string | null; scanned_count: number; repaired_count: number; last_started_at: number | null } | null | undefined;
  let activeGeneration: string | null = null;
  let outbox: { pending: number; processing: number; failed: number; dlq: number; oldest_pending_at: string | null } | null = null;
  let cron: Record<string, unknown> | null = null;
  let profile: EmbeddingProfileRecord | null | undefined;
  let providerTest: { status: string; tested_at: string | null; latency_ms: number | null; error_code: string | null } | null = null;

  if (db) {
    // One aggregate query (no per-row scan in the Worker) over shared, active documents.
    const rows = await safeAll<{ index_state: string; vector_state: string | null; n: number }>(db,
      `SELECT index_state, COALESCE(vector_state, 'none') AS vector_state, COUNT(*) AS n
       FROM documents WHERE state = 'active' AND visibility = 'shared'
       GROUP BY index_state, COALESCE(vector_state, 'none')`);
    if (rows) {
      counts = { total: 0, ready: 0, pending: 0, stale: 0, partial: 0, failed: 0 };
      vcounts = { none: 0, pending: 0, accepted: 0, ready: 0, failed: 0 };
      for (const r of rows) {
        const n = Number(r.n) || 0;
        counts.total += n;
        if (r.index_state in counts && r.index_state !== "total") counts[r.index_state as keyof Counts] += n;
        const vs = (r.vector_state || "none") as keyof VCounts;
        if (vs in vcounts) vcounts[vs] += n;
      }
    }
    reconcile = await safeFirst(db,
      "SELECT last_completed_at, last_status, r2_cursor, scanned_count, repaired_count, last_started_at FROM reconcile_state WHERE scope_key = 'global'");
    const gen = await safeFirst<{ generation: string }>(db, "SELECT generation FROM model_generations WHERE state = 'active' LIMIT 1");
    activeGeneration = gen?.generation ?? null;

    const ob = await safeAll<{ state: string; n: number; oldest: number | null }>(db,
      `SELECT state, COUNT(*) AS n, MIN(created_at) AS oldest FROM index_outbox
       WHERE state IN ('pending','processing','failed','dlq') GROUP BY state`);
    if (ob) {
      outbox = { pending: 0, processing: 0, failed: 0, dlq: 0, oldest_pending_at: null };
      for (const r of ob) {
        if (r.state === "pending" || r.state === "processing" || r.state === "failed" || r.state === "dlq") outbox[r.state] = Number(r.n) || 0;
        if (r.state === "pending") outbox.oldest_pending_at = iso(r.oldest);
      }
    }

    const run = await safeFirst<Record<string, number | string | null>>(db,
      "SELECT * FROM cron_runs ORDER BY started_at DESC LIMIT 1");
    if (run) {
      cron = {
        started_at: iso(run.started_at as number),
        finished_at: iso(run.finished_at as number | null),
        duration_ms: run.duration_ms ?? null,
        status: run.status,
        skip_reason: run.skip_reason ?? null,
        error_code: run.error_code ?? null,
        vector_embed_allowed: Boolean(run.vector_embed_allowed),
        outbox: { processed: run.outbox_processed ?? 0, failed: run.outbox_failed ?? 0, dlq: run.outbox_dlq ?? 0 },
        reconcile: {
          scanned: run.reconcile_scanned ?? 0,
          indexed: run.reconcile_indexed ?? 0,
          deleted: run.reconcile_deleted ?? 0,
          completed_pass: run.reconcile_completed_pass === null || run.reconcile_completed_pass === undefined ? null : Boolean(run.reconcile_completed_pass),
        },
        vectors: { checked: run.vectors_checked ?? 0, promoted: run.vectors_promoted ?? 0 },
      };
    }
    profile = await safeFirst<EmbeddingProfileRecord>(db, "SELECT * FROM embedding_profiles WHERE profile_id = 'default'");
    const ptest = await safeFirst<{ status: string; tested_at: number; latency_ms: number | null; error_code: string | null }>(
      db,
      "SELECT status, tested_at, latency_ms, error_code FROM provider_test_runs ORDER BY tested_at DESC LIMIT 1",
    );
    if (ptest) {
      providerTest = {
        status: ptest.status,
        tested_at: iso(ptest.tested_at),
        latency_ms: ptest.latency_ms ?? null,
        error_code: ptest.error_code ?? null,
      };
    }
  }

  const catalogComplete = reconcile
    ? reconcile.last_status === "completed" && Boolean(reconcile.last_completed_at) && !reconcile.r2_cursor
    : null;

  return {
    checked_at: new Date().toISOString(),
    role,
    flags,
    bindings_status,
    catalog: {
      available: counts !== null,
      complete: counts === null ? null : catalogComplete,
      counts,
      last_reconciled_at: iso(reconcile?.last_completed_at ?? null),
      last_reconcile_started_at: iso(reconcile?.last_started_at ?? null),
      reconcile_status: reconcile?.last_status ?? null,
    },
    vector: {
      enabled: flags.SEARCH_VECTOR && bindings_status.wiki_vectorize,
      active_generation: activeGeneration,
      counts: vcounts,
    },
    outbox,
    cron_last_run: cron,
    cron_schedule: "*/15 * * * *",
    provider: profile
      ? {
          configured: true,
          provider: profile.provider,
          model_id: profile.model_id,
          dimensions: profile.expected_dimensions,
          enabled: Boolean(profile.enabled),
          auto_index: Boolean(profile.auto_index),
          daily_token_budget: profile.daily_token_budget,
          generation: buildGenerationId(profile.provider, profile.model_id, profile.expected_dimensions, profile.upstream_identity),
          updated_at: iso(profile.updated_at),
        }
      : { configured: false },
    provider_test: providerTest,
  };
}

function decodeCursor(raw: string): { at: number; id: string } | null {
  try {
    const text = atob(raw.replace(/-/g, "+").replace(/_/g, "/"));
    const m = /^(\d{1,16}):([A-Za-z0-9_.:-]{1,128})$/.exec(text);
    return m ? { at: Number(m[1]), id: m[2] } : null;
  } catch {
    return null;
  }
}

const encodeCursor = (at: number, id: string) =>
  btoa(`${at}:${id}`).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

async function listJobs(env: Env, url: URL): Promise<Response> {
  const db = env.SEARCH_DB;
  if (!db) return reply({ error: "search_db_not_bound" }, 503);
  const status = url.searchParams.get("status") || "";
  if (status && !JOB_STATUSES.has(status)) return reply({ error: "invalid_status" }, 400);
  const rawLimit = Number(url.searchParams.get("limit") || DEFAULT_JOB_PAGE);
  const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(MAX_JOB_PAGE, Math.trunc(rawLimit))) : DEFAULT_JOB_PAGE;
  const rawCursor = url.searchParams.get("cursor");
  const cursor = rawCursor ? decodeCursor(rawCursor) : null;
  if (rawCursor && !cursor) return reply({ error: "invalid_cursor" }, 400);

  const where = ["status != 'preview'"];
  const binds: (string | number)[] = [];
  if (status) { where.push("status = ?"); binds.push(status); }
  if (cursor) {
    where.push("(created_at < ? OR (created_at = ? AND job_id < ?))");
    binds.push(cursor.at, cursor.at, cursor.id);
  }
  binds.push(limit + 1);
  const rows = await safeAll<Record<string, unknown>>(db,
    `SELECT job_id, requested_by, scope_prefix, mode, max_documents, max_input_tokens, generation, status,
            processed_count, failed_count, estimated_tokens, sanitized_error, created_at, updated_at
     FROM index_jobs WHERE ${where.join(" AND ")}
     ORDER BY created_at DESC, job_id DESC LIMIT ?`, ...binds);
  if (!rows) return reply({ error: "jobs_unavailable" }, 503);
  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  return reply({
    jobs: page.map(r => ({
      job_id: r.job_id,
      status: r.status,
      mode: r.mode,
      scope_prefix: r.scope_prefix,
      requested_by: safeActorLabel(r.requested_by),
      max_documents: r.max_documents,
      max_input_tokens: r.max_input_tokens,
      generation: r.generation ?? null,
      processed_count: r.processed_count,
      failed_count: r.failed_count,
      estimated_tokens: r.estimated_tokens,
      sanitized_error: typeof r.sanitized_error === "string" ? r.sanitized_error.slice(0, 80) : null,
      created_at: iso(Number(r.created_at)),
      updated_at: iso(Number(r.updated_at)),
    })),
    next_cursor: rows.length > limit && last ? encodeCursor(Number(last.created_at), String(last.job_id)) : null,
  });
}

export async function handleConsoleAdmin(
  req: Request,
  env: Env,
  session: SessionPayload | null,
  url: URL,
): Promise<Response> {
  const role = authorize(req, env, session);
  if (role instanceof Response) return role;
  if (req.method !== "GET" && req.method !== "HEAD") return reply({ error: "method_not_allowed" }, 405, { allow: "GET" });

  switch (url.pathname) {
    case "/api/admin/console/me":
      return reply({
        role,
        sections: {
          overview: true,
          keys: true,
          index: true,
          embedding: true,
          wiki_admin: isFeatureEnabled(env.HISTORY_TOOLS) || isFeatureEnabled(env.TRASH_TOOLS),
          system: true,
        },
        csrf: await consoleCsrfToken(env, session!),
        writeUntil: Math.min(session!.exp, (session!.totp_at ?? 0) + 900_000),
      });
    case "/api/admin/console/status":
      return reply(await consoleStatus(env, role));
    case "/api/admin/index/jobs":
      return listJobs(env, url);
    case "/api/admin/index/job": {
      const jobId = url.searchParams.get("job_id") || "";
      if (!/^[A-Za-z0-9_.:-]{1,128}$/.test(jobId)) return reply({ error: "invalid_job_id" }, 400);
      if (!env.SEARCH_DB) return reply({ error: "search_db_not_bound" }, 503);
      try {
        const result = await getAdminIndexJobDetail(env, { actor: session!.sub, role: "human" }, jobId);
        if (!result.ok) return reply({ error: result.error }, result.status);
        return reply(result.data);
      } catch {
        return reply({ error: "jobs_unavailable" }, 503);
      }
    }
    default:
      return reply({ error: "not_found" }, 404);
  }
}
