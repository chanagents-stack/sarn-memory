-- SARN Admin Console (Wave B / T3): additive durable manifest-bound job tables.
-- Preserves existing index_jobs rows and constraints without DROP/reset.

CREATE TABLE IF NOT EXISTS index_job_meta (
  job_id TEXT PRIMARY KEY NOT NULL,
  operation TEXT NOT NULL CHECK(operation IN ('catalog_scan','vector_stale','vector_rebuild')),
  total_items INTEGER NOT NULL DEFAULT 0,
  vector_accepted_count INTEGER NOT NULL DEFAULT 0,
  vector_ready_count INTEGER NOT NULL DEFAULT 0,
  vector_failed_count INTEGER NOT NULL DEFAULT 0,
  cancel_requested INTEGER NOT NULL DEFAULT 0,
  lease_owner TEXT,
  lease_until INTEGER,
  cursor_seq INTEGER NOT NULL DEFAULT 0,
  tokens_used INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS index_job_items (
  job_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  path TEXT NOT NULL,
  doc_id TEXT,
  expected_etag TEXT,
  expected_revision INTEGER,
  generation TEXT,
  estimated_tokens INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','running','done','failed','skipped','cancelled')),
  attempts INTEGER NOT NULL DEFAULT 0,
  vector_state TEXT,
  last_error TEXT,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (job_id, seq)
);

CREATE INDEX IF NOT EXISTS idx_index_job_items_status
  ON index_job_items(job_id, status, seq);

CREATE TABLE IF NOT EXISTS index_job_events (
  event_id TEXT PRIMARY KEY NOT NULL,
  job_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  level TEXT NOT NULL CHECK(level IN ('info','warn','error')),
  code TEXT NOT NULL,
  message TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_index_job_events_job
  ON index_job_events(job_id, seq DESC);
