"use strict";
// SARN Admin Console (Wave A: T1 + T2) — read-only console status, jobs and cron metrics.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { DatabaseSync } = require("node:sqlite");
const { signToken } = require("../.wrangler/rate-test/security/crypto-totp.js");
const { factorId } = require("../.wrangler/rate-test/security/auth-state.js");
const worker = require("../.wrangler/rate-test/worker.js").default;

const origin = "https://local.test";
const ADMIN = "admin@example.org";
const USER = "member@example.org";
const SEEDS = { [ADMIN]: "JBSWY3DPEHPK3PXP", [USER]: "KRSXG5CTMVRXEZLU" };
const SECRET_VALUES = ["local-test-session-secret", "master-secret-should-never-leak", "nr-api-key-should-never-leak", "legacy-agent-key"];

function wrapSqlite(db) {
  return {
    prepare(sql) {
      const stmt = db.prepare(sql);
      let args = [];
      return {
        bind(...a) { args = a; return this; },
        first: async () => stmt.get(...args) || null,
        run: async () => ({ meta: stmt.run(...args) }),
        all: async () => ({ results: stmt.all(...args) }),
      };
    },
  };
}

function memoryBucket(files = {}) {
  const store = new Map(Object.entries(files));
  let n = 0;
  return {
    store,
    async get(key) { return store.has(key) ? { etag: "e-" + key.length, size: store.get(key).length, text: async () => store.get(key) } : null; },
    async head(key) { return store.has(key) ? { etag: "e-" + key.length, size: store.get(key).length } : null; },
    async put(key, value) { store.set(key, value); return { etag: "e" + (++n) }; },
    async delete(key) { store.delete(key); },
    async list({ prefix = "", limit = 1000 } = {}) {
      const objects = [...store.keys()].filter(k => k.startsWith(prefix)).sort().slice(0, limit)
        .map(key => ({ key, size: store.get(key).length, etag: "e-" + key.length, uploaded: new Date() }));
      return { objects, truncated: false };
    },
  };
}

function fixture({ schema = true, envExtra = {} } = {}) {
  const keyDb = new DatabaseSync(":memory:");
  keyDb.exec(fs.readFileSync(__dirname + "/auth-state.sql", "utf8"));
  keyDb.exec(fs.readFileSync(__dirname + "/agent-keys.sql", "utf8"));
  const searchDb = new DatabaseSync(":memory:");
  if (schema) {
    searchDb.exec(fs.readFileSync(__dirname + "/search-catalog.sql", "utf8"));
    searchDb.exec(fs.readFileSync(__dirname + "/migrations/0003_console_cron_runs.sql", "utf8"));
  }
  const env = {
    ALLOWED_EMAILS: `${ADMIN},${USER}`,
    KEY_ADMIN_EMAILS: ADMIN,
    TOTP_SECRETS_JSON: JSON.stringify(SEEDS),
    SESSION_SECRET: SECRET_VALUES[0],
    NINEROUTER_CREDENTIAL_MASTER: SECRET_VALUES[1],
    NINEROUTER_EMBEDDING_KEY: SECRET_VALUES[2],
    AGENT_API_KEY: SECRET_VALUES[3],
    NINEROUTER_BASE_URL: "https://router.example.test/v1",
    RATE_MODE: "off",
    SEARCH_CATALOG: "true",
    AUTO_INDEX: "true",
    SEARCH_VECTOR: "true",
    KEY_DB: wrapSqlite(keyDb),
    SEARCH_DB: wrapSqlite(searchDb),
    WIKI_BUCKET: memoryBucket(),
    WIKI_PREFIX: "wiki/",
    ...envExtra,
  };
  const sessionFor = async (email, extra = {}) => "sarn_session=" + await signToken({
    sub: email, google_sub: "g-" + email, iat: Date.now(), exp: Date.now() + 3600000,
    totp_at: Date.now(), mfa_verified: true, factor: await factorId(SEEDS[email], env), ...extra,
  }, env.SESSION_SECRET);
  const send = (path, headers = {}, method = "GET", body) => worker.fetch(new Request(origin + path,
    { method, headers, body: body && JSON.stringify(body) }), env, { waitUntil() {} });
  return { env, searchDb, sessionFor, send };
}

const READ_ROUTES = [
  "/api/admin/console/me",
  "/api/admin/console/status",
  "/api/admin/index/jobs",
  "/api/admin/index/job?job_id=job_1",
];

