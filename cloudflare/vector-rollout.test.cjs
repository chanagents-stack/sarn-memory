"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { createHash, randomBytes } = require("node:crypto");
const { Miniflare, convertV4MiniflareOptions } =
  require("node:module").createRequire(require.resolve("wrangler"))("miniflare");
const {
  drainOutbox,
  promoteAcceptedVectors,
  reconcileCatalog,
} = require("../.wrangler/rate-test/services/indexer.js");
const { listDocuments, searchKeyword, getIndexStatus } = require("../.wrangler/rate-test/services/catalog.js");
const { hybridSearch } = require("../.wrangler/rate-test/services/retrieval.js");
const { submitReindex } = require("../.wrangler/rate-test/services/jobs.js");
const { buildGenerationId } = require("../.wrangler/rate-test/services/embedding.js");
const { saveNineRouterKey } = require("../.wrangler/rate-test/security/embedding-credential.js");

const hash = (s) => createHash("sha256").update(s).digest("base64url");
const rand = (n) => randomBytes(n).toString("base64url");

async function execSchema(db, sqlPath) {
  const raw = fs.readFileSync(sqlPath, "utf8");
  const cleaned = raw
    .split(/\r?\n/)
    .filter((line) => !line.trim().startsWith("--"))
    .join(" ")
    .replace(/\s+/g, " ")
    .replaceAll("; ", ";\n")
    .trim();
  await db.exec(cleaned);
}

