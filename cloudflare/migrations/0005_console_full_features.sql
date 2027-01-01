-- SARN Admin Console (Full Feature Activation): additive tables for persisted
-- synthetic provider tests, central runtime policies, L5 admin role delegations,
-- and private R2 metadata backup snapshots. No DROP/reset.

CREATE TABLE IF NOT EXISTS provider_test_runs (
  test_id TEXT PRIMARY KEY NOT NULL,
  tested_at INTEGER NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('passed','failed')),
  provider TEXT NOT NULL,
  model_id TEXT NOT NULL,
  dimensions INTEGER NOT NULL,
  latency_ms INTEGER,
  error_code TEXT
);
CREATE INDEX IF NOT EXISTS idx_provider_test_runs_tested_at ON provider_test_runs(tested_at DESC);

CREATE TABLE IF NOT EXISTS system_policies (
  policy_key TEXT PRIMARY KEY NOT NULL,
  value_json TEXT NOT NULL,
  updated_by TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS admin_role_delegations (
  email TEXT PRIMARY KEY NOT NULL,
  role TEXT NOT NULL CHECK(role IN ('admin')),
  granted_by TEXT NOT NULL,
  granted_at INTEGER NOT NULL,
  revoked_at INTEGER,
  revoked_by TEXT
);

CREATE TABLE IF NOT EXISTS system_backups (
  backup_id TEXT PRIMARY KEY NOT NULL,
  snapshot_ref TEXT NOT NULL,
  created_by TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  summary_json TEXT NOT NULL,
  restored_at INTEGER,
  restored_by TEXT
);
CREATE INDEX IF NOT EXISTS idx_system_backups_created_at ON system_backups(created_at DESC);
