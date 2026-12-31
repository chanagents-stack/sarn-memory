/**
 * SARN — Scoped Reindex Jobs & Preview/Approval Workflow (M5)
 *
 * Requires explicit `index.manage` capability. Dry-run previews NEVER call
 * external embedding providers and return a bounded plan_id + token estimate.
 * Execution requires a matching approved_plan_id bound to the same actor.
 */

import type { Env } from "../types";
import { isFeatureEnabled, isIndexableWikiPath, normalizeFolderPrefix, type PrincipalContext } from "../policy/access";
import { normalizePrefix } from "../middleware/path-guard";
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

// ---------------------------------------------------------------------------
// Wave B (T3): Safe manifest-bound durable jobs for Admin Manual Index
// ---------------------------------------------------------------------------

export type AdminIndexOperation = "catalog_scan" | "vector_stale" | "vector_rebuild";

interface ManifestItem {
  path: string;
  doc_id: string | null;
  expected_etag: string | null;
  expected_revision: number | null;
  size_bytes: number;
  estimated_tokens: number;
}

interface AdminManifest {
  version: 2;
  operation: AdminIndexOperation;
  prefix: string;
  max_documents: number;
  max_input_tokens: number;
  generation: string | null;
  estimated_tokens: number;
  oversized_skipped: number;
  items: ManifestItem[];
}

const JOB_LEASE_MS = 60_000;

function operationToLegacyMode(op: AdminIndexOperation): "reconcile" | "stale" | "rebuild" {
  if (op === "catalog_scan") return "reconcile";
  if (op === "vector_rebuild") return "rebuild";
  return "stale";
}