function assertNoSecrets(text) {
  for (const value of SECRET_VALUES) assert.ok(!text.includes(value), "payload leaked a secret value");
  assert.doesNotMatch(text, /sealed|api_key"|client_secret|Bearer /i);
}

test("console routes deny anonymous, agent bearer, unverified MFA and ordinary humans", async () => {
  const { send, sessionFor } = fixture();
  const admin = await sessionFor(ADMIN);
  const member = await sessionFor(USER);
  const pending = await sessionFor(ADMIN, { mfa_verified: false, totp_at: undefined });
  for (const path of READ_ROUTES) {
    assert.equal((await send(path)).status, 401, "anonymous " + path);
    // A Bearer credential is rejected even when an admin cookie is also present.
    const bearer = await send(path, { Cookie: admin, Authorization: "Bearer sarn_v1_AAAAAAAAAAAAAAAA." + "a".repeat(43) });
    assert.equal(bearer.status, 401, "bearer " + path);
    assert.equal((await send(path, { Cookie: pending })).status, 401, "mfa pending " + path);
    const denied = await send(path, { Cookie: member });
    assert.equal(denied.status, 403, "member " + path);
    assert.equal((await denied.json()).error, "admin_required");
  }
});

test("console me returns server-confirmed role and sections without secrets", async () => {
  const { send, sessionFor } = fixture();
  const res = await send("/api/admin/console/me", { Cookie: await sessionFor(ADMIN) });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("cache-control"), "private, no-store");
  const text = await res.text();
  assertNoSecrets(text);
  const body = JSON.parse(text);
  assert.equal(body.role, "owner"); // OWNER_EMAILS unset → KEY_ADMIN_EMAILS are owners (existing rbac policy)
  assert.deepEqual(body.sections, { overview: true, keys: true, index: true, embedding: true, wiki_admin: false, system: false });
});

