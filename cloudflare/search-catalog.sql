-- SARN Memory — SEARCH_DB Schema (M1/M2: Catalog, FTS5, Durable Outbox, Jobs, Model Generations)
-- Derived index only; Cloudflare R2 remains the sole source of truth for Markdown content.

CREATE TABLE IF NOT EXISTS documents (
  doc_id TEXT PRIMARY KEY NOT NULL,
  path TEXT NOT NULL,
  title TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT '',
  tags_json TEXT NOT NULL DEFAULT '[]',
  etag TEXT,
  content_hash TEXT,
  size_bytes INTEGER NOT NULL DEFAULT 0,
  modified_at INTEGER NOT NULL,
  visibility TEXT NOT NULL DEFAULT 'shared',
  state TEXT NOT NULL DEFAULT 'active' CHECK(state IN ('active','deleted','trashed')),
  revision INTEGER NOT NULL DEFAULT 1,
  indexed_revision INTEGER NOT NULL DEFAULT 0,
  index_state TEXT NOT NULL DEFAULT 'pending' CHECK(index_state IN ('pending','ready','partial','failed','stale')),
  vector_state TEXT NOT NULL DEFAULT 'none' CHECK(vector_state IN ('none','pending','accepted','ready','failed')),
  vector_generation TEXT,
  last_error TEXT,
  created_at INTEGER NOT NULL,
  created_by_actor_id TEXT,
  created_by_label TEXT,
  updated_at INTEGER NOT NULL,
  updated_by_actor_id TEXT,
  updated_by_label TEXT
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_documents_active_path
  ON documents(path) WHERE state = 'active';

CREATE INDEX IF NOT EXISTS idx_documents_state_vis_path
  ON documents(state, visibility, path);

CREATE INDEX IF NOT EXISTS idx_documents_cat_updated_path
  ON documents(category, updated_at DESC, path ASC);

CREATE INDEX IF NOT EXISTS idx_documents_updated_path
  ON documents(updated_at DESC, path ASC);

CREATE INDEX IF NOT EXISTS idx_documents_title_path
  ON documents(title COLLATE NOCASE ASC, path ASC);

CREATE TABLE IF NOT EXISTS chunks (
  chunk_id TEXT PRIMARY KEY NOT NULL,
  doc_id TEXT NOT NULL,
  revision INTEGER NOT NULL,
  ordinal INTEGER NOT NULL,
  heading TEXT NOT NULL DEFAULT '',
  text TEXT NOT NULL,
  text_hash TEXT NOT NULL,
  token_count INTEGER NOT NULL DEFAULT 0,
  locator TEXT NOT NULL DEFAULT '',
  model_generation TEXT,
  vector_id TEXT,
  state TEXT NOT NULL DEFAULT 'active' CHECK(state IN ('active','obsolete')),
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_chunks_doc_rev
  ON chunks(doc_id, revision, ordinal);

CREATE INDEX IF NOT EXISTS idx_chunks_state
  ON chunks(state, doc_id);

-- FTS5 virtual table for lexical keyword search across permitted corpus.
-- Uses unicode61 tokenizer; Thai substring fallback is handled safely via bounded SQL queries.
CREATE VIRTUAL TABLE IF NOT EXISTS document_fts USING fts5(
  doc_id UNINDEXED,
  chunk_id UNINDEXED,
  path,
  title,
  tags,
  heading,
  body,
  tokenize='unicode61 remove_diacritics 0'
);

CREATE TABLE IF NOT EXISTS index_outbox (
  event_id TEXT PRIMARY KEY NOT NULL,
  idempotency_key TEXT UNIQUE NOT NULL,
  doc_id TEXT NOT NULL,
  path TEXT NOT NULL,
  revision INTEGER NOT NULL,
  etag TEXT,
  kind TEXT NOT NULL CHECK(kind IN ('upsert','delete')),
  state TEXT NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','processing','done','failed','dlq')),
  attempts INTEGER NOT NULL DEFAULT 0,
  lease_until INTEGER,
  last_error TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_outbox_state_lease
  ON index_outbox(state, lease_until, created_at);

CREATE TABLE IF NOT EXISTS index_jobs (
  job_id TEXT PRIMARY KEY NOT NULL,
  idempotency_key TEXT UNIQUE,
  requested_by TEXT NOT NULL,
  scope_prefix TEXT NOT NULL DEFAULT '',
  mode TEXT NOT NULL CHECK(mode IN ('missing','stale','rebuild','reconcile')),
  max_documents INTEGER NOT NULL DEFAULT 100,
  max_input_tokens INTEGER NOT NULL DEFAULT 100000,
  generation TEXT,
  status TEXT NOT NULL CHECK(status IN ('preview','accepted','pending','running','succeeded','partial','failed','cancelled')),
  processed_count INTEGER NOT NULL DEFAULT 0,
  failed_count INTEGER NOT NULL DEFAULT 0,
  estimated_tokens INTEGER NOT NULL DEFAULT 0,
  sanitized_error TEXT,
  cursor TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  expires_at INTEGER
);

CREATE TABLE IF NOT EXISTS model_generations (
  generation TEXT PRIMARY KEY NOT NULL,
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  dimensions INTEGER NOT NULL,
  metric TEXT NOT NULL DEFAULT 'cosine',
  chunker_version TEXT NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('building','active','retired')),
  created_at INTEGER NOT NULL,
  activated_at INTEGER
);

CREATE TABLE IF NOT EXISTS reconcile_state (
  scope_key TEXT PRIMARY KEY NOT NULL,
  r2_cursor TEXT,
  last_started_at INTEGER,
  last_completed_at INTEGER,
  last_status TEXT,
  scanned_count INTEGER NOT NULL DEFAULT 0,
  repaired_count INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);

-- M3: Server-side embedding provider connection profiles (NEVER stores plaintext secrets).
CREATE TABLE IF NOT EXISTS embedding_profiles (
  profile_id TEXT PRIMARY KEY NOT NULL,
  provider TEXT NOT NULL CHECK(provider IN ('9router','vercel_ai_gateway','workers_ai')),
  base_url TEXT,
  credential_ref TEXT,
  model_id TEXT NOT NULL,
  upstream_identity TEXT,
  expected_dimensions INTEGER NOT NULL,
  metric TEXT NOT NULL DEFAULT 'cosine',
  enabled INTEGER NOT NULL DEFAULT 0,
  auto_index INTEGER NOT NULL DEFAULT 0,
  daily_token_budget INTEGER NOT NULL DEFAULT 500000,
  updated_by TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

-- Shared preview/approval plan store for reindex, move, restore, and trash operations.
CREATE TABLE IF NOT EXISTS action_plans (
  plan_id TEXT PRIMARY KEY NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('reindex','move','folder_move','restore','trash','trash_restore')),
  actor_id TEXT NOT NULL,
  manifest_json TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  consumed_at INTEGER,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_action_plans_actor_kind
  ON action_plans(actor_id, kind, expires_at);

-- M5b: Logical folder catalog (represents empty folders cleanly without fake Markdown notes).
CREATE TABLE IF NOT EXISTS folders (
  prefix TEXT PRIMARY KEY NOT NULL,
  parent_prefix TEXT NOT NULL DEFAULT '',
  label TEXT NOT NULL,
  visibility TEXT NOT NULL DEFAULT 'shared',
  created_by TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  state TEXT NOT NULL DEFAULT 'active' CHECK(state IN ('active','deleted'))
);

-- M5c: Immutable revision history metadata (snapshots stored under private R2 prefix _history/).
CREATE TABLE IF NOT EXISTS revisions (
  revision_id TEXT PRIMARY KEY NOT NULL,
  doc_id TEXT NOT NULL,
  rev_num INTEGER NOT NULL,
  path_at_commit TEXT NOT NULL,
  parent_revision_id TEXT,
  parent_etag TEXT,
  content_hash TEXT NOT NULL,
  etag TEXT,
  snapshot_ref TEXT NOT NULL,
  actor_type TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  actor_label TEXT NOT NULL,
  channel TEXT NOT NULL,
  action TEXT NOT NULL CHECK(action IN ('create','update','move','rename','restore','baseline')),
  summary TEXT NOT NULL DEFAULT '',
  restored_from_revision_id TEXT,
  created_at INTEGER NOT NULL,
  UNIQUE(doc_id, rev_num)
);

CREATE INDEX IF NOT EXISTS idx_revisions_doc_rev
  ON revisions(doc_id, rev_num DESC);

-- M5d: Reversible soft-delete trash records (snapshots stored under private R2 prefix _trash/).
CREATE TABLE IF NOT EXISTS trash_records (
  trash_id TEXT PRIMARY KEY NOT NULL,
  doc_id TEXT NOT NULL,
  original_path TEXT NOT NULL,
  original_title TEXT NOT NULL,
  deleted_by_actor_id TEXT NOT NULL,
  deleted_by_label TEXT NOT NULL,
  deleted_at INTEGER NOT NULL,
  retention_until INTEGER NOT NULL,
  reason TEXT NOT NULL DEFAULT '',
  revision_at_delete INTEGER NOT NULL,
  source_etag TEXT,
  content_hash TEXT NOT NULL,
  snapshot_ref TEXT NOT NULL,
  policy_class TEXT NOT NULL DEFAULT 'shared',
  state TEXT NOT NULL DEFAULT 'trashed' CHECK(state IN ('pending','trashed','restore_pending','restored','purge_pending','purged','conflict')),
  restored_path TEXT,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_trash_state_path
  ON trash_records(state, original_path);

-- M5d: Scoped cross-document activity timeline (replaces direct raw log.md reads).
CREATE TABLE IF NOT EXISTS activity_events (
  event_id TEXT PRIMARY KEY NOT NULL,
  doc_id TEXT,
  path TEXT NOT NULL,
  actor_type TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  actor_label TEXT NOT NULL,
  channel TEXT NOT NULL,
  action TEXT NOT NULL,
  version_num INTEGER,
  summary TEXT NOT NULL DEFAULT '',
  visibility TEXT NOT NULL DEFAULT 'shared',
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_activity_created
  ON activity_events(created_at DESC, event_id);

CREATE INDEX IF NOT EXISTS idx_activity_path_created
  ON activity_events(path, created_at DESC);

-- R04: Per-document mutation lease table to serialize write/move/trash/restore paths.
CREATE TABLE IF NOT EXISTS doc_locks (
  path TEXT PRIMARY KEY NOT NULL,
  owner_id TEXT NOT NULL,
  lease_until INTEGER NOT NULL
);

-- F2: Durable logical tombstones for moved/trashed source paths (keyed by path + retired_etag).
-- Eliminates unconditional R2 delete race: if a concurrent writer saves newer bytes (new ETag),
-- those bytes survive intact and are never hidden or destroyed.
CREATE TABLE IF NOT EXISTS retired_paths (
  path TEXT NOT NULL,
  retired_etag TEXT NOT NULL,
  doc_id TEXT NOT NULL,
  reason TEXT NOT NULL CHECK(reason IN ('moved','trashed')),
  target_path TEXT,
  retired_at INTEGER NOT NULL,
  PRIMARY KEY (path, retired_etag)
);