async function appendJobEvent(
  env: Env,
  jobId: string,
  level: "info" | "warn" | "error",
  code: string,
  message: string,
): Promise<void> {
  if (!env.SEARCH_DB) return;
  try {
    const last = await env.SEARCH_DB.prepare("SELECT MAX(seq) AS s FROM index_job_events WHERE job_id = ?")
      .bind(jobId)
      .first<{ s: number | null }>();
    const seq = (last?.s ?? 0) + 1;
    const eventId = `jev_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
    await env.SEARCH_DB.prepare(
      "INSERT INTO index_job_events(event_id, job_id, seq, level, code, message, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
    )
      .bind(eventId, jobId, seq, level, code.slice(0, 64), message.slice(0, 240), Date.now())
      .run();
  } catch {
    // Best-effort event logging if table not yet migrated.
  }
}

async function resolveTargetGeneration(env: Env): Promise<string | null> {
  if (!env.SEARCH_DB) return null;
  const vectorEnabled = isFeatureEnabled(env.SEARCH_VECTOR) && Boolean(env.WIKI_VECTORIZE);
  if (!vectorEnabled) return null;
  const profileRow = await env.SEARCH_DB.prepare(
    "SELECT provider, model_id, expected_dimensions, upstream_identity, enabled FROM embedding_profiles WHERE profile_id = 'default'",
  )
    .first<{
      provider: string;
      model_id: string;
      expected_dimensions: number;
      upstream_identity: string | null;
      enabled: number;
    }>()
    .catch(() => null);
  if (!profileRow || !profileRow.enabled) return null;
  return buildGenerationId(
    profileRow.provider,
    profileRow.model_id,
    profileRow.expected_dimensions,
    profileRow.upstream_identity,
  );
}

async function isRetiredOrTrashed(env: Env, relativePath: string, etag?: string): Promise<boolean> {
  if (!env.SEARCH_DB) return false;
  if (etag) {
    const retired = await env.SEARCH_DB.prepare(
      "SELECT 1 AS x FROM retired_paths WHERE path = ? AND retired_etag = ? LIMIT 1",
    )
      .bind(relativePath, etag)
      .first<{ x: number }>()
      .catch(() => null);
    if (retired) return true;
  }
  const trashed = await env.SEARCH_DB.prepare(
    "SELECT source_etag FROM trash_records WHERE original_path = ? AND state = 'trashed' ORDER BY deleted_at DESC LIMIT 1",
  )
    .bind(relativePath)
    .first<{ source_etag: string | null }>()
    .catch(() => null);
  if (trashed && (!etag || !trashed.source_etag || trashed.source_etag === etag)) return true;
  return false;
}

export async function previewAdminIndexJob(
  env: Env,
  principal: PrincipalContext,
  input: {
    operation?: string;
    prefix?: string;
    max_documents?: number;
    max_input_tokens?: number;
    generation?: string;
  },
): Promise<ServiceResult<Record<string, unknown>>> {
  if (!env.SEARCH_DB || !env.WIKI_BUCKET) {
    return { ok: false, status: 503, error: "storage_unavailable", message: "SEARCH_DB or WIKI_BUCKET not bound" };
  }

  const operation = input.operation as AdminIndexOperation;
  if (operation !== "catalog_scan" && operation !== "vector_stale" && operation !== "vector_rebuild") {
    return { ok: false, status: 400, error: "invalid_operation", message: "operation must be catalog_scan, vector_stale, or vector_rebuild" };
  }

  const prefix = normalizeFolderPrefix(input.prefix);
  if (prefix === null) {
    return { ok: false, status: 400, error: "invalid_prefix", message: "Invalid or protected prefix" };
  }

  const maxDocs = input.max_documents ?? DEFAULT_MAX_DOCS;
  const maxTokens = input.max_input_tokens ?? DEFAULT_MAX_TOKENS;
  if (!Number.isInteger(maxDocs) || maxDocs < 1 || maxDocs > HARD_MAX_DOCS) {
    return { ok: false, status: 400, error: "invalid_max_documents", message: `max_documents must be 1..${HARD_MAX_DOCS}` };
  }
  if (!Number.isInteger(maxTokens) || maxTokens < 100 || maxTokens > HARD_MAX_TOKENS) {
    return { ok: false, status: 400, error: "invalid_max_input_tokens", message: `max_input_tokens must be 100..${HARD_MAX_TOKENS}` };
  }

  let targetGeneration: string | null = null;
  if (operation !== "catalog_scan") {
    targetGeneration = await resolveTargetGeneration(env);
    if (!targetGeneration) {
      return { ok: false, status: 503, error: "vector_not_ready", message: "Vector search or enabled embedding profile is not configured" };
    }
    if (input.generation && input.generation !== targetGeneration) {
      return { ok: false, status: 409, error: "generation_mismatch", message: "Requested generation does not match active profile" };
    }
  }

  const candidates: ManifestItem[] = [];
  const warnings: string[] = [];

  if (operation === "catalog_scan") {
    // Enumerate authorized Markdown objects directly from R2 (works even when D1 documents is empty).
    // Never invokes any external embedding provider.
    const wikiPrefix = normalizePrefix(env);
    const fullPrefix = `${wikiPrefix}${prefix}`;
    let cursor: string | undefined;
    let guard = 0;
    while (candidates.length < maxDocs && guard < 10) {
      guard++;
      const listed = await env.WIKI_BUCKET.list({
        prefix: fullPrefix,
        limit: 200,
        ...(cursor ? { cursor } : {}),
      });
      for (const obj of listed.objects) {
        if (candidates.length >= maxDocs) break;
        if (!obj.key.startsWith(wikiPrefix)) continue;
        const rel = obj.key.slice(wikiPrefix.length);
        if (!isIndexableWikiPath(rel)) continue;
        if (await isRetiredOrTrashed(env, rel, obj.etag)) continue;

        const existing = await env.SEARCH_DB.prepare(
          "SELECT doc_id, etag, revision, index_state FROM documents WHERE path = ? AND state = 'active' LIMIT 1",
        )
          .bind(rel)
          .first<{ doc_id: string; etag: string | null; revision: number; index_state: string }>();

        const needsCatalog =
          !existing ||
          existing.index_state !== "ready" ||
          (obj.etag && existing.etag !== obj.etag);
        if (!needsCatalog) continue;

        const sizeBytes = Math.max(1, obj.size || 0);
        const est = estimateTokens("x".repeat(sizeBytes));
        candidates.push({
          path: rel,
          doc_id: existing?.doc_id ?? null,
          expected_etag: obj.etag ?? null,
          expected_revision: existing?.revision ?? null,
          size_bytes: sizeBytes,
          estimated_tokens: est,
        });
      }
      if (!listed.truncated || !listed.cursor) break;
      cursor = listed.cursor;
    }
  } else {
    const where = ["state = 'active'", "visibility = 'shared'"];
    const binds: (string | number)[] = [];
    if (prefix) {
      where.push("SUBSTR(path, 1, ?) = ?");
      binds.push(prefix.length, prefix);
    }
    if (operation === "vector_stale") {
      where.push(
        "(vector_state IN ('none','pending','failed') OR (vector_state != 'accepted' AND (vector_generation IS NULL OR vector_generation != ?)))",
      );
      binds.push(targetGeneration!);
    }
    const rows = await env.SEARCH_DB.prepare(
      `SELECT doc_id, path, etag, revision, size_bytes FROM documents WHERE ${where.join(" AND ")} ORDER BY updated_at DESC LIMIT ?`,
    )
      .bind(...binds, maxDocs)
      .all<{ doc_id: string; path: string; etag: string | null; revision: number; size_bytes: number }>();

    for (const r of rows.results) {
      const sizeBytes = Math.max(1, r.size_bytes || 0);
      candidates.push({
        path: r.path,
        doc_id: r.doc_id,
        expected_etag: r.etag ?? null,
        expected_revision: r.revision,
        size_bytes: sizeBytes,
        estimated_tokens: estimateTokens("x".repeat(sizeBytes)),
      });
    }
  }

  // Enforce strict token budget — NEVER allow even the first oversized document to bypass maxTokens.
  let estimatedTokens = 0;
  let oversizedSkipped = 0;
  const selected: ManifestItem[] = [];
  for (const item of candidates) {
    if (item.estimated_tokens > maxTokens) {
      oversizedSkipped++;
      continue;
    }
    if (estimatedTokens + item.estimated_tokens > maxTokens) break;
    estimatedTokens += item.estimated_tokens;
    selected.push(item);
  }

  if (candidates.length > 0 && selected.length === 0 && oversizedSkipped > 0) {
    return {
      ok: false,
      status: 400,
      error: "document_exceeds_token_budget",
      message: "All matching documents exceed max_input_tokens",
    };
  }
  if (oversizedSkipped > 0) {
    warnings.push(`skipped_${oversizedSkipped}_oversized_documents`);
  }
  if (operation === "vector_rebuild") {
    warnings.push("owner_rebuild_preserves_previous_generation_until_verified");
  }

  const now = Date.now();
  const expiresAt = now + PLAN_TTL_MS;
  const planId = `plan_idx_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
  const manifest: AdminManifest = {
    version: 2,
    operation,
    prefix,
    max_documents: maxDocs,
    max_input_tokens: maxTokens,
    generation: targetGeneration,
    estimated_tokens: estimatedTokens,
    oversized_skipped: oversizedSkipped,
    items: selected,
  };

  await env.SEARCH_DB.prepare(
    `INSERT INTO action_plans(plan_id, kind, actor_id, manifest_json, expires_at, created_at)
     VALUES (?, 'reindex', ?, ?, ?, ?)`,
  )
    .bind(planId, principal.actor, JSON.stringify(manifest), expiresAt, now)
    .run();

  return {
    ok: true,
    data: {
      plan_id: planId,
      operation,
      scope_prefix: prefix,
      generation: targetGeneration,
      expires_at: new Date(expiresAt).toISOString(),
      estimated_input_tokens: estimatedTokens,
      manifest_summary: {
        total_documents: selected.length,
        oversized_skipped: oversizedSkipped,
        sample_paths: selected.slice(0, 10).map(i => i.path),
      },
      warnings,
    },
  };
}

export async function executeAdminIndexJob(
  env: Env,
  principal: PrincipalContext,
  input: { approved_plan_id: string; idempotency_key: string },
): Promise<ServiceResult<Record<string, unknown>>> {
  if (!env.SEARCH_DB || !env.WIKI_BUCKET) {
    return { ok: false, status: 503, error: "storage_unavailable", message: "SEARCH_DB or WIKI_BUCKET not bound" };
  }

  const planId = input.approved_plan_id.trim();
  const idemKey = input.idempotency_key.trim();
  if (!planId || !idemKey) {
    return { ok: false, status: 400, error: "invalid_execute_input", message: "approved_plan_id and idempotency_key are required" };
  }

  // Idempotent replay check before consuming plan
  const existing = await env.SEARCH_DB.prepare(
    "SELECT job_id, status, processed_count, failed_count FROM index_jobs WHERE idempotency_key = ? AND requested_by = ?",
  )
    .bind(idemKey, principal.actor)
    .first<{ job_id: string; status: string; processed_count: number; failed_count: number }>();
  if (existing) {
    return {
      ok: true,
      data: {
        job_id: existing.job_id,
        status: existing.status === "pending" ? "queued" : existing.status,
        processed_count: existing.processed_count,
        failed_count: existing.failed_count,
        idempotent_replay: true,
      },
    };
  }

  const now = Date.now();
  const plan = await env.SEARCH_DB.prepare(
    "SELECT plan_id, actor_id, manifest_json, expires_at, consumed_at FROM action_plans WHERE plan_id = ? AND kind = 'reindex'",
  )
    .bind(planId)
    .first<{ plan_id: string; actor_id: string; manifest_json: string; expires_at: number; consumed_at: number | null }>();

  if (!plan || plan.actor_id !== principal.actor || plan.consumed_at !== null || plan.expires_at <= now) {
    return { ok: false, status: 409, error: "invalid_or_expired_plan", message: "Plan is missing, expired, owned by another actor, or already used" };
  }

  let manifest: AdminManifest;
  try {
    const parsed = JSON.parse(plan.manifest_json) as AdminManifest;
    if (!parsed || parsed.version !== 2 || !Array.isArray(parsed.items)) {
      return { ok: false, status: 409, error: "invalid_plan_manifest", message: "Plan manifest is incompatible" };
    }
    manifest = parsed;
  } catch {
    return { ok: false, status: 409, error: "invalid_plan_manifest", message: "Plan manifest is malformed" };
  }

  // Verify no drift since preview (generation + per-item ETag/revision)
  if (manifest.operation !== "catalog_scan") {
    const currentGen = await resolveTargetGeneration(env);
    if (!currentGen || currentGen !== manifest.generation) {
      return { ok: false, status: 409, error: "plan_drift", message: "Active embedding generation changed since preview; please re-preview" };
    }
  }

  const wikiPrefix = normalizePrefix(env);
  for (const item of manifest.items) {
    if (manifest.operation === "catalog_scan") {
      const head = env.WIKI_BUCKET.head
        ? await env.WIKI_BUCKET.head(`${wikiPrefix}${item.path}`)
        : await env.WIKI_BUCKET.get(`${wikiPrefix}${item.path}`);
      if (!head || (item.expected_etag && head.etag !== item.expected_etag)) {
        return { ok: false, status: 409, error: "plan_drift", message: "One or more R2 documents changed since preview; please re-preview" };
      }
    } else {
      const row = await env.SEARCH_DB.prepare(
        "SELECT etag, revision FROM documents WHERE path = ? AND state = 'active' LIMIT 1",
      )
        .bind(item.path)
        .first<{ etag: string | null; revision: number }>();
      if (!row || (item.expected_etag && row.etag !== item.expected_etag) || (item.expected_revision !== null && row.revision !== item.expected_revision)) {
        return { ok: false, status: 409, error: "plan_drift", message: "One or more documents changed since preview; please re-preview" };
      }
    }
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
  const initialStatus = manifest.items.length === 0 ? "succeeded" : "pending";
  await env.SEARCH_DB.prepare(
    `INSERT INTO index_jobs(
       job_id, idempotency_key, requested_by, scope_prefix, mode, max_documents, max_input_tokens,
       generation, status, processed_count, failed_count, estimated_tokens, created_at, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?, ?, ?)`,
  )
    .bind(
      jobId,
      idemKey,
      principal.actor,
      manifest.prefix,
      operationToLegacyMode(manifest.operation),
      manifest.max_documents,
      manifest.max_input_tokens,
      manifest.generation,
      initialStatus,
      manifest.estimated_tokens,
      now,
      now,
    )
    .run();

  await env.SEARCH_DB.prepare(
    `INSERT INTO index_job_meta(
       job_id, operation, total_items, vector_accepted_count, vector_ready_count, vector_failed_count,
       cancel_requested, cursor_seq, tokens_used, updated_at
     ) VALUES (?, ?, ?, 0, 0, 0, 0, 0, 0, ?)`,
  )
    .bind(jobId, manifest.operation, manifest.items.length, now)
    .run();

  for (let i = 0; i < manifest.items.length; i++) {
    const item = manifest.items[i];
    await env.SEARCH_DB.prepare(
      `INSERT INTO index_job_items(
         job_id, seq, path, doc_id, expected_etag, expected_revision, generation, estimated_tokens,
         status, attempts, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', 0, ?)`,
    )
      .bind(
        jobId,
        i + 1,
        item.path,
        item.doc_id,
        item.expected_etag,
        item.expected_revision,
        manifest.generation,
        item.estimated_tokens,
        now,
      )
      .run();
  }

  await appendJobEvent(
    env,
    jobId,
    "info",
    manifest.items.length === 0 ? "empty_succeeded" : "job_queued",
    manifest.items.length === 0
      ? `ไม่พบเอกสารที่ต้องดำเนินการ (${manifest.operation})`
      : `สร้างคิวงาน ${manifest.operation} จำนวน ${manifest.items.length} เอกสาร`,
  );

  return {
    ok: true,
    data: {
      job_id: jobId,
      status: initialStatus === "pending" ? "queued" : initialStatus,
      operation: manifest.operation,
      total_items: manifest.items.length,
      estimated_tokens: manifest.estimated_tokens,
      generation: manifest.generation,
    },
  };
}

/**
 * Bounded durable worker step for queued/running manifest-bound admin jobs.
 * Uses an atomic D1 lease, checks cancellation before every item, and respects
 * catalog_scan (zero embedding calls) and ETag drift guards.
 */
export async function stepIndexJobs(
  env: Env,
  options: { jobId?: string; maxItems?: number } = {},
): Promise<{ job_id: string | null; stepped: number; status: string | null }> {
  if (!env.SEARCH_DB || !env.WIKI_BUCKET) return { job_id: null, stepped: 0, status: null };
  const maxItems = Math.max(1, Math.min(20, options.maxItems ?? 5));
  const now = Date.now();

  let target: { job_id: string; operation: AdminIndexOperation; status: string; cancel_requested: number } | null = null;
  try {
    target = options.jobId
      ? await env.SEARCH_DB.prepare(
          `SELECT j.job_id, m.operation, j.status, m.cancel_requested
           FROM index_jobs j JOIN index_job_meta m ON j.job_id = m.job_id
           WHERE j.job_id = ? AND j.status IN ('pending','running')
             AND (m.lease_until IS NULL OR m.lease_until <= ?)`,
        )
          .bind(options.jobId, now)
          .first()
      : await env.SEARCH_DB.prepare(
          `SELECT j.job_id, m.operation, j.status, m.cancel_requested
           FROM index_jobs j JOIN index_job_meta m ON j.job_id = m.job_id
           WHERE j.status IN ('pending','running')
             AND (m.lease_until IS NULL OR m.lease_until <= ?)
           ORDER BY j.created_at ASC LIMIT 1`,
        )
          .bind(now)
          .first();
  } catch {
    return { job_id: null, stepped: 0, status: null };
  }

  if (!target) return { job_id: null, stepped: 0, status: null };

  const leaseOwner = `worker_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
  const claim = await env.SEARCH_DB.prepare(
    `UPDATE index_job_meta SET lease_owner = ?, lease_until = ?, updated_at = ?
     WHERE job_id = ? AND (lease_until IS NULL OR lease_until <= ?)`,
  )
    .bind(leaseOwner, now + JOB_LEASE_MS, now, target.job_id, now)
    .run();
  if (!claim.meta.changes) return { job_id: null, stepped: 0, status: null };

  const jobId = target.job_id;
  const wikiPrefix = normalizePrefix(env);
  let stepped = 0;
  let finalStatus: string | null = target.status;

  try {
    if (target.status === "pending") {
      await env.SEARCH_DB.prepare("UPDATE index_jobs SET status = 'running', updated_at = ? WHERE job_id = ? AND status = 'pending'")
        .bind(Date.now(), jobId)
        .run();
      finalStatus = "running";
    }

    for (let i = 0; i < maxItems; i++) {
      // Check cancellation BEFORE every item (safe batch boundary)
      const stateRow = await env.SEARCH_DB.prepare(
        `SELECT j.status, m.cancel_requested FROM index_jobs j
         JOIN index_job_meta m ON j.job_id = m.job_id WHERE j.job_id = ?`,
      )
        .bind(jobId)
        .first<{ status: string; cancel_requested: number }>();

      if (!stateRow || stateRow.status === "cancelled" || stateRow.cancel_requested) {
        await env.SEARCH_DB.prepare(
          "UPDATE index_job_items SET status = 'cancelled', updated_at = ? WHERE job_id = ? AND status = 'pending'",
        )
          .bind(Date.now(), jobId)
          .run();
        await env.SEARCH_DB.prepare("UPDATE index_jobs SET status = 'cancelled', updated_at = ? WHERE job_id = ?")
          .bind(Date.now(), jobId)
          .run();
        await appendJobEvent(env, jobId, "warn", "job_cancelled", "หยุดงานตามคำขอยกเลิกที่ขอบเขต batch อย่างปลอดภัย");
        finalStatus = "cancelled";
        break;
      }

      const nextItem = await env.SEARCH_DB.prepare(
        `SELECT seq, path, doc_id, expected_etag, estimated_tokens, attempts
         FROM index_job_items WHERE job_id = ? AND status = 'pending' ORDER BY seq ASC LIMIT 1`,
      )
        .bind(jobId)
        .first<{
          seq: number;
          path: string;
          doc_id: string | null;
          expected_etag: string | null;
          estimated_tokens: number;
          attempts: number;
        }>();

      if (!nextItem) break;

      await env.SEARCH_DB.prepare(
        "UPDATE index_job_items SET status = 'running', attempts = attempts + 1, updated_at = ? WHERE job_id = ? AND seq = ?",
      )
        .bind(Date.now(), jobId, nextItem.seq)
        .run();

      try {
        // Re-verify ETag for vector jobs so unapproved mutations are skipped, not embedded
        if (target.operation !== "catalog_scan" && nextItem.expected_etag) {
          const head = env.WIKI_BUCKET.head
            ? await env.WIKI_BUCKET.head(`${wikiPrefix}${nextItem.path}`)
            : await env.WIKI_BUCKET.get(`${wikiPrefix}${nextItem.path}`);
          if (!head || head.etag !== nextItem.expected_etag) {
            await env.SEARCH_DB.prepare(
              "UPDATE index_job_items SET status = 'skipped', last_error = 'etag_drifted', updated_at = ? WHERE job_id = ? AND seq = ?",
            )
              .bind(Date.now(), jobId, nextItem.seq)
              .run();
            stepped++;
            continue;
          }
        }

        const res = await indexDocumentFromR2(
          env,
          nextItem.path,
          undefined,
          nextItem.doc_id || undefined,
          undefined,
          target.operation === "catalog_scan" ? { skipVectorEmbed: true } : undefined,
        );
        const itemFailed = target.operation !== "catalog_scan" && res.vector_state === "failed";
        await env.SEARCH_DB.prepare(
          "UPDATE index_job_items SET status = ?, vector_state = ?, last_error = ?, updated_at = ? WHERE job_id = ? AND seq = ?",
        )
          .bind(
            itemFailed ? "failed" : "done",
            res.vector_state ?? null,
            itemFailed ? "vector_embed_failed" : null,
            Date.now(),
            jobId,
            nextItem.seq,
          )
          .run();
      } catch (err) {
        const rawCode = err instanceof Error ? err.message : "index_failed";
        const code = /^[a-z0-9_]{1,48}$/.test(rawCode) ? rawCode : "index_failed";
        await env.SEARCH_DB.prepare(
          "UPDATE index_job_items SET status = 'failed', last_error = ?, updated_at = ? WHERE job_id = ? AND seq = ?",
        )
          .bind(code, Date.now(), jobId, nextItem.seq)
          .run();
      }

      stepped++;
    }

    // Recompute aggregate progress from index_job_items
    const agg = await env.SEARCH_DB.prepare(
      `SELECT
         SUM(CASE WHEN status = 'done' THEN 1 ELSE 0 END) AS done_n,
         SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS fail_n,
         SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END) AS pend_n,
         SUM(CASE WHEN status = 'skipped' THEN 1 ELSE 0 END) AS skip_n,
         SUM(CASE WHEN vector_state = 'accepted' THEN 1 ELSE 0 END) AS v_acc,
         SUM(CASE WHEN vector_state = 'ready' THEN 1 ELSE 0 END) AS v_rdy,
         SUM(CASE WHEN vector_state = 'failed' THEN 1 ELSE 0 END) AS v_fail,
         SUM(CASE WHEN status = 'done' THEN estimated_tokens ELSE 0 END) AS tok_used,
         MAX(CASE WHEN status != 'pending' THEN seq ELSE 0 END) AS cur_seq
       FROM index_job_items WHERE job_id = ?`,
    )
      .bind(jobId)
      .first<Record<string, number | null>>();

    const doneN = Number(agg?.done_n ?? 0);
    const failN = Number(agg?.fail_n ?? 0);
    const pendN = Number(agg?.pend_n ?? 0);
    const vAcc = Number(agg?.v_acc ?? 0);
    const vRdy = Number(agg?.v_rdy ?? 0);
    const vFail = Number(agg?.v_fail ?? 0);

    let errSummary: string | null = null;
    if (failN > 0) {
      const errRows = await env.SEARCH_DB.prepare(
        "SELECT DISTINCT last_error FROM index_job_items WHERE job_id = ? AND last_error IS NOT NULL LIMIT 5",
      )
        .bind(jobId)
        .all<{ last_error: string }>();
      if (errRows.results.length > 0) errSummary = errRows.results.map(r => r.last_error).join(",");
    }

    if (finalStatus !== "cancelled") {
      if (pendN === 0) {
        finalStatus = failN === 0 ? "succeeded" : doneN > 0 ? "partial" : "failed";
        await appendJobEvent(
          env,
          jobId,
          finalStatus === "succeeded" ? "info" : "warn",
          `job_${finalStatus}`,
          `เสร็จสิ้น: สำเร็จ ${doneN} · ล้มเหลว ${failN}`,
        );
      } else {
        finalStatus = "running";
      }
    }

    await env.SEARCH_DB.prepare(
      "UPDATE index_jobs SET status = ?, processed_count = ?, failed_count = ?, sanitized_error = ?, updated_at = ? WHERE job_id = ?",
    )
      .bind(finalStatus, doneN, failN, errSummary, Date.now(), jobId)
      .run();

    await env.SEARCH_DB.prepare(
      `UPDATE index_job_meta
       SET vector_accepted_count = ?, vector_ready_count = ?, vector_failed_count = ?,
           cursor_seq = ?, tokens_used = ?, lease_owner = NULL, lease_until = NULL, updated_at = ?
       WHERE job_id = ? AND lease_owner = ?`,
    )
      .bind(vAcc, vRdy, vFail, Number(agg?.cur_seq ?? 0), Number(agg?.tok_used ?? 0), Date.now(), jobId, leaseOwner)
      .run();
  } catch {
    await env.SEARCH_DB.prepare(
      "UPDATE index_job_meta SET lease_owner = NULL, lease_until = NULL, updated_at = ? WHERE job_id = ? AND lease_owner = ?",
    )
      .bind(Date.now(), jobId, leaseOwner)
      .run()
      .catch(() => {});
  }

  return { job_id: jobId, stepped, status: finalStatus };
}

export async function cancelAdminIndexJob(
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
  if (!row) return { ok: false, status: 404, error: "not_found", message: "Job not found" };
  if (row.status === "succeeded" || row.status === "failed" || row.status === "cancelled") {
    return { ok: true, data: { job_id: row.job_id, status: row.status } };
  }

  const now = Date.now();
  try {
    await env.SEARCH_DB.prepare("UPDATE index_job_meta SET cancel_requested = 1, updated_at = ? WHERE job_id = ?")
      .bind(now, jobId)
      .run();
  } catch {
    // Table may not be migrated yet.
  }

  if (row.status === "pending") {
    try {
      await env.SEARCH_DB.prepare(
        "UPDATE index_job_items SET status = 'cancelled', updated_at = ? WHERE job_id = ? AND status = 'pending'",
      )
        .bind(now, jobId)
        .run();
    } catch {
      // Table may not be migrated yet.
    }
    await env.SEARCH_DB.prepare("UPDATE index_jobs SET status = 'cancelled', updated_at = ? WHERE job_id = ?")
      .bind(now, jobId)
      .run();
    await appendJobEvent(env, jobId, "warn", "job_cancelled", `ยกเลิกงานก่อนเริ่มรันโดย ${principal.actor.split("@")[0]}`);
    return { ok: true, data: { job_id: jobId, status: "cancelled" } };
  }

  await appendJobEvent(env, jobId, "warn", "cancel_requested", `ส่งคำขอยกเลิกงานโดย ${principal.actor.split("@")[0]}`);
  return { ok: true, data: { job_id: jobId, status: "cancel_requested" } };
}

export async function resumeAdminIndexJob(
  env: Env,
  principal: PrincipalContext,
  jobId: string,
): Promise<ServiceResult<Record<string, unknown>>> {
  if (!env.SEARCH_DB) {
    return { ok: false, status: 503, error: "search_db_not_bound", message: "SEARCH_DB is not bound" };
  }
  const row = await env.SEARCH_DB.prepare("SELECT job_id, status FROM index_jobs WHERE job_id = ?")
    .bind(jobId)
    .first<{ job_id: string; status: string }>();
  if (!row) return { ok: false, status: 404, error: "not_found", message: "Job not found" };
  if (row.status !== "partial" && row.status !== "failed") {
    return { ok: false, status: 409, error: "job_not_resumable", message: "Only partial or failed jobs can be resumed" };
  }

  const now = Date.now();
  const reset = await env.SEARCH_DB.prepare(
    "UPDATE index_job_items SET status = 'pending', last_error = NULL, updated_at = ? WHERE job_id = ? AND status = 'failed'",
  )
    .bind(now, jobId)
    .run();
  if (!reset.meta.changes) {
    return { ok: false, status: 409, error: "no_failed_items", message: "No failed items to resume" };
  }

  await env.SEARCH_DB.prepare(
    "UPDATE index_job_meta SET cancel_requested = 0, lease_owner = NULL, lease_until = NULL, updated_at = ? WHERE job_id = ?",
  )
    .bind(now, jobId)
    .run();
  await env.SEARCH_DB.prepare(
    "UPDATE index_jobs SET status = 'pending', sanitized_error = NULL, updated_at = ? WHERE job_id = ?",
  )
    .bind(now, jobId)
    .run();
  await appendJobEvent(
    env,
    jobId,
    "info",
    "job_resumed",
    `สั่งรันต่อรายการที่ล้มเหลว ${reset.meta.changes} รายการ โดย ${principal.actor.split("@")[0]}`,
  );

  return {
    ok: true,
    data: {
      job_id: jobId,
      status: "queued",
      retried_items: reset.meta.changes,
    },
  };
}

export async function getAdminIndexJobDetail(
  env: Env,
  principal: PrincipalContext,
  jobId: string,
): Promise<ServiceResult<Record<string, unknown>>> {
  const base = await getIndexJob(env, principal, jobId);
  if (!base.ok || !env.SEARCH_DB) return base;
  let meta: Record<string, unknown> | null = null;
  try {
    meta = await env.SEARCH_DB.prepare(
      `SELECT operation, total_items, vector_accepted_count, vector_ready_count, vector_failed_count,
              cancel_requested, cursor_seq, tokens_used
       FROM index_job_meta WHERE job_id = ?`,
    )
      .bind(jobId)
      .first<Record<string, unknown>>();
  } catch {
    meta = null;
  }
  if (!meta) return base;

  const rawStatus = String(base.data.status || "");
  const effectiveStatus =
    rawStatus === "running" && meta.cancel_requested
      ? "cancel_requested"
      : rawStatus === "pending"
        ? "queued"
        : rawStatus;

  return {
    ok: true,
    data: {
      ...base.data,
      status: effectiveStatus,
      operation: meta.operation,
      total_items: Number(meta.total_items ?? 0),
      vector_accepted_count: Number(meta.vector_accepted_count ?? 0),
      vector_ready_count: Number(meta.vector_ready_count ?? 0),
      vector_failed_count: Number(meta.vector_failed_count ?? 0),
      cancel_requested: Boolean(meta.cancel_requested),
      tokens_used: Number(meta.tokens_used ?? 0),
    },
  };
}

export async function listAdminIndexJobEvents(
  env: Env,
  jobId: string,
  cursor?: number | null,
  limit = 20,
): Promise<ServiceResult<{ events: Array<Record<string, unknown>>; next_cursor: number | null }>> {
  if (!env.SEARCH_DB) {
    return { ok: false, status: 503, error: "search_db_not_bound", message: "SEARCH_DB is not bound" };
  }
  const bounded = Math.max(1, Math.min(50, limit));
  try {
    const rows = cursor
      ? await env.SEARCH_DB.prepare(
          "SELECT event_id, seq, level, code, message, created_at FROM index_job_events WHERE job_id = ? AND seq < ? ORDER BY seq DESC LIMIT ?",
        )
          .bind(jobId, cursor, bounded + 1)
          .all<Record<string, unknown>>()
      : await env.SEARCH_DB.prepare(
          "SELECT event_id, seq, level, code, message, created_at FROM index_job_events WHERE job_id = ? ORDER BY seq DESC LIMIT ?",
        )
          .bind(jobId, bounded + 1)
          .all<Record<string, unknown>>();
    const page = rows.results.slice(0, bounded);
    const last = page[page.length - 1];
    return {
      ok: true,
      data: {
        events: page.map(e => ({
          event_id: e.event_id,
          seq: e.seq,
          level: e.level,
          code: e.code,
          message: e.message,
          created_at: new Date(Number(e.created_at)).toISOString(),
        })),
        next_cursor: rows.results.length > bounded && last ? Number(last.seq) : null,
      },
    };
  } catch {
    return { ok: true, data: { events: [], next_cursor: null } };
  }
}
