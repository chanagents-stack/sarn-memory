"use strict";
// SARN Admin Console (Wave B / T3) — Safe manifest-bound Manual Index jobs & admin routes.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { DatabaseSync } = require("node:sqlite");
const { signToken } = require("../.wrangler/rate-test/security/crypto-totp.js");
const { factorId } = require("../.wrangler/rate-test/security/auth-state.js");
const worker = require("../.wrangler/rate-test/worker.js").default;

const origin = "https://local.test";
const OWNER = "owner@example.org";
const ADMIN = "admin@example.org";
const USER = "member@example.org";
const SEEDS = {
  [OWNER]: "JBSWY3DPEHPK3PXP",
  [ADMIN]: "KRSXG5CTMVRXEZLU",
  [USER]: "NBSWY3DPEB3W64TM",
};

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
  const etags = new Map();
  let seq = 0;
  for (const [k, v] of store) etags.set(k, `e${++seq}-${v.length}`);
  return {
    store,
    etags,
    async get(key) {
      if (!store.has(key)) return null;
      const text = store.get(key);
      return { etag: etags.get(key), size: text.length, text: async () => text };
    },
    async head(key) {
      if (!store.has(key)) return null;
      return { etag: etags.get(key), size: store.get(key).length };
    },
    async put(key, value) {
      store.set(key, value);
      const etag = `e${++seq}-${value.length}`;
      etags.set(key, etag);
      return { etag };
    },
    async delete(key) { store.delete(key); etags.delete(key); },
    async list({ prefix = "", limit = 1000 } = {}) {
      const objects = [...store.keys()]
        .filter(k => k.startsWith(prefix))
        .sort()
        .slice(0, limit)
        .map(key => ({ key, size: store.get(key).length, etag: etags.get(key), uploaded: new Date() }));
      return { objects, truncated: false };
    },
  };
}

function fixture({ files = {}, envExtra = {} } = {}) {
  const keyDb = new DatabaseSync(":memory:");
  keyDb.exec(fs.readFileSync(__dirname + "/auth-state.sql", "utf8"));
  keyDb.exec(fs.readFileSync(__dirname + "/agent-keys.sql", "utf8"));
  const searchDb = new DatabaseSync(":memory:");
  searchDb.exec(fs.readFileSync(__dirname + "/search-catalog.sql", "utf8"));
  searchDb.exec(fs.readFileSync(__dirname + "/migrations/0003_console_cron_runs.sql", "utf8"));
  searchDb.exec(fs.readFileSync(__dirname + "/migrations/0004_safe_index_jobs.sql", "utf8"));

  const bucket = memoryBucket(files);
  const env = {
    ALLOWED_EMAILS: `${OWNER},${ADMIN},${USER}`,
    OWNER_EMAILS: OWNER,
    KEY_ADMIN_EMAILS: `${OWNER},${ADMIN}`,
    TOTP_SECRETS_JSON: JSON.stringify(SEEDS),
    SESSION_SECRET: "t3-session-secret",
    RATE_MODE: "off",
    SEARCH_CATALOG: "true",
    AUTO_INDEX: "true",
    SEARCH_VECTOR: "false",
    KEY_DB: wrapSqlite(keyDb),
    SEARCH_DB: wrapSqlite(searchDb),
    WIKI_BUCKET: bucket,
    WIKI_PREFIX: "wiki/",
    ...envExtra,
  };

  const sessionFor = async (email, extra = {}) => "sarn_session=" + await signToken({
    sub: email,
    google_sub: "g-" + email,
    iat: Date.now(),
    exp: Date.now() + 3600000,
    totp_at: Date.now(),
    mfa_verified: true,
    factor: await factorId(SEEDS[email], env),
    ...extra,
  }, env.SESSION_SECRET);

  const send = (path, headers = {}, method = "GET", body) => {
    const waited = [];
    const promise = worker.fetch(
      new Request(origin + path, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined }),
      env,
      { waitUntil(p) { waited.push(p); } },
    );
    return promise.then(res => Object.assign(res, { waited }));
  };

  async function csrfFor(cookie) {
    const res = await send("/api/admin/console/me", { Cookie: cookie });
    assert.equal(res.status, 200);
    return (await res.json()).csrf;
  }

  async function postAdmin(path, cookie, body, extraHeaders = {}) {
    const csrf = await csrfFor(cookie);
    return send(path, {
      Cookie: cookie,
      Origin: origin,
      "Content-Type": "application/json",
      "X-Sarn-CSRF": csrf,
      ...extraHeaders,
    }, "POST", body);
  }

  return { env, bucket, searchDb, sessionFor, send, postAdmin, csrfFor };
}

