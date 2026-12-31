# MCP v1.5 Production rollout

## Preflight

Use a clean checkout of feat/mcp-upgrade-v1.5 and record its commit and the Worker version receiving traffic. The preflight at 31508e9 found Worker version `672e5649-c11f-4098-b04d-7d6e7ff1d763` receiving 100% traffic. Recheck before rollout. D1 Console showed the original agent_keys schema with no RBAC v2 fields. Wrangler's remote D1 query returned 7403 using the current credentials. Use the Dashboard console or an authorized D1 credential for the migration. Keep secrets and backup contents out of logs.

Run `npm run build` and `npm run test:all` before running the staging checklist in STAGING-RUNBOOK.md. Test the write contract using fixture data. Existing integrations that create Wiki pages must send `If-None-Match: *` or MCP `if_none_match`. The update path requires the latest ETag with `If-Match` or `if_match`. Verify clients handle HTTP 428, 412 and raw-name collisions at 409 before production traffic is switched.

## Migration and first deployment

1. Record a current D1 Time Travel bookmark or verify an encrypted export from `sarn-agent-keys`. Capture counts of agent keys and revoked keys without selecting credentials. Confirm `agent_keys`, `auth_mfa`, and `revoked_sessions` exist.
2. Check schema with `SELECT name FROM pragma_table_info('agent_keys') ORDER BY cid;`. If all six columns are absent, apply `migrations/0001_agent_keys_rbac_v2.sql` as a batch. If all are present, skip. If partly applied, reconcile against the SQL and apply only missing columns. Recheck the six columns, existing row counts, and the default policy version of 1 for legacy keys. Coordinate key-admin changes during this check so counts are comparable.
3. Keep the existing KEY_DB, WIKI_BUCKET and OAUTH_KV bindings. Verify deployed variables with keep-vars behavior in mind. For the first rollout keep SEARCH_CATALOG, SEARCH_VECTOR, AUTO_INDEX, STRUCTURE_TOOLS, TRASH_TOOLS, HISTORY_TOOLS, OAUTH_ALLOW_EDIT, and OAUTH_ALLOW_STRUCTURE off. Provision and migrate SEARCH_DB separately when enabling catalog features. Deploy from the recorded checkout with `wrangler deploy --keep-vars` after the preflight and staging smoke.
4. Run `npm run smoke:oauth`. Verify anonymous Wiki and Graph return HTTP 401 with no-store, HTTP home redirects to HTTPS and HTTPS sends HSTS. Test read with an existing Agent key through /api/mcp. Sign in with Google plus TOTP and verify key metadata in the admin UI. Test an existing read-only Dot connection and inspect one read call in ChatGPT. Compare 401, 429 and 5xx rates against the baseline before enabling more features.

## Rollback

Capture the new version ID after deploy. If read auth, MFA, OAuth, or Wiki write compatibility regresses, roll back the Worker to the version recorded at preflight with `wrangler rollback VERSION_ID`. Repeat the read-only smoke. Leave the additive D1 columns in place. The legacy Worker ignores them. D1 restore is a separate incident action that can undo revocations and session state. Coordinate it with the owner and reconcile those records first. A Worker rollback does not rewind persisted data or clear HSTS already cached by clients.
