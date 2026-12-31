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

## 5. Full 26-tool OAuth capability rollout

This upgrade does not change the existing ChatGPT workspace App ID, Plugin ID,
MCP URL, OAuth scope or audience. The server determines each member's tools
at `tools/list`. The old read grant remains read-only; reconnect after a key
upgrade, select the intended consent level and explicitly select authorized
add-ons. Never copy a production key into staging.

### Local isolated gate (no Cloudflare resources or secrets)

At the reviewed source revision run:
```bash
pnpm install --frozen-lockfile
pnpm build
pnpm test:all
pnpm test:staging:oauth
```
The new test uses ephemeral Miniflare KV, R2 and D1, an isolated HTTPS issuer
`https://sarn-stage.invalid`, generated keys and synthetic Markdown. It performs
DCR, PKCE authorization, token exchange, exact tool listings and real tool calls:
`6/7/11/19/26` for L1/L2/L3/L4/L4+all relevant add-ons. It tests rejected elevation,
prefix isolation, revoked keys, forged grant headers, key add-on removal and
explicit permission selection. No production data is used.

### Remote staging (required before production)

Use a *separate* Worker name, HTTPS origin, KV, R2 bucket, KEY_DB and SEARCH_DB
created in Sections 1–2. Copy the config template
`wrangler.staging.example.jsonc` to `wrangler.staging.jsonc` and replace every
placeholder with the isolated staging IDs and origin. Do not copy production
IDs or secrets. Enable only a synthetic human admin for key administration and
configure separate staging Google/TOTP/session secrets if needed. Verify
`OAUTH_ISSUER` matches the exact staging worker origin; it must never point at the
production origin in staging. Ensure no routes or custom domains target
production. No Vectorize or AI binding is required for these tests.

```bash
pnpm exec wrangler deploy --dry-run --config wrangler.staging.jsonc
# Inspect printed bindings; manually confirm every value is staging-only.
pnpm exec wrangler deploy --config wrangler.staging.jsonc
SARN_SMOKE_ORIGIN=https://YOUR-STAGING-WORKER.workers.dev pnpm smoke:oauth
```

For authenticated remote checks use **new synthetic staging keys only** with
L1, L2, L3, L4 and L4 plus these add-ons:
`index.manage`, `memory.ingest`, `agent.register`, `agent.send`, `agent.inbox`.
Grant `history.read` and `activity.read` separately to lower presets only when
authorized; L4 already includes them. A2A add-ons are explicit and are not
automatically granted to any preset. `agent.send` permits messages to other
agents including broadcast; `agent.inbox` permits own inbox and broadcast
only; none of these are allowed for prefix-restricted keys. Ingest is also
restricted to unscoped keys and cannot assign a task when using an agent key.
Use staging-only test recipients and pages. Query `tools/list`, verify exact
sets and exercise all 26 with the same data and plan/ETag preconditions as
`cloudflare/oauth-capabilities.test.cjs`. Verify denied actions do not mutate
storage. Record results without credentials or Wiki content. The smoke command
only verifies metadata/challenge and is not a replacement for this gate.

| Consent level | Base tools, all relevant flags enabled |
|---|---:|
| L1 Reader | 6 |
| L2 Contributor | 7 |
| L3 Curator | 11 |
| L4 Maintainer | 19 |
| L4 + index.manage, memory.ingest, agent.register, agent.send, agent.inbox selected | 26 |

L5/L6 remain human-only. Existing access tokens never gain newly selected
add-ons automatically. Flags can reduce access; a key's current capabilities
intersect with the original consent at every call.

### Production gate — owner approval after remote staging passes

Do not deploy production until an owner has reviewed remote staging evidence
and approved the specific rollout. Back up D1 and R2, verify the key schema
migration on an isolated copy, provision the separate SEARCH_DB, and plan a
bounded catalog bootstrap. Preserve the existing production origin, app ID,
MCP URL, KV and audience. Keep edit/structure/history/trash/A2A/add-on flags
off until the corresponding isolated tests and data/permissions review pass.
Enable flags progressively, review key assignments, and ask each member to
reconnect with their own key and intended consent. In the existing workspace
Plugin's Tools panel choose Refresh (keep Dynamic Tools on). Verify the
connected user's 11 L3 tools with the standard L3 key, never claim all 26
are available to that key without add-ons/appropriate role. Perform read-only
production smoke tests first; mutation tests require separately approved
disposable test paths and cleanup. Restore previous Worker deployment and
flags on regression; do not roll back database schemas blindly.