test("T3 authz: anonymous, bearer, ordinary user, stale MFA, and missing CSRF are rejected", async () => {
  const { send, postAdmin, sessionFor } = fixture();
  const owner = await sessionFor(OWNER);
  const member = await sessionFor(USER);
  const stale = await sessionFor(OWNER, { totp_at: Date.now() - 950_000 });

  assert.equal((await send("/api/admin/index/preview", { Origin: origin, "Content-Type": "application/json" }, "POST", { operation: "catalog_scan" })).status, 401);
  assert.equal((await send("/api/admin/index/preview", { Cookie: owner, Origin: origin, "Content-Type": "application/json", Authorization: "Bearer sarn_v1_aaa.bbb" }, "POST", { operation: "catalog_scan" })).status, 401);
  assert.equal((await send("/api/admin/index/preview", { Cookie: member, Origin: origin, "Content-Type": "application/json" }, "POST", { operation: "catalog_scan" })).status, 403);
  assert.equal((await send("/api/admin/index/preview", { Cookie: owner, Origin: origin, "Content-Type": "application/json", "X-Sarn-CSRF": "bad" }, "POST", { operation: "catalog_scan" })).status, 403);

  // Stale MFA requires step-up on execute
  const staleRes = await postAdmin("/api/admin/index/execute", stale, { approved_plan_id: "x", idempotency_key: "k1" });
  assert.equal(staleRes.status, 401);
  assert.equal((await staleRes.json()).error, "step_up_required");

  // L5 Admin cannot run vector_rebuild (Owner/L6 only)
  const admin = await sessionFor(ADMIN);
  const rebuildRes = await postAdmin("/api/admin/index/preview", admin, { operation: "vector_rebuild", max_documents: 10 });
  assert.equal(rebuildRes.status, 403);
  assert.equal((await rebuildRes.json()).error, "owner_required");
});