test("console status reports zero catalog explicitly, unknown cron, and never calls the provider", async () => {
  const { send, sessionFor } = fixture();
  const realFetch = globalThis.fetch;
  let outbound = 0;
  globalThis.fetch = async () => { outbound++; throw new Error("no outbound calls allowed"); };
  try {
    const res = await send("/api/admin/console/status", { Cookie: await sessionFor(ADMIN) });
    assert.equal(res.status, 200);
    const text = await res.text();
    assertNoSecrets(text);
    const body = JSON.parse(text);
    assert.ok(Date.parse(body.checked_at) > 0);
    assert.equal(body.role, "owner");
    assert.deepEqual(body.flags, { SEARCH_CATALOG: true, AUTO_INDEX: true, SEARCH_VECTOR: true });
    assert.equal(body.bindings_status.search_db, true);
    assert.equal(body.bindings_status.wiki_bucket, true);
    assert.equal(body.bindings_status.wiki_vectorize, false);
    assert.equal(body.catalog.available, true);
    assert.equal(body.catalog.counts.total, 0);
    assert.equal(body.catalog.complete, null, "never reconciled is unknown, not complete");
    assert.equal(body.catalog.last_reconciled_at, null);
    assert.equal(body.vector.enabled, false, "flag on but binding missing is not enabled");
    assert.equal(body.vector.active_generation, null);
    assert.deepEqual(body.outbox, { pending: 0, processing: 0, failed: 0, dlq: 0, oldest_pending_at: null });
    assert.equal(body.cron_last_run, null);
    assert.equal(body.provider.configured, false);
    assert.equal(body.provider_test, null, "no persisted provider test is reported as unknown");
    assert.equal(outbound, 0);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("console status separates accepted from ready vectors and reports provider profile", async () => {
  const { send, sessionFor, searchDb, env } = fixture();
  env.WIKI_VECTORIZE = { upsert: async () => ({}), deleteByIds: async () => ({}), query: async () => ({ matches: [] }) };
  const now = Date.now();
  const insert = searchDb.prepare(`INSERT INTO documents(doc_id,path,title,modified_at,index_state,vector_state,created_at,updated_at,visibility,state)
    VALUES(?,?,?,?,?,?,?,?,?,?)`);
  insert.run("d1", "notes/a.md", "A", now, "ready", "accepted", now, now, "shared", "active");
  insert.run("d2", "notes/b.md", "B", now, "ready", "ready", now, now, "shared", "active");
  insert.run("d3", "notes/c.md", "C", now, "stale", "none", now, now, "shared", "active");
  insert.run("d4", "notes/d.md", "D", now, "ready", "ready", now, now, "shared", "trashed");
  searchDb.prepare(`INSERT INTO reconcile_state(scope_key,r2_cursor,last_started_at,last_completed_at,last_status,scanned_count,repaired_count,updated_at)
    VALUES('global',NULL,?,?,'completed',3,1,?)`).run(now - 10, now, now);
  searchDb.prepare(`INSERT INTO index_outbox(event_id,idempotency_key,doc_id,path,revision,kind,state,created_at,updated_at)
    VALUES('e1','k1','d3','notes/c.md',1,'upsert','pending',?,?)`).run(now - 5000, now);
  searchDb.prepare(`INSERT INTO embedding_profiles(profile_id,provider,base_url,credential_ref,model_id,expected_dimensions,enabled,auto_index,updated_by,updated_at)
    VALUES('default','9router','https://router.example.test/v1','NINEROUTER_EMBEDDING_KEY','bge-m3',1024,1,0,'owner',?)`).run(now);
  const body = await (await send("/api/admin/console/status", { Cookie: await sessionFor(ADMIN) })).json();
  assert.equal(body.catalog.counts.total, 3);
  assert.equal(body.catalog.counts.ready, 2);
  assert.equal(body.catalog.counts.stale, 1);
  assert.equal(body.catalog.complete, true);
  assert.equal(body.catalog.last_reconciled_at, new Date(now).toISOString());
  assert.equal(body.vector.counts.accepted, 1);
  assert.equal(body.vector.counts.ready, 1);
  assert.equal(body.vector.counts.none, 1);
  assert.equal(body.vector.enabled, true);
  assert.equal(body.outbox.pending, 1);
  assert.equal(body.outbox.oldest_pending_at, new Date(now - 5000).toISOString());
  assert.equal(body.provider.configured, true);
  assert.equal(body.provider.provider, "9router");
  assert.equal(body.provider.model_id, "bge-m3");
  assert.equal(body.provider.dimensions, 1024);
  assert.equal(body.provider.enabled, true);
  assert.equal(body.provider.auto_index, false);
  assert.match(body.provider.generation, /^9router:bge-m3:d1024:/);
});

test("missing SEARCH_DB or missing tables degrade to unavailable instead of failing", async () => {
  const noDb = fixture({ envExtra: { SEARCH_DB: undefined } });
  const res = await noDb.send("/api/admin/console/status", { Cookie: await noDb.sessionFor(ADMIN) });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.bindings_status.search_db, false);
  assert.equal(body.catalog.available, false);
  assert.equal(body.catalog.counts, null);
  assert.equal(body.outbox, null);
  assert.equal(body.cron_last_run, null);
  assert.equal((await noDb.send("/api/admin/index/jobs", { Cookie: await noDb.sessionFor(ADMIN) })).status, 503);

  const empty = fixture({ schema: false });
  const res2 = await empty.send("/api/admin/console/status", { Cookie: await empty.sessionFor(ADMIN) });
  assert.equal(res2.status, 200);
  const body2 = await res2.json();
  assert.equal(body2.catalog.available, false);
  assert.equal(body2.cron_last_run, null);
});

test("index jobs list is bounded, filterable, sanitized, and job detail reuses the job service", async () => {
  const { send, sessionFor, searchDb } = fixture();
  const cookie = { Cookie: await sessionFor(ADMIN) };
  const now = Date.now();
  const insert = searchDb.prepare(`INSERT INTO index_jobs(job_id,requested_by,scope_prefix,mode,status,processed_count,failed_count,estimated_tokens,sanitized_error,created_at,updated_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?)`);
  for (let i = 0; i < 60; i++) {
    insert.run(`job_${String(i).padStart(2, "0")}`, i % 2 ? "ops.person@example.org" : "Hermes-bot", "notes/", "missing",
      i % 3 === 0 ? "failed" : "succeeded", i, i % 3 === 0 ? 1 : 0, 100, i % 3 === 0 ? "indexing_failed" : null, now + i, now + i);
  }
  insert.run("plan_only", ADMIN, "", "missing", "preview", 0, 0, 0, null, now + 100, now + 100);

  const first = await send("/api/admin/index/jobs?limit=500", cookie);
  assert.equal(first.status, 200);
  const page1 = await first.json();
  assert.equal(page1.jobs.length, 50, "limit is clamped to 50");
  assert.equal(page1.jobs[0].job_id, "job_59", "latest first");
  assert.ok(!page1.jobs.some(j => j.status === "preview"), "previews are plans, not jobs");
  assertNoSecrets(JSON.stringify(page1));
  assert.ok(!JSON.stringify(page1).includes("@example.org"), "actor emails are reduced to safe labels");
  assert.equal(page1.jobs.find(j => j.job_id === "job_59").requested_by, "ops.person");
  assert.equal(page1.jobs.find(j => j.job_id === "job_58").requested_by, "Hermes-bot");
  assert.ok(page1.next_cursor);

  const page2 = await (await send("/api/admin/index/jobs?limit=50&cursor=" + encodeURIComponent(page1.next_cursor), cookie)).json();
  assert.equal(page2.jobs.length, 10);
  assert.equal(page2.next_cursor, null);

  const failed = await (await send("/api/admin/index/jobs?status=failed&limit=5", cookie)).json();
  assert.equal(failed.jobs.length, 5);
  assert.ok(failed.jobs.every(j => j.status === "failed" && j.sanitized_error === "indexing_failed"));

  assert.equal((await send("/api/admin/index/jobs?status=drop%20table", cookie)).status, 400);
  assert.equal((await send("/api/admin/index/jobs?cursor=not-a-cursor", cookie)).status, 400);

  const detail = await send("/api/admin/index/job?job_id=job_10", cookie);
  assert.equal(detail.status, 200);
  const job = await detail.json();
  assert.equal(job.job_id, "job_10");
  assert.equal(job.processed_count, 10);
  assert.equal((await send("/api/admin/index/job?job_id=missing", cookie)).status, 404);
  assert.equal((await send("/api/admin/index/job", cookie)).status, 400);
});

test("console read routes are GET-only; no job is created by viewing status", async () => {
  const { send, sessionFor, searchDb } = fixture();
  const cookie = await sessionFor(ADMIN);
  for (const path of ["/api/admin/console/status", "/api/admin/index/jobs"]) {
    const res = await send(path, { Cookie: cookie, Origin: origin, "Content-Type": "application/json" }, "POST", {});
    assert.equal(res.status, 405, path);
  }
  await send("/api/admin/console/status", { Cookie: cookie });
  await send("/api/admin/index/jobs", { Cookie: cookie });
  assert.equal(searchDb.prepare("SELECT COUNT(*) AS n FROM index_jobs").get().n, 0);
  assert.equal(searchDb.prepare("SELECT COUNT(*) AS n FROM action_plans").get().n, 0);
});

test("scheduled Cron records a persistent run summary and respects the auto_index gate", async () => {
  const { env, send, sessionFor, searchDb } = fixture();
  env.WIKI_BUCKET.store.set("wiki/notes/cron.md", "# Cron\n\nIndexed by cron.");
  const waited = [];
  await worker.scheduled({}, env, { waitUntil(p) { waited.push(p); } });
  await Promise.all(waited);
  const run = searchDb.prepare("SELECT * FROM cron_runs ORDER BY started_at DESC LIMIT 1").get();
  assert.equal(run.status, "succeeded");
  assert.equal(run.vector_embed_allowed, 0, "no profile → vector embedding not allowed");
  assert.equal(run.reconcile_scanned, 1);
  assert.equal(run.reconcile_completed_pass, 1);
  assert.ok(run.finished_at >= run.started_at);

  const body = await (await send("/api/admin/console/status", { Cookie: await sessionFor(ADMIN) })).json();
  assert.equal(body.cron_last_run.status, "succeeded");
  assert.equal(body.cron_last_run.reconcile.scanned, 1);
  assert.equal(body.cron_last_run.vector_embed_allowed, false);
  assert.equal(body.catalog.counts.total, 1);

  // Flag off → recorded as skipped, nothing indexed.
  env.AUTO_INDEX = "false";
  const waited2 = [];
  await worker.scheduled({}, env, { waitUntil(p) { waited2.push(p); } });
  await Promise.all(waited2);
  const skipped = searchDb.prepare("SELECT * FROM cron_runs ORDER BY started_at DESC, rowid DESC LIMIT 1").get();
  assert.equal(skipped.status, "skipped");
  assert.equal(skipped.skip_reason, "auto_index_disabled");
});

test("scheduled Cron records failure stage without leaking error details and old runs are pruned", async () => {
  const { env, searchDb } = fixture();
  const old = Date.now() - 40 * 86400000;
  searchDb.prepare("INSERT INTO cron_runs(run_id,started_at,status) VALUES('old',?,'succeeded')").run(old);
  env.WIKI_BUCKET.list = async () => { throw new Error("secret upstream body https://x.test/?token=abc"); };
  const waited = [];
  await worker.scheduled({}, env, { waitUntil(p) { waited.push(p); } });
  await Promise.all(waited);
  const run = searchDb.prepare("SELECT * FROM cron_runs ORDER BY started_at DESC LIMIT 1").get();
  assert.equal(run.status, "partial", "outbox drain succeeded before reconcile failed");
  assert.equal(run.error_code, "reconcile_failed");
  assert.ok(!JSON.stringify(run).includes("token=abc"));
  assert.equal(searchDb.prepare("SELECT COUNT(*) AS n FROM cron_runs WHERE run_id = 'old'").get().n, 0);
});
