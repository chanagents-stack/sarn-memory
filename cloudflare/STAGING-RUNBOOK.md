# SARN Memory — Phase A Isolated Staging Runbook

> **Policy:** Never use production D1 database IDs, R2 buckets, KV namespaces, secrets, or real Wiki files in staging. Production rollout requires explicit owner approval after staging verification passes.

## 1. Provision Isolated Staging Resources

```bash
# 1) Create isolated staging D1 databases (separate from production!)
npx wrangler d1 create sarn-agent-keys-staging
npx wrangler d1 create sarn-search-catalog-staging

# 2) Create isolated staging R2 bucket & OAuth KV namespace
npx wrangler r2 bucket create sarn-memory-wiki-staging
npx wrangler kv namespace create OAUTH_KV_STAGING
```

## 2. Apply Database Schemas & Migrations

### Fresh staging databases:
```bash
npx wrangler d1 execute sarn-agent-keys-staging --remote --file=cloudflare/auth-state.sql
npx wrangler d1 execute sarn-agent-keys-staging --remote --file=cloudflare/agent-keys.sql
npx wrangler d1 execute sarn-search-catalog-staging --remote --file=cloudflare/search-catalog.sql
```

### Existing pre-v1.5 `KEY_DB` migration (rehearse on backup copy first):
```bash
# Export backup before running migration
npx wrangler d1 export sarn-agent-keys-staging --remote --output=backup-key-db.sql

# Apply non-destructive RBAC v2 column migration (keeps existing rows & scopes intact)
npx wrangler d1 execute sarn-agent-keys-staging --remote --file=cloudflare/migrations/0001_agent_keys_rbac_v2.sql
```

## 3. Phase A Feature Flags (Safe Non-Destructive Rollout)

Configure in staging `wrangler.staging.jsonc` (or Cloudflare Dashboard variables):

| Variable | Phase A Staging Value | Notes |
|---|---|---|
| `SEARCH_CATALOG` | `"true"` | Enables `wiki_list`, `wiki_search` (keyword/FTS5), `wiki_related`, `wiki_index_status` |
| `AUTO_INDEX` | `"true"` | Enables durable outbox drain & bounded Cron reconciliation |
| `OAUTH_ALLOW_EDIT` | `"false"` | Use read-only OAuth for the first Dot cloud check |
| `OAUTH_ALLOW_STRUCTURE` | `"false"` | Keep OFF in Phase A |
| `STRUCTURE_TOOLS` | `"false"` | Keep OFF until Obsidian read-only sync projection is verified |
| `TRASH_TOOLS` | `"false"` | Keep OFF until Obsidian read-only sync projection is verified |
| `SEARCH_VECTOR` | `"false"` | Enable only in Phase B after approved 9Router synthetic connection test & Vectorize binding |
| `HISTORY_TOOLS` | `"true"` | Optional: enables verified revision snapshots (`_history/`) |

Optional Cron trigger for Phase A `AUTO_INDEX`:
```jsonc
"triggers": { "crons": ["*/15 * * * *"] }
```

## 4. Phase A Staging Smoke Checklist

1. **Auth & Admin UI (`/connect/keys/`):**
   - Sign in with Google + TOTP 2FA.
   - Verify existing legacy keys still list & authenticate.
   - Test upgrading an existing legacy `read` key to `L2 Contributor` (without rotating secret) and downgrading back to `L1`.
   - Verify `L5`/`L6` agent presets and non-`[7,30,90]` expiries are rejected.
2. **Dot OAuth (`/oauth/authorize` → `/oauth/mcp`):**
   - Connect Dot with a dedicated managed L1 read key and use synthetic Wiki content.
   - Confirm `tools/list` shows the granted read tools and omits `wiki_write` and unconsented add-ons.
   - Call `wiki_index` and `wiki_read` through Dot cloud and record the result with the desktop offline.
   - Run the elevated-consent regression in Miniflare. Enable L2 in remote staging only after the separate write decision.
   - Revoke test key and confirm `/oauth/mcp` immediately returns `401`.
3. **Rollback Plan:**
   - Set `SEARCH_CATALOG="false"`, `AUTO_INDEX="false"`, `OAUTH_ALLOW_EDIT="false"` to immediately revert to baseline read-only MCP without touching R2 or D1 data.
