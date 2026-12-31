/**
 * SARN — Scoped Reindex Jobs & Preview/Approval Workflow (M5)
 *
 * Requires explicit `index.manage` capability. Dry-run previews NEVER call
 * external embedding providers and return a bounded plan_id + token estimate.
 * Execution requires a matching approved_plan_id bound to the same actor.
 */

import type { Env } from "../types";
import { isFeatureEnabled, normalizeFolderPrefix, type PrincipalContext } from "../policy/access";
import { estimateTokens } from "./markdown";
import { indexDocumentFromR2, reconcileCatalog } from "./indexer";
import { buildGenerationId } from "./embedding";
import type { ServiceResult } from "./catalog";

const PLAN_TTL_MS = 15 * 60 * 1000;
const DEFAULT_MAX_DOCS = 50;
const HARD_MAX_DOCS = 200;
const DEFAULT_MAX_TOKENS = 100_000;
const HARD_MAX_TOKENS = 500_000;

export async function submitReindex(
  env: Env,
  principal: PrincipalContext,
  input: {
    mode?: string;
    prefix?: string;
    dry_run?: boolean;
    max_documents?: number;
    max_input_tokens?: number;
    idempotency_key?: string;
    approved_plan_id?: string;
  },
): Promise<ServiceResult<Record<string, unknown>>> {
  if (!env.SEARCH_DB || !env.WIKI_BUCKET) {
    return { ok: false, status: 503, error: "storage_unavailable", message: "SEARCH_DB or WIKI_BUCKET not bound" };
  }

  const mode = input.mode ?? "stale";
  if (mode !== "missing" && mode !== "stale" && mode !== "rebuild") {
    return { ok: false, status: 400, error: "invalid_mode", message: "mode must be missing, stale, or rebuild" };
  }

  const prefix = normalizeFolderPrefix(input.prefix);
  if (prefix === null) {
    return { ok: false, status: 400, error: "invalid_prefix", message: "Invalid or protected prefix" };
  }
  if (
    principal.role === "agent" &&
    principal.allowedPrefixes &&
    principal.allowedPrefixes.length > 0 &&
    (!prefix || !principal.allowedPrefixes.some((p) => prefix.startsWith(p)))
  ) {
    return { ok: false, status: 403, error: "prefix_forbidden", message: "Prefix outside authorized scope" };
  }

  const maxDocs = input.max_documents ?? DEFAULT_MAX_DOCS;
  const maxTokens = input.max_input_tokens ?? DEFAULT_MAX_TOKENS;
  if (!Number.isInteger(maxDocs) || maxDocs < 1 || maxDocs > HARD_MAX_DOCS) {
    return { ok: false, status: 400, error: "invalid_max_documents", message: `max_documents must be 1..${HARD_MAX_DOCS}` };
  }
  if (!Number.isInteger(maxTokens) || maxTokens < 100 || maxTokens > HARD_MAX_TOKENS) {
    return { ok: false, status: 400, error: "invalid_max_input_tokens", message: `max_input_tokens must be 100..${HARD_MAX_TOKENS}` };
  }

  const dryRun = input.dry_run !== false;
  const now = Date.now();
  const vectorEnabled = isFeatureEnabled(env.SEARCH_VECTOR) && Boolean(env.WIKI_VECTORIZE);
  const profileRow = vectorEnabled
    ? await env.SEARCH_DB.prepare(
        "SELECT provider, model_id, expected_dimensions, upstream_identity, enabled FROM embedding_profiles WHERE profile_id = 'default'",
      )
        .first<{
          provider: string;
          model_id: string;
          expected_dimensions: number;
          upstream_identity: string | null;
          enabled: number;
        }>()
        .catch(() => null)
    : null;
  const targetGeneration =
    profileRow && profileRow.enabled
      ? buildGenerationId(
          profileRow.provider,
          profileRow.model_id,
          profileRow.expected_dimensions,
          profileRow.upstream_identity,
        )
      : null;

  // Compute target set strictly within scope without invoking any embedding provider.
  const where = ["state = 'active'", "visibility = 'shared'"];
  const binds: (string | number)[] = [];
  if (prefix) {
    where.push("SUBSTR(path, 1, ?) = ?");
    binds.push(prefix.length, prefix);
  }
  if (mode === "missing") {
    where.push("indexed_revision = 0");
  } else if (mode === "stale") {
    if (targetGeneration) {
      where.push(
        "(index_state IN ('pending','stale','failed') OR vector_state IN ('none','pending','failed') OR (vector_state != 'accepted' AND (vector_generation IS NULL OR vector_generation != ?)))",
      );
      binds.push(targetGeneration);
    } else {
      where.push("index_state IN ('pending','stale','failed')");
    }
  }

  const stmt = env.SEARCH_DB.prepare(
    `SELECT path, size_bytes FROM documents WHERE ${where.join(" AND ")} ORDER BY updated_at DESC LIMIT ?`,
  );
  const candidates = await stmt.bind(...binds, maxDocs).all<{ path: string; size_bytes: number }>();

  let estimatedTokens = 0;
  const selectedPaths: string[] = [];
  for (const row of candidates.results) {
    const est = estimateTokens("x".repeat(Math.max(1, row.size_bytes)));
    if (estimatedTokens + est > maxTokens && selectedPaths.length > 0) break;
    estimatedTokens += est;
    selectedPaths.push(row.path);
  }

  if (dryRun) {
    const planId = `plan_reindex_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
    const expiresAt = now + PLAN_TTL_MS;
    await env.SEARCH_DB.prepare(
      `INSERT INTO action_plans(plan_id, kind, actor_id, manifest_json, expires_at, created_at)
       VALUES (?, 'reindex', ?, ?, ?, ?)`,
    )
      .bind(
        planId,
        principal.actor,
        JSON.stringify({ mode, prefix, maxDocs, maxTokens, estimatedTokens, count: selectedPaths.length }),
        expiresAt,
        now,
      )
      .run();

    return {
      ok: true,
      data: {
        dry_run: true,
        plan_id: planId,
        expires_at: new Date(expiresAt).toISOString(),
        scope_prefix: prefix,
        mode,
        ...(targetGeneration ? { generation: targetGeneration } : {}),
        estimated_documents: selectedPaths.length,
        estimated_input_tokens: estimatedTokens,
      },
    };
  }

  // Execution path requires a valid, unexpired approved_plan_id bound to this actor.
  if (!input.approved_plan_id) {
    return { ok: false, status: 400, error: "approval_required", message: "Execute requires approved_plan_id from dry_run" };
  }

  if (input.idempotency_key) {
    const existingJob = await env.SEARCH_DB.prepare(
      "SELECT job_id, status, processed_count, failed_count FROM index_jobs WHERE idempotency_key = ? AND requested_by = ?",
    )
      .bind(input.idempotency_key, principal.actor)
      .first<{ job_id: string; status: string; processed_count: number; failed_count: number }>();
    if (existingJob) {
      return { ok: true, data: { ...existingJob, idempotent_replay: true } };
    }
  }

  const plan = await env.SEARCH_DB.prepare(
    "SELECT plan_id, actor_id, manifest_json, expires_at, consumed_at FROM action_plans WHERE plan_id = ? AND kind = 'reindex'",
  )
    .bind(input.approved_plan_id)
    .first<{ plan_id: string; actor_id: string; manifest_json: string; expires_at: number; consumed_at: number | null }>();

  if (!plan || plan.actor_id !== principal.actor || plan.consumed_at !== null || plan.expires_at <= now) {
    return { ok: false, status: 409, error: "invalid_or_expired_plan", message: "Plan is missing, expired, or already used" };
  }

  const claim = await env.SEARCH_DB.prepare(
    "UPDATE action_plans SET consumed_at = ? WHERE plan_id = ? AND consumed_at IS NULL",
  )
    .bind(now, plan.plan_id)
    .run();
  if (!claim.meta.changes) {
    return { ok: false, status: 409, error: "plan_already_consumed", message: "Plan was already executed" };
  }

  const jobId = `job_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
  await env.SEARCH_DB.prepare(
    `INSERT INTO index_jobs(
       job_id, idempotency_key, requested_by, scope_prefix, mode, max_documents, max_input_tokens,
       generation, status, processed_count, failed_count, estimated_tokens, created_at, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'running', 0, 0, ?, ?, ?)`,
  )
    .bind(
      jobId,
      input.idempotency_key ?? null,
      principal.actor,
      prefix,
      mode,
      maxDocs,
      maxTokens,
      targetGeneration,
      estimatedTokens,
      now,
      now,
    )
    .run();

  let processed = 0;
  let failed = 0;
  let vectorAccepted = 0;
  let vectorReady = 0;
  let vectorFailed = 0;
  const errorCodes = new Set<string>();
  if (mode === "missing" && selectedPaths.length === 0) {
    const rec = await reconcileCatalog(env, { prefix, maxDocuments: maxDocs, resetCursor: true });
    processed = rec.indexed;
  } else {
    for (const p of selectedPaths) {
      let succeeded = false;
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const res = await indexDocumentFromR2(env, p);
          if (res.vector_state === "accepted") vectorAccepted++;
          else if (res.vector_state === "ready") vectorReady++;
          else if (res.vector_state === "failed") {
            if (attempt === 0) continue;
            vectorFailed++;
            const docErr = await env.SEARCH_DB.prepare("SELECT last_error FROM documents WHERE path = ? AND state = 'active' LIMIT 1")
              .bind(p)
              .first<{ last_error: string | null }>()
              .catch(() => null);
            errorCodes.add(docErr?.last_error || "vector_embed_failed");
          }
          processed++;
          succeeded = true;
          break;
        } catch (err) {
          if (attempt === 1) {
            failed++;
            const code = err instanceof Error ? err.message : "index_failed";
            errorCodes.add(/^[a-z0-9_]+$/.test(code) ? code : "index_failed");
          }
        }
      }
      if (!succeeded && failed === 0) failed++;
    }
  }

  const sanitizedError = errorCodes.size > 0 ? Array.from(errorCodes).slice(0, 5).join(",") : null;
  const finalStatus =
    failed === 0 && vectorFailed === 0
      ? "succeeded"
      : processed > 0
        ? "partial"
        : "failed";
  await env.SEARCH_DB.prepare(
    "UPDATE index_jobs SET status = ?, processed_count = ?, failed_count = ?, sanitized_error = ?, updated_at = ? WHERE job_id = ?",
  )
    .bind(finalStatus, processed, failed, sanitizedError, Date.now(), jobId)
    .run();

  return {
    ok: true,
    data: {
      job_id: jobId,
      status: finalStatus,
      ...(targetGeneration ? { generation: targetGeneration } : {}),
      processed_count: processed,
      failed_count: failed,
      vector_accepted_count: vectorAccepted,
      vector_ready_count: vectorReady,
      vector_failed_count: vectorFailed,
      ...(sanitizedError ? { sanitized_error: sanitizedError } : {}),
      estimated_tokens: estimatedTokens,
    },
  };
}

