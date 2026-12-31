CREATE TABLE IF NOT EXISTS embedding_credentials (
  provider TEXT PRIMARY KEY NOT NULL CHECK(provider = '9router'),
  sealed TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