test("Catalog & Vector Rollout Gate: backfill, auto_index=0 guard, scoped reindex, accepted->ready, OAuth L3 semantic/hybrid/fallback & no duplicate vectors", async (t) => {
  const master = randomBytes(32).toString("base64");
  const mf = new Miniflare(
    convertV4MiniflareOptions({
      modules: true,
      scriptPath: ".wrangler/oauth-dist/oauth.js",
      compatibilityDate: "2025-05-01",
      kvNamespaces: ["OAUTH_KV"],
      d1Databases: ["KEY_DB", "SEARCH_DB"],
      r2Buckets: ["WIKI_BUCKET"],
      bindings: {
        RATE_MODE: "off",
        SEARCH_CATALOG: "true",
        AUTO_INDEX: "true",
        SEARCH_VECTOR: "true",
        RBAC_V2: "true",
        STRUCTURE_TOOLS: "true",
        OAUTH_ALLOW_EDIT: "true",
        OAUTH_ALLOW_STRUCTURE: "true",
        OAUTH_ALLOW_ADDONS: "true",
        NINEROUTER_BASE_URL: "https://9router.245695.xyz/v1",
        NINEROUTER_CREDENTIAL_MASTER: master,
      },
    }),
  );
  t.after(() => mf.dispose());

  const bucket = await mf.getR2Bucket("WIKI_BUCKET");
  const searchDb = await mf.getD1Database("SEARCH_DB");
  const keyDb = await mf.getD1Database("KEY_DB");
  await execSchema(searchDb, "cloudflare/migrations/0002_embedding_credentials.sql");
  await execSchema(searchDb, "cloudflare/search-catalog.sql");
  await execSchema(keyDb, "cloudflare/agent-keys.sql");

  // Seed realistic R2 corpus including known MCP test note, Thai content, and protected paths
  await bucket.put(
    "wiki/notes/mcp-test-85558754d2654846aba21d7e096e59b7.md",
    "# MCP test\n\nทดสอบระบบค้นหาความจำ SARN ภาษาไทย และ English hybrid search verification.",
  );
  await bucket.put(
    "wiki/concepts/vector-architecture.md",
    "# Vector Architecture\n\nSemantic vector search using 9Router qwen3-embedding-8b.",
  );
  await bucket.put("wiki/log.md", "# Private log\n\nSensitive audit entry");
  await bucket.put("wiki/inbox/dot.md", "# Private inbox\n\nDo not index");
  await bucket.put("wiki/_trash/deleted.md", "# Trashed\n\nDo not index");

  // Configure 9Router profile (exact production model, auto_index=0 so Cron does NOT embed whole wiki!)
  const expectedGen = buildGenerationId("9router", "vercel/alibaba/qwen3-embedding-8b", 1024, null);
  assert.equal(expectedGen, "9router:vercel-alibaba-qwen3-embedding-8b:d1024:md-v1");
  await searchDb
    .prepare(
      `INSERT INTO embedding_profiles(
         profile_id, provider, base_url, credential_ref, model_id, expected_dimensions,
         metric, enabled, auto_index, daily_token_budget, updated_by, updated_at
       ) VALUES ('default', '9router', 'https://9router.245695.xyz/v1', 'NINEROUTER_EMBEDDING_KEY',
                 'vercel/alibaba/qwen3-embedding-8b', 1024, 'cosine', 1, 0, 500000, 'owner', 1)`,
    )
    .run();

  const baseEnv = {
    WIKI_BUCKET: bucket,
    SEARCH_DB: searchDb,
    WIKI_PREFIX: "wiki/",
    SEARCH_CATALOG: "true",
    AUTO_INDEX: "true",
    SEARCH_VECTOR: "true",
    NINEROUTER_BASE_URL: "https://9router.245695.xyz/v1",
    NINEROUTER_CREDENTIAL_MASTER: master,
  };
  await saveNineRouterKey(baseEnv, "https://9router.245695.xyz/v1", "sk-synthetic-test");

  // Mock Vectorize (async mutationId -> delayed visibility) + mock 9Router 1024-dim embeddings
  const vectors = new Map();
  let vectorPublished = false;
  let embedCalls = 0;
  let providerDown = false;
  const makeVec = (seed) => {
    const arr = new Array(1024).fill(0.01);
    arr[0] = seed;
    arr[1] = 1 - seed;
    return arr;
  };
  const fakeVectorize = {
    async upsert(records) {
      for (const r of records) vectors.set(r.id, r);
      return { mutationId: `mut-${vectors.size}` };
    },
    async deleteByIds(ids) {
      for (const id of ids) vectors.delete(id);
    },
    async query(_vec, opts) {
      if (!vectorPublished) return { matches: [] };
      const matches = [];
      for (const r of vectors.values()) {
        if (opts?.filter?.generation && r.metadata?.generation !== opts.filter.generation) continue;
        if (opts?.filter?.visibility && r.metadata?.visibility !== opts.filter.visibility) continue;
        matches.push({ id: r.id, score: 0.94, metadata: r.metadata });
      }
      return { matches };
    },
  };
  const mockFetch = async (_url, init) => {
    if (providerDown) throw new TypeError("provider down");
    embedCalls++;
    const body = JSON.parse(init.body);
    assert.equal(body.model, "vercel/alibaba/qwen3-embedding-8b");
    assert.equal(body.dimensions, 1024);
    const inputs = Array.isArray(body.input) ? body.input : [body.input];
    return new Response(
      JSON.stringify({
        data: inputs.map((_, index) => ({ index, embedding: makeVec(0.75) })),
        model: body.model,
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  };

  const env = { ...baseEnv, WIKI_VECTORIZE: fakeVectorize };
  const l3Principal = {
    actor: "dot_l3",
    role: "agent",
    scope: "edit",
    preset: "L3",
    allowedPrefixes: [],
  };
  const l3ScopedNotes = {
    actor: "dot_l3_notes",
    role: "agent",
    scope: "edit",
    preset: "L3",
    allowedPrefixes: ["notes/"],
  };

  // 1. Initial catalog backfill with allowVectorEmbed=false (matching auto_index=0 Cron guardrail):
  //    MUST index FTS5/catalog without sending ANY doc to 9Router!
  const rec = await reconcileCatalog(env, { maxDocuments: 50, allowVectorEmbed: false });
  assert.equal(rec.completed_pass, true);
  assert.equal(rec.indexed, 2); // ONLY the 2 permitted notes; log.md, inbox/, _trash/ skipped!
  assert.equal(embedCalls, 0, "auto_index=0 Cron must NOT send whole Wiki to 9Router");

  const listed = await listDocuments(env, l3Principal, {});
  assert.equal(listed.ok, true);
  assert.equal(listed.data.catalog_complete, true);
  assert.equal(listed.data.items.length, 2);
  assert.ok(listed.data.items.some((i) => i.path === "notes/mcp-test-85558754d2654846aba21d7e096e59b7.md"));
  assert.ok(!listed.data.items.some((i) => i.path.includes("log.md") || i.path.includes("inbox/") || i.path.includes("_trash/")));

  // Exact filename + Thai + English keyword search
  const exactRes = await searchKeyword(env, l3Principal, { query: "mcp-test-85558754d2654846aba21d7e096e59b7.md" });
  assert.equal(exactRes.ok, true);
  assert.equal(exactRes.data.hits[0].path, "notes/mcp-test-85558754d2654846aba21d7e096e59b7.md");

  const thaiRes = await searchKeyword(env, l3Principal, { query: "ค้นหาความจำ" });
  assert.equal(thaiRes.ok, true);
  assert.equal(thaiRes.data.hits[0].path, "notes/mcp-test-85558754d2654846aba21d7e096e59b7.md");

  // 2. Scoped embedding backfill ONLY for approved prefix `notes/` (dry_run -> approved_plan_id)
  const dryRun = await submitReindex(env, l3Principal, {
    mode: "stale",
    prefix: "notes/",
    dry_run: true,
    max_documents: 10,
    max_input_tokens: 10000,
  });
  assert.equal(dryRun.ok, true);
  assert.equal(dryRun.data.estimated_documents, 1);
  assert.equal(dryRun.data.generation, expectedGen);
  assert.equal(embedCalls, 0, "dry_run must NEVER call 9Router");

  // Execute approved scoped backfill with mockFetch injected via globalThis.fetch temporarily
  const origFetch = globalThis.fetch;
  globalThis.fetch = mockFetch;
  try {
    const exec = await submitReindex(env, l3Principal, {
      mode: "stale",
      prefix: "notes/",
      dry_run: false,
      approved_plan_id: dryRun.data.plan_id,
      idempotency_key: "rollout-notes-1",
      max_documents: 10,
      max_input_tokens: 10000,
    });
    assert.equal(exec.ok, true);
    assert.equal(exec.data.status, "succeeded");
    assert.equal(exec.data.processed_count, 1);
    assert.equal(exec.data.vector_accepted_count, 1);
    assert.equal(exec.data.vector_ready_count, 0);
    assert.equal(embedCalls, 1, "Only approved notes/ doc embedded, NOT concepts/");

    // Status distinguishes accepted (1) from ready (0) BEFORE Vectorize publication!
    const statusBefore = await getIndexStatus(env, l3Principal, {});
    assert.equal(statusBefore.ok, true);
    assert.equal(statusBefore.data.active_generation, expectedGen);
    assert.equal(statusBefore.data.vector_counts.accepted, 1);
    assert.equal(statusBefore.data.vector_counts.ready, 0);
    assert.equal(statusBefore.data.vector_counts.none, 1); // concepts/ untouched!

    // Once Vectorize publishes, promoteAcceptedVectors moves accepted -> ready!
    vectorPublished = true;
    const promo = await promoteAcceptedVectors(env, 10, mockFetch);
    assert.equal(promo.promoted, 1);
    const statusAfter = await getIndexStatus(env, l3Principal, {});
    assert.equal(statusAfter.data.vector_counts.accepted, 0);
    assert.equal(statusAfter.data.vector_counts.ready, 1);

    // 3. Semantic & hybrid search via OAuth L3 principal -> real vector results, no fallback!
    const sem = await hybridSearch(env, l3ScopedNotes, { query: "ความจำของเอเจนต์", mode: "semantic" }, mockFetch);
    assert.equal(sem.ok, true);
    assert.equal(sem.data.mode_used, "semantic");
    assert.equal(sem.data.degraded, false);
    assert.equal(sem.data.hits[0].path, "notes/mcp-test-85558754d2654846aba21d7e096e59b7.md");
    assert.ok(sem.data.hits[0].matched_by.includes("vector"));

    const hyb = await hybridSearch(env, l3ScopedNotes, { query: "MCP test", mode: "hybrid" }, mockFetch);
    assert.equal(hyb.ok, true);
    assert.equal(hyb.data.mode_used, "hybrid");
    assert.equal(hyb.data.degraded, false);
    assert.ok(hyb.data.hits[0].matched_by.includes("vector"));

    // Provider outage -> graceful keyword fallback!
    providerDown = true;
    const fallback = await hybridSearch(env, l3ScopedNotes, { query: "MCP test", mode: "hybrid" }, mockFetch);
    assert.equal(fallback.ok, true);
    assert.equal(fallback.data.mode_used, "keyword");
    assert.equal(fallback.data.degraded, true);
    assert.equal(fallback.data.degraded_reason, "embedding_provider_failed");
    assert.equal(fallback.data.hits[0].path, "notes/mcp-test-85558754d2654846aba21d7e096e59b7.md");
    providerDown = false;

    // 4. Synthetic note create & edit -> Auto Index purges old revision vector IDs (no duplicate vectors!)
    const synthPath = "notes/synthetic-auto-index-check.md";
    await bucket.put(`wiki/${synthPath}`, "# Synthetic V1\n\nInitial version.");
    await searchDb
      .prepare(
        `INSERT INTO index_outbox(event_id,idempotency_key,doc_id,path,revision,kind,state,attempts,created_at,updated_at)
         VALUES('evt-v1','k-v1','doc-synth-1',?,1,'upsert','pending',0,1,1)`,
      )
      .bind(synthPath)
      .run();
    const d1 = await drainOutbox(env, 10);
    assert.equal(d1.processed, 1);
    const v1Ids = [...vectors.keys()].filter((id) => id.startsWith("doc-synth-1:"));
    assert.equal(v1Ids.length, 1);
    assert.match(v1Ids[0], /^doc-synth-1:r1:c0$/);

    // Update to revision 2 -> old r1 vector MUST be deleted and replaced by r2 (still exactly 1 vector!)
    await bucket.put(`wiki/${synthPath}`, "# Synthetic V2\n\nUpdated revision.");
    await searchDb
      .prepare("UPDATE documents SET revision = 2, index_state = 'pending' WHERE doc_id = 'doc-synth-1'")
      .run();
    await searchDb
      .prepare(
        `INSERT INTO index_outbox(event_id,idempotency_key,doc_id,path,revision,kind,state,attempts,created_at,updated_at)
         VALUES('evt-v2','k-v2','doc-synth-1',?,2,'upsert','pending',0,2,2)`,
      )
      .bind(synthPath)
      .run();
    const d2 = await drainOutbox(env, 10);
    assert.equal(d2.processed, 1);
    const v2Ids = [...vectors.keys()].filter((id) => id.startsWith("doc-synth-1:"));
    assert.equal(v2Ids.length, 1, "Old revision vector must be purged so no duplicate vectors accumulate");
    assert.match(v2Ids[0], /^doc-synth-1:r2:c0$/);
  } finally {
    globalThis.fetch = origFetch;
  }
});