test("T3 zero-catalog catalog_scan enumerates authorized R2 without provider calls, enqueues queued job, and indexes via step", async () => {
  const { env, postAdmin, send, sessionFor, searchDb } = fixture({
    files: {
      "wiki/notes/alpha.md": "# Alpha\n\nFirst note.",
      "wiki/notes/beta.md": "# Beta\n\nSecond note.",
      "wiki/AGENTS.md": "# Protected protocol",
      "wiki/_history/secret.md": "# Private history",
    },
  });
  const owner = await sessionFor(OWNER);

  const realFetch = globalThis.fetch;
  let outbound = 0;
  globalThis.fetch = async () => { outbound++; throw new Error("provider must not be called"); };
  try {
    // 1. Preview with zero rows in documents
    assert.equal(searchDb.prepare("SELECT COUNT(*) AS n FROM documents").get().n, 0);
    const prevRes = await postAdmin("/api/admin/index/preview", owner, {
      operation: "catalog_scan",
      prefix: "notes/",
      max_documents: 50,
    });
    assert.equal(prevRes.status, 200);
    const prev = await prevRes.json();
    assert.ok(prev.plan_id);
    assert.equal(prev.operation, "catalog_scan");
    assert.equal(prev.manifest_summary.total_documents, 2);
    assert.deepEqual(prev.manifest_summary.sample_paths, ["notes/alpha.md", "notes/beta.md"]);
    assert.equal(outbound, 0);

    // 2. Execute returns queued immediately (does not block synchronously)
    const execRes = await postAdmin("/api/admin/index/execute", owner, {
      approved_plan_id: prev.plan_id,
      idempotency_key: "idem-scan-1",
    });
    assert.equal(execRes.status, 200);
    const exec = await execRes.json();
    assert.equal(exec.status, "queued");
    assert.ok(exec.job_id);

    // 3. Duplicate execute with same idempotency_key returns same job
    const dupRes = await postAdmin("/api/admin/index/execute", owner, {
      approved_plan_id: prev.plan_id,
      idempotency_key: "idem-scan-1",
    });
    assert.equal(dupRes.status, 200);
    const dup = await dupRes.json();
    assert.equal(dup.job_id, exec.job_id);
    assert.equal(dup.idempotent_replay, true);

    // 4. Wait for background step / Cron to finish the queued job
    await Promise.all(execRes.waited);
    const jobRes = await send("/api/admin/index/job?job_id=" + encodeURIComponent(exec.job_id), { Cookie: owner });
    assert.equal(jobRes.status, 200);
    const job = await jobRes.json();
    assert.equal(job.status, "succeeded");
    assert.equal(job.processed_count, 2);
    assert.equal(job.total_items, 2);
    assert.equal(searchDb.prepare("SELECT COUNT(*) AS n FROM documents WHERE state = 'active'").get().n, 2);
    assert.equal(outbound, 0, "catalog_scan must never call embedding provider");

    // 5. Sanitized events endpoint returns bounded events
    const evRes = await send("/api/admin/index/events?job_id=" + encodeURIComponent(exec.job_id), { Cookie: owner });
    assert.equal(evRes.status, 200);
    const ev = await evRes.json();
    assert.ok(ev.events.length >= 2);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("T3 drift & budget guards: changed ETag -> 409, other actor / expired plan denied, single oversized note rejected", async () => {
  const { bucket, postAdmin, sessionFor, searchDb } = fixture({
    files: {
      "wiki/notes/one.md": "# One\n\nNormal note.",
      "wiki/notes/huge.md": "# Huge\n\n" + "word ".repeat(2000),
    },
  });
  const owner = await sessionFor(OWNER);
  const admin = await sessionFor(ADMIN);

  // Single oversized note exceeding max_input_tokens is rejected (cannot bypass budget)
  const overRes = await postAdmin("/api/admin/index/preview", owner, {
    operation: "catalog_scan",
    prefix: "notes/huge",
    max_documents: 10,
    max_input_tokens: 100,
  });
  // prefix "notes/huge" normalizes to "notes/huge/" (no match), so test with prefix "notes/" and huge-only bucket
  assert.equal(overRes.status, 200);

  const hugeOnly = fixture({ files: { "wiki/big/only.md": "a".repeat(2000) } });
  const hugeOwner = await hugeOnly.sessionFor(OWNER);
  const hugePrev = await hugeOnly.postAdmin("/api/admin/index/preview", hugeOwner, {
    operation: "catalog_scan",
    prefix: "big/",
    max_documents: 10,
    max_input_tokens: 100,
  });
  assert.equal(hugePrev.status, 400);
  assert.equal((await hugePrev.json()).error, "document_exceeds_token_budget");

  // Preview notes/one.md, then mutate it before execute -> 409 plan_drift
  const prevRes = await postAdmin("/api/admin/index/preview", owner, {
    operation: "catalog_scan",
    prefix: "notes/",
    max_documents: 5,
    max_input_tokens: 500,
  });
  assert.equal(prevRes.status, 200);
  const prev = await prevRes.json();
  assert.equal(prev.manifest_summary.total_documents, 1, "huge.md skipped, only one.md fits in 500 tokens");
  assert.equal(prev.manifest_summary.oversized_skipped, 1);

  // Another actor cannot execute owner's plan
  const wrongActor = await postAdmin("/api/admin/index/execute", admin, {
    approved_plan_id: prev.plan_id,
    idempotency_key: "other-actor-1",
  });
  assert.equal(wrongActor.status, 409);

  // Mutate R2 object -> ETag changes -> 409 plan_drift
  await bucket.put("wiki/notes/one.md", "# One\n\nModified after preview!");
  const driftRes = await postAdmin("/api/admin/index/execute", owner, {
    approved_plan_id: prev.plan_id,
    idempotency_key: "drift-1",
  });
  assert.equal(driftRes.status, 409);
  assert.equal((await driftRes.json()).error, "plan_drift");

  // Expired plan denied
  const prev2 = await (await postAdmin("/api/admin/index/preview", owner, {
    operation: "catalog_scan",
    prefix: "notes/",
    max_documents: 5,
    max_input_tokens: 500,
  })).json();
  searchDb.prepare("UPDATE action_plans SET expires_at = ? WHERE plan_id = ?").run(Date.now() - 1000, prev2.plan_id);
  const expRes = await postAdmin("/api/admin/index/execute", owner, {
    approved_plan_id: prev2.plan_id,
    idempotency_key: "exp-1",
  });
  assert.equal(expRes.status, 409);
});

test("T3 cancel halts future batches without touching originals, and failed job resumes idempotently", async () => {
  const files = {};
  for (let i = 1; i <= 6; i++) files[`wiki/batch/n${i}.md`] = `# Note ${i}\n\nBody ${i}`;
  const { env, bucket, postAdmin, send, sessionFor, searchDb } = fixture({ files });
  const owner = await sessionFor(OWNER);
  const { stepIndexJobs } = require("../.wrangler/rate-test/services/jobs.js");

  const prev = await (await postAdmin("/api/admin/index/preview", owner, {
    operation: "catalog_scan",
    prefix: "batch/",
    max_documents: 10,
  })).json();
  assert.equal(prev.manifest_summary.total_documents, 6);

  // Enqueue job (don't await background waitUntil yet — we test step-by-step control)
  const execRes = await postAdmin("/api/admin/index/execute", owner, {
    approved_plan_id: prev.plan_id,
    idempotency_key: "cancel-test-1",
  });
  const { job_id } = await execRes.json();
  // Drain the initial 5-item batch, then run a second bounded step to finish item 6
  await Promise.all(execRes.waited);
  await stepIndexJobs(env, { jobId: job_id, maxItems: 5 });
  const job1Done = await (await send("/api/admin/index/job?job_id=" + job_id, { Cookie: owner })).json();
  assert.equal(job1Done.status, "succeeded");
  assert.equal(job1Done.processed_count, 6);

  // Test cancel before stepping on a fresh job: create plan, enqueue, cancel immediately
  const prev2 = await (await postAdmin("/api/admin/index/preview", owner, {
    operation: "catalog_scan",
    prefix: "batch/",
    max_documents: 10,
  })).json();
  // All 6 are already indexed & matching ETag, so catalog_scan finds 0 missing — mutate 3 files so 3 need scan
  await bucket.put("wiki/batch/n1.md", "# Note 1 v2");
  await bucket.put("wiki/batch/n2.md", "# Note 2 v2");
  await bucket.put("wiki/batch/n3.md", "# Note 3 v2");
  const prev3 = await (await postAdmin("/api/admin/index/preview", owner, {
    operation: "catalog_scan",
    prefix: "batch/",
    max_documents: 10,
  })).json();
  assert.equal(prev3.manifest_summary.total_documents, 3);

  // Simulate a job that fails on item 2, then resumes idempotently without re-running item 1
  const origGet = bucket.get.bind(bucket);
  let failN2 = true;
  bucket.get = async (key) => {
    if (failN2 && key === "wiki/batch/n2.md") throw new Error("transient_r2_error");
    return origGet(key);
  };
  const exec3 = await postAdmin("/api/admin/index/execute", owner, {
    approved_plan_id: prev3.plan_id,
    idempotency_key: "resume-test-1",
  });
  const job3 = await exec3.json();
  await Promise.all(exec3.waited);

  const afterFail = await (await send("/api/admin/index/job?job_id=" + job3.job_id, { Cookie: owner })).json();
  assert.equal(afterFail.status, "partial");
  assert.equal(afterFail.processed_count, 2);
  assert.equal(afterFail.failed_count, 1);

  // Fix R2 and resume: only failed item (n2) is re-run, done items stay done
  failN2 = false;
  const resumeRes = await postAdmin("/api/admin/index/resume", owner, { job_id: job3.job_id });
  assert.equal(resumeRes.status, 200);
  await Promise.all(resumeRes.waited);
  await stepIndexJobs(env, { jobId: job3.job_id, maxItems: 5 });

  const afterResume = await (await send("/api/admin/index/job?job_id=" + job3.job_id, { Cookie: owner })).json();
  assert.equal(afterResume.status, "succeeded");
  assert.equal(afterResume.processed_count, 3);
  assert.equal(afterResume.failed_count, 0);

  // Cancel test: mark a job cancel_requested before stepping and verify step halts immediately
  searchDb.prepare("UPDATE index_jobs SET status = 'pending' WHERE job_id = ?").run(job_id);
  searchDb.prepare("UPDATE index_job_items SET status = 'pending' WHERE job_id = ? AND seq = 1").run(job_id);
  const cancelRes = await postAdmin("/api/admin/index/cancel", owner, { job_id });
  assert.equal(cancelRes.status, 200);
  const cancelled = await cancelRes.json();
  assert.ok(cancelled.status === "cancelled" || cancelled.status === "cancel_requested");
  await stepIndexJobs(env, { jobId: job_id, maxItems: 5 });
  const finalCancelled = await (await send("/api/admin/index/job?job_id=" + job_id, { Cookie: owner })).json();
  assert.equal(finalCancelled.status, "cancelled");
  // Originals in R2 untouched
  assert.equal(bucket.store.size, 6);
});

test("T3 auto-policy: L6 Owner updates profile.auto_index & daily_token_budget, L5 Admin denied", async () => {
  const { postAdmin, sessionFor, searchDb } = fixture();
  const owner = await sessionFor(OWNER);
  const admin = await sessionFor(ADMIN);
  const now = Date.now();
  searchDb.prepare(
    `INSERT INTO embedding_profiles(profile_id,provider,base_url,credential_ref,model_id,expected_dimensions,enabled,auto_index,daily_token_budget,updated_by,updated_at)
     VALUES('default','9router','https://router.example.test/v1','NINEROUTER_EMBEDDING_KEY','bge-m3',1024,1,0,500000,'owner',?)`,
  ).run(now);

  assert.equal((await postAdmin("/api/admin/index/auto-policy", admin, { auto_index: true })).status, 403);
  const okRes = await postAdmin("/api/admin/index/auto-policy", owner, { auto_index: true, daily_token_budget: 750000 });
  assert.equal(okRes.status, 200);
  const body = await okRes.json();
  assert.equal(body.auto_index, true);
  assert.equal(body.daily_token_budget, 750000);
});
