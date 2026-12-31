-- SARN Admin Console (Wave A / T2): persistent, bounded Cron run summaries.
-- Additive only (no DROP / reset). Rows older than the retention window are pruned by the Worker.
-- Stores counts, stage and a sanitized error code only: never note content, URLs or upstream bodies.
CREATE TABLE IF NOT EXISTS cron_runs (
  run_id TEXT PRIMARY KEY NOT NULL,
  started_at INTEGER NOT NULL,
  finished_at INTEGER,
  status TEXT NOT NULL CHECK(status IN ('running','succeeded','partial','failed','skipped')),
  skip_reason TEXT,
  vector_embed_allowed INTEGER NOT NULL DEFAULT 0,
  outbox_processed INTEGER NOT NULL DEFAULT 0,
  outbox_failed INTEGER NOT NULL DEFAULT 0,
  outbox_dlq INTEGER NOT NULL DEFAULT 0,
  reconcile_scanned INTEGER NOT NULL DEFAULT 0,
  reconcile_indexed INTEGER NOT NULL DEFAULT 0,
  reconcile_deleted INTEGER NOT NULL DEFAULT 0,
  reconcile_completed_pass INTEGER,
  vectors_checked INTEGER NOT NULL DEFAULT 0,
  vectors_promoted INTEGER NOT NULL DEFAULT 0,
  error_code TEXT,
  duration_ms INTEGER
);
CREATE INDEX IF NOT EXISTS idx_cron_runs_started ON cron_runs(started_at);
