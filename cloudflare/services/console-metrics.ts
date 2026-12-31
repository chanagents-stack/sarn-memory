/**
 * SARN — persistent Cron run summaries for the Admin Console (Wave A / T2).
 *
 * Best-effort: metrics writes never break the scheduled work, and a missing
 * `cron_runs` table (migration 0003 not yet applied) silently disables them.
 * Only counts, stage and sanitized codes are stored.
 */

import type { Env } from "../types";

export const CRON_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

export interface CronRunSummary {
  status: "succeeded" | "partial" | "failed" | "skipped";
  skip_reason?: string | null;
  vector_embed_allowed?: boolean;
  outbox?: { processed: number; failed: number; dlq: number };
  reconcile?: { scanned: number; indexed: number; deleted: number; completed_pass: boolean };
  vectors?: { checked: number; promoted: number };
  error_code?: string | null;
}

function newRunId(now: number): string {
  const rand = crypto.getRandomValues(new Uint8Array(6));
  return `cron_${now.toString(36)}_${Array.from(rand, b => b.toString(16).padStart(2, "0")).join("")}`;
}

export async function startCronRun(env: Env, now = Date.now()): Promise<string | null> {
  if (!env.SEARCH_DB) return null;
  const runId = newRunId(now);
  try {
    await env.SEARCH_DB.prepare("INSERT INTO cron_runs(run_id, started_at, status) VALUES (?, ?, 'running')")
      .bind(runId, now)
      .run();
    return runId;
  } catch {
    return null;
  }
}

export async function finishCronRun(env: Env, runId: string | null, startedAt: number, s: CronRunSummary): Promise<void> {
  if (!env.SEARCH_DB) return;
  const finished = Date.now();
  const values = [
    finished,
    s.status,
    s.skip_reason ?? null,
    s.vector_embed_allowed ? 1 : 0,
    s.outbox?.processed ?? 0,
    s.outbox?.failed ?? 0,
    s.outbox?.dlq ?? 0,
    s.reconcile?.scanned ?? 0,
    s.reconcile?.indexed ?? 0,
    s.reconcile?.deleted ?? 0,
    s.reconcile ? (s.reconcile.completed_pass ? 1 : 0) : null,
    s.vectors?.checked ?? 0,
    s.vectors?.promoted ?? 0,
    s.error_code && /^[a-z_]{1,40}$/.test(s.error_code) ? s.error_code : s.error_code ? "cron_failed" : null,
    Math.max(0, finished - startedAt),
  ];
  try {
    if (runId) {
      await env.SEARCH_DB.prepare(
        `UPDATE cron_runs SET finished_at = ?, status = ?, skip_reason = ?, vector_embed_allowed = ?,
           outbox_processed = ?, outbox_failed = ?, outbox_dlq = ?,
           reconcile_scanned = ?, reconcile_indexed = ?, reconcile_deleted = ?, reconcile_completed_pass = ?,
           vectors_checked = ?, vectors_promoted = ?, error_code = ?, duration_ms = ?
         WHERE run_id = ?`,
      ).bind(...values, runId).run();
    } else {
      await env.SEARCH_DB.prepare(
        `INSERT INTO cron_runs(run_id, started_at, finished_at, status, skip_reason, vector_embed_allowed,
           outbox_processed, outbox_failed, outbox_dlq, reconcile_scanned, reconcile_indexed, reconcile_deleted,
           reconcile_completed_pass, vectors_checked, vectors_promoted, error_code, duration_ms)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(newRunId(startedAt), startedAt, ...values).run();
    }
    await env.SEARCH_DB.prepare("DELETE FROM cron_runs WHERE started_at < ?").bind(finished - CRON_RETENTION_MS).run();
  } catch {
    // Metrics are observational only.
  }
}
