-- Allow direct Vercel AI Gateway provider alongside 9router and workers_ai
-- Preserves all existing embedding_profiles rows without downtime.

CREATE TABLE IF NOT EXISTS embedding_profiles_new (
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

INSERT OR REPLACE INTO embedding_profiles_new (
  profile_id, provider, base_url, credential_ref, model_id, upstream_identity,
  expected_dimensions, metric, enabled, auto_index, daily_token_budget, updated_by, updated_at
)
SELECT
  profile_id, provider, base_url, credential_ref, model_id, upstream_identity,
  expected_dimensions, metric, enabled, auto_index, daily_token_budget, updated_by, updated_at
FROM embedding_profiles;

DROP TABLE embedding_profiles;
ALTER TABLE embedding_profiles_new RENAME TO embedding_profiles;
