CREATE TABLE IF NOT EXISTS agent_keys (
  id TEXT PRIMARY KEY NOT NULL,
  digest TEXT UNIQUE NOT NULL,
  agent TEXT NOT NULL,
  scope TEXT NOT NULL CHECK(scope IN ('read','edit','ingest')),
  created_at INTEGER NOT NULL,
  created_by TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  last_used INTEGER,
  revoked_at INTEGER,
  revoked_by TEXT,
  replaces TEXT REFERENCES agent_keys(id)
);
