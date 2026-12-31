CREATE TABLE IF NOT EXISTS agent_keys (
  id TEXT PRIMARY KEY NOT NULL,
  digest TEXT UNIQUE NOT NULL,
  agent TEXT NOT NULL,
  scope TEXT NOT NULL CHECK(scope IN ('read','edit','ingest')),
  role_preset TEXT CHECK(role_preset IS NULL OR role_preset IN ('L1','L2','L3','L4')),
  capabilities_json TEXT,
  allowed_prefixes_json TEXT,
  policy_version INTEGER NOT NULL DEFAULT 1,
  label TEXT,
  owner_label TEXT,
  created_at INTEGER NOT NULL,
  created_by TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  last_used INTEGER,
  revoked_at INTEGER,
  revoked_by TEXT,
  replaces TEXT REFERENCES agent_keys(id)
);