export async function getIndexJob(
  env: Env,
  principal: PrincipalContext,
  jobId: string,
): Promise<ServiceResult<Record<string, unknown>>> {
  if (!env.SEARCH_DB) {
    return { ok: false, status: 503, error: "search_db_not_bound", message: "SEARCH_DB is not bound" };
  }
  const row = await env.SEARCH_DB.prepare("SELECT * FROM index_jobs WHERE job_id = ?")
    .bind(jobId)
    .first<Record<string, unknown>>();
  if (!row || (principal.role !== "human" && row.requested_by !== principal.actor)) {
    return { ok: false, status: 404, error: "not_found", message: "Job not found" };
  }
  return {
    ok: true,
    data: {
      job_id: row.job_id,
      status: row.status,
      mode: row.mode,
      scope_prefix: row.scope_prefix,
      processed_count: row.processed_count,
      failed_count: row.failed_count,
      estimated_tokens: row.estimated_tokens,
      sanitized_error: row.sanitized_error ?? null,
      created_at: new Date(Number(row.created_at)).toISOString(),
      updated_at: new Date(Number(row.updated_at)).toISOString(),
    },
  };
}

export async function cancelIndexJob(
  env: Env,
  principal: PrincipalContext,
  jobId: string,
): Promise<ServiceResult<{ job_id: string; status: string }>> {
  if (!env.SEARCH_DB) {
    return { ok: false, status: 503, error: "search_db_not_bound", message: "SEARCH_DB is not bound" };
  }
  const row = await env.SEARCH_DB.prepare("SELECT job_id, requested_by, status FROM index_jobs WHERE job_id = ?")
    .bind(jobId)
    .first<{ job_id: string; requested_by: string; status: string }>();
  if (!row || (principal.role !== "human" && row.requested_by !== principal.actor)) {
    return { ok: false, status: 404, error: "not_found", message: "Job not found" };
  }
  if (row.status === "succeeded" || row.status === "failed" || row.status === "cancelled") {
    return { ok: true, data: { job_id: row.job_id, status: row.status } };
  }
  await env.SEARCH_DB.prepare("UPDATE index_jobs SET status = 'cancelled', updated_at = ? WHERE job_id = ?")
    .bind(Date.now(), jobId)
    .run();
  return { ok: true, data: { job_id: row.job_id, status: "cancelled" } };
}
