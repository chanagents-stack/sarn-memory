"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const {randomBytes} = require("node:crypto");
const { Miniflare, convertV4MiniflareOptions } =
  require("node:module").createRequire(require.resolve("wrangler"))("miniflare");
const {
  NineRouterEmbeddingProvider,
  VercelAiGatewayEmbeddingProvider,
  WorkersAiEmbeddingProvider,
  runSyntheticEmbeddingTest,
  validateApprovedBaseUrl,
  resolveActiveEmbeddingProvider,
} = require("../.wrangler/rate-test/services/embedding.js");
const { hybridSearch, findRelatedDocuments } = require("../.wrangler/rate-test/services/retrieval.js");
const { reconcileCatalog } = require("../.wrangler/rate-test/worker.js");
const { nineRouterKey, nineRouterCfAccess, vercelAiGatewayKey } = require("../.wrangler/rate-test/security/embedding-credential.js");
const { signToken } = require("../.wrangler/rate-test/security/crypto-totp.js");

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

test("M3: 9Router adapter validates SSRF URLs, ordering, dimensions, NaN, and synthetic consistency", async () => {
  // SSRF / invalid URL rejection
  assert.equal(validateApprovedBaseUrl("http://169.254.169.254/latest"), null);
  assert.equal(validateApprovedBaseUrl("https://10.0.0.5/v1"), null);
  assert.equal(validateApprovedBaseUrl("https://user:pass@router.example/v1"), null);
  assert.equal(validateApprovedBaseUrl("http://router.example/v1"), null);
  assert.equal(validateApprovedBaseUrl("https://router.example/v1/"), "https://router.example/v1");

  // Mock 9Router returning out-of-order data[].index and verifying CF Access headers + dimensions
  const mockFetch = async (url, init) => {
    assert.equal(init.redirect, "manual");
    const hdrs = new Headers(init.headers);
    assert.equal(hdrs.get("authorization"), "Bearer fixture-key");
    assert.equal(hdrs.get("CF-Access-Client-Id"), "cf-client-id-test");
    assert.equal(hdrs.get("CF-Access-Client-Secret"), "cf-client-secret-test");
    if (String(url).endsWith("/models/embedding")) {
      return new Response(JSON.stringify({ data: [{ id: "bge-m3", dimensions: 4, owned_by: "9router" }] }), { status: 200 });
    }
    const req = JSON.parse(init.body);
    assert.equal(req.dimensions, 4);
    return new Response(
      JSON.stringify({
        data: [
          { index: 1, embedding: [0.5, 0.5, 0.5, 0.5] },
          { index: 0, embedding: [0.5, 0.5, 0.5, 0.5] },
        ],
        model: req.model,
      }),
      { status: 200 },
    );
  };

  const provider = new NineRouterEmbeddingProvider({
    baseUrl: "https://router.example/v1",
    apiKey: "fixture-key",
    cfAccessClientId: "cf-client-id-test",
    cfAccessClientSecret: "cf-client-secret-test",
    model: "bge-m3",
    dimensions: 4,
    fetchImpl: mockFetch,
  });

  const models = await provider.discoverModels();
  assert.equal(models[0].id, "bge-m3");

  const testRes = await runSyntheticEmbeddingTest(provider);
  assert.equal(testRes.ok, true);
  assert.equal(testRes.dimensions, 4);
  assert.equal(testRes.consistency_cosine, 1);

  // Reject 3xx redirects deterministically (e.g. Cloudflare Access login redirect)
  const redirectProvider = new NineRouterEmbeddingProvider({
    baseUrl: "https://router.example/v1",
    model: "bge-m3",
    dimensions: 4,
    fetchImpl: async () => new Response(null, { status: 302, headers: { location: "https://team.cloudflareaccess.com/login" } }),
  });
  await assert.rejects(() => redirectProvider.embed(["hello"], "query"), /provider_redirect_blocked/);

  // Reject NaN values
  const nanProvider = new NineRouterEmbeddingProvider({
    baseUrl: "https://router.example/v1",
    model: "bge-m3",
    dimensions: 4,
    fetchImpl: async () =>
      new Response(JSON.stringify({ data: [{ index: 0, embedding: [1, Number.NaN, 0, 0] }] }), { status: 200 }),
  });
  await assert.rejects(() => nanProvider.embed(["hello"], "query"), /embedding_non_finite_value/);

  // Reject > 1536 dims (Vectorize platform limit)
  assert.throws(
    () => new NineRouterEmbeddingProvider({ baseUrl: "https://router.example/v1", model: "large", dimensions: 3072 }),
    /unsupported_dimensions/,
  );

  // Direct Vercel AI Gateway adapter (no CF Access headers, calls https://ai-gateway.vercel.sh/v1/embeddings)
  const vercelProvider = new VercelAiGatewayEmbeddingProvider({
    apiKey: "vck_fixture_test",
    model: "alibaba/qwen3-embedding-8b",
    dimensions: 4,
    fetchImpl: async (url, init) => {
      assert.equal(url, "https://ai-gateway.vercel.sh/v1/embeddings");
      assert.equal(init.redirect, "manual");
      const hdrs = new Headers(init.headers);
      assert.equal(hdrs.get("authorization"), "Bearer vck_fixture_test");
      assert.equal(hdrs.get("CF-Access-Client-Id"), null);
      const body = JSON.parse(init.body);
      assert.equal(body.model, "alibaba/qwen3-embedding-8b");
      assert.equal(body.dimensions, 4);
      return new Response(
        JSON.stringify({ data: [{ index: 0, embedding: [0.25, 0.25, 0.25, 0.25] }] }),
        { status: 200 },
      );
    },
  });
  assert.equal(vercelProvider.provider, "vercel_ai_gateway");
  assert.match(vercelProvider.generation, /^vercel_ai_gateway:alibaba-qwen3-embedding-8b:d4:/);
  const vercelVecs = await vercelProvider.embed(["hello vercel"], "query");
  assert.equal(vercelVecs[0].length, 4);

  // Workers AI fallback adapter
  const wai = new WorkersAiEmbeddingProvider(
    { async run() { return { data: [[0.1, 0.2, 0.3, 0.4]] }; } },
    "@cf/baai/bge-m3",
    4,
  );
  const waiVecs = await wai.embed(["test"], "document");
  assert.equal(waiVecs[0].length, 4);
});

test("M4 & M5: Hybrid RRF search, generation isolation, wiki_related, scoped reindex jobs, and embedding admin", async (t) => {
  const master = randomBytes(32).toString("base64");
  const mf = new Miniflare(
    convertV4MiniflareOptions({
      modules: true,
      scriptPath: ".wrangler/oauth-dist/oauth.js",
      compatibilityDate: "2025-05-01",
      kvNamespaces: ["OAUTH_KV"],
      r2Buckets: ["WIKI_BUCKET"],
      d1Databases: ["KEY_DB", "SEARCH_DB"],
      bindings: {
        RATE_MODE: "off",
        SEARCH_CATALOG: "true",
        SEARCH_VECTOR: "true",
        ALLOWED_EMAILS: "admin@example.org",
        KEY_ADMIN_EMAILS: "admin@example.org",
        TOTP_ACCOUNT_EMAIL: "admin@example.org",
        TOTP_SECRET_BASE32: "JBSWY3DPEHPK3PXP",
        SESSION_SECRET: "wave2-test-secret",
        NINEROUTER_BASE_URL: "https://router.example/v1",
        NINEROUTER_CREDENTIAL_MASTER: master,
        NINEROUTER_EMBEDDING_KEY: "synthetic-embedding-credential",
      },
    }),
  );
  t.after(() => mf.dispose());

  const bucket = await mf.getR2Bucket("WIKI_BUCKET");
  const searchDb = await mf.getD1Database("SEARCH_DB");
  const keyDb = await mf.getD1Database("KEY_DB");
  await execSchema(searchDb,"cloudflare/migrations/0002_embedding_credentials.sql");
  await execSchema(searchDb, "cloudflare/search-catalog.sql");
  await execSchema(keyDb, "cloudflare/agent-keys.sql");
  await execSchema(keyDb, "cloudflare/auth-state.sql");

  await bucket.put(
    "wiki/notes/agent-memory.md",
    "---\ntitle: Agent Memory\ntags: [memory, mcp]\n---\n# Agent Memory\n\nSee [[concepts/hybrid-search]] and `[[notes/code-only]]`.",
  );
  await bucket.put(
    "wiki/concepts/hybrid-search.md",
    "---\ntitle: Hybrid Search\ntags: [memory, vector]\n---\n# Hybrid Search\n\nCombines FTS5 and semantic embeddings.",
  );
  await bucket.put("wiki/notes/code-only.md", "# Code Only\n\nShould not match code-block wikilink.");

  const baseEnv = {
    WIKI_BUCKET: bucket,
    SEARCH_DB: searchDb,
    WIKI_PREFIX: "wiki/",
    SEARCH_CATALOG: "true",
    SEARCH_VECTOR: "true",
    AI: { async run() { return { data: [[0.5, 0.5, 0.5, 0.5]] }; } },
  };
  await reconcileCatalog(baseEnv);

  const hybridDoc = await searchDb.prepare("SELECT doc_id FROM documents WHERE path = 'concepts/hybrid-search.md'").first();
  const activeGen = "workers_ai:@cf-baai-bge-m3:d1024:md-v1";
  const mockVectorize = {
    async upsert() {},
    async deleteByIds() {},
    async query() {
      return {
        matches: [
          { id: "v1", score: 0.95, metadata: { doc_id: hybridDoc.doc_id, generation: activeGen, visibility: "shared" } },
          // Stale generation vector MUST be ignored.
          { id: "v2", score: 0.99, metadata: { doc_id: "nonexistent", generation: "old-gen", visibility: "shared" } },
        ],
      };
    },
  };

  // Use 4-dim Workers AI profile in D1 to match mock AI output
  await searchDb
    .prepare(
      "INSERT INTO embedding_profiles(profile_id,provider,model_id,expected_dimensions,enabled,updated_by,updated_at) VALUES('default','workers_ai','@cf/baai/bge-m3',4,1,'admin@example.org',1)",
    )
    .run();

  const envWithVec = {
    ...baseEnv,
    WIKI_VECTORIZE: {
      ...mockVectorize,
      async query() {
        return {
          matches: [
            { id: "v1", score: 0.95, metadata: { doc_id: hybridDoc.doc_id, generation: "workers_ai:-cf-baai-bge-m3:d4:md-v1", visibility: "shared" } },
          ],
        };
      },
    },
  };

  const principal = { actor: "dot", role: "agent", scope: "read" };
  const hyb = await hybridSearch(envWithVec, principal, { query: "semantic embeddings", mode: "hybrid", limit: 5 });
  assert.equal(hyb.ok, true);
  assert.equal(hyb.data.mode_used, "hybrid");
  assert.equal(hyb.data.degraded, false);
  assert.equal(hyb.data.hits[0].path, "concepts/hybrid-search.md");
  assert.ok(hyb.data.hits[0].matched_by.includes("vector"));

  // Graceful degradation when embedding provider throws
  const degradedRes = await hybridSearch(
    { ...envWithVec, AI: { async run() { throw new Error("provider_down"); } } },
    principal,
    { query: "semantic embeddings", mode: "hybrid", limit: 5 },
  );
  assert.equal(degradedRes.ok, true);
  assert.equal(degradedRes.data.mode_used, "keyword");
  assert.equal(degradedRes.data.degraded, true);

  // wiki_related finds wikilink + shared tags, ignores code-block wikilink
  const rel = await findRelatedDocuments(baseEnv, principal, { path: "notes/agent-memory.md" });
  assert.equal(rel.ok, true);
  assert.equal(rel.data.related.length, 1);
  assert.equal(rel.data.related[0].path, "concepts/hybrid-search.md");
  assert.deepEqual(rel.data.related[0].reason.sort(), ["shared_tags", "wikilink"]);

  // Embedding Admin API: requires admin session + CSRF + step-up TOTP, never exposes plaintext key
  const session = await signToken(
    {
      sub: "admin@example.org",
      google_sub: "g-1",
      mfa_verified: true,
      totp_at: Date.now(),
      iat: Date.now(),
      exp: Date.now() + 3600_000,
    },
    "wave2-test-secret",
  );
  const cookie = { Cookie: "sarn_session=" + session };
  const getProf = await mf.dispatchFetch("https://local.test/api/admin/embedding/profile", { headers: cookie });
  assert.equal(getProf.status, 200);
  const profData = await getProf.json();
  assert.ok(profData.csrf);

  assert.equal(profData.credential_configured, true);
  assert.equal(profData.approved_base_url, "https://router.example/v1");
  assert.doesNotMatch(JSON.stringify(profData), /synthetic-embedding-credential|fixture-9router/);
  const profile = {
    provider: "9router", base_url: "https://router.example/v1", model_id: "bge-m3",
    expected_dimensions: 1024, enabled: false,
  };
  const post = (fields, options = {}) => mf.dispatchFetch(
    "https://local.test/api/admin/embedding/" + (options.route ?? "profile"), {
      method:"POST", headers: {...cookie, Origin:"https://local.test",
        "Content-Type":"application/json", "X-Sarn-CSRF":profData.csrf, ...options.headers},
      body:JSON.stringify(fields),
    });
  assert.equal((await post({...profile,api_key:"fixture-must-not-persist"})).status,400);
  assert.equal((await post({...profile,base_url:"https://other.example/v1"})).status,400);
  assert.equal((await post(profile,{headers:{"X-Sarn-CSRF":"invalid"}})).status,403);
  const old = Date.now() - 16 * 60_000;
  const stale = await signToken({
    sub:"admin@example.org",google_sub:"g-1",mfa_verified:true,totp_at:old,
    iat:old,exp:Date.now()+60000,
  },"wave2-test-secret");
  assert.equal((await post(profile,{headers:{Cookie:"sarn_session="+stale}})).status,401);
  assert.equal(profData.credential_store_ready,true);
  const credential = {api_key:"fixture-9router-first"};
  assert.equal((await post(credential,{route:"credential",headers:{Origin:"https://other.example"}})).status,403);
  assert.equal((await post(credential,{route:"credential",headers:{Cookie:"sarn_session="+stale}})).status,401);
  const firstSecret = await post(credential,{route:"credential"});
  assert.equal(firstSecret.status,200);
  assert.deepEqual(await firstSecret.json(),{ok:true});
  const firstRow=await searchDb.prepare("SELECT sealed FROM embedding_credentials WHERE provider='9router'").first();
  assert.match(firstRow.sealed,/^v[12]\./);
  assert.doesNotMatch(firstRow.sealed,/fixture-9router/);
  const binding={NINEROUTER_CREDENTIAL_MASTER:master,SEARCH_DB:searchDb};
  assert.equal(await nineRouterKey(binding, profile.base_url),credential.api_key);
  await assert.rejects(nineRouterKey(binding, "https://wrong.example/v1"));
  const rotated = await post({api_key:"fixture-9router-rotated"},{route:"credential"});
  assert.equal(rotated.status,200);
  const rotatedRow=await searchDb.prepare("SELECT sealed FROM embedding_credentials WHERE provider='9router'").first();
  assert.notEqual(rotatedRow.sealed,firstRow.sealed);
  assert.equal(await nineRouterKey(binding, profile.base_url),"fixture-9router-rotated");
  // Save & clear Cloudflare Access Service Token under CHECK(provider='9router') without losing API key
  const saveCf = await post({cf_access_client_id:"cf-id-123.access",cf_access_client_secret:"cf-sec-456"},{route:"credential"});
  assert.equal(saveCf.status,200);
  assert.deepEqual(await nineRouterCfAccess(binding, profile.base_url),{clientId:"cf-id-123.access",clientSecret:"cf-sec-456"});
  assert.equal(await nineRouterKey(binding, profile.base_url),"fixture-9router-rotated");
  const afterCf = await (await mf.dispatchFetch("https://local.test/api/admin/embedding/profile",{headers:cookie})).json();
  assert.equal(afterCf.cf_access_configured,true);
  assert.doesNotMatch(JSON.stringify(afterCf),/cf-id-123|cf-sec-456/);
  const clearCf = await post({clear_cf_access:true},{route:"credential"});
  assert.equal(clearCf.status,200);
  assert.equal(await nineRouterCfAccess(binding, profile.base_url),undefined);
  assert.equal(await nineRouterKey(binding, profile.base_url),"fixture-9router-rotated");
  // Save & clear Vercel AI Gateway API key without losing 9Router key, and save vercel_ai_gateway profile
  const saveVercel = await post({vercel_api_key:"vck_fixture_secret"},{route:"credential"});
  assert.equal(saveVercel.status,200);
  assert.equal(await vercelAiGatewayKey(binding, profile.base_url),"vck_fixture_secret");
  assert.equal(await nineRouterKey(binding, profile.base_url),"fixture-9router-rotated");
  const afterVercel = await (await mf.dispatchFetch("https://local.test/api/admin/embedding/profile",{headers:cookie})).json();
  assert.equal(afterVercel.vercel_credential_configured,true);
  assert.doesNotMatch(JSON.stringify(afterVercel),/vck_fixture_secret/);
  const saveVercelProf = await post({provider:"vercel_ai_gateway",model_id:"alibaba/qwen3-embedding-8b",expected_dimensions:1024,enabled:true});
  assert.equal(saveVercelProf.status,200);
  const vercelProfJson = await saveVercelProf.json();
  assert.match(vercelProfJson.generation, /^vercel_ai_gateway:alibaba-qwen3-embedding-8b:d1024:/);
  const clearVercel = await post({clear_vercel_api_key:true},{route:"credential"});
  assert.equal(clearVercel.status,200);
  assert.equal(await vercelAiGatewayKey(binding, profile.base_url),undefined);
  const saveProf = await post({...profile,base_url:profile.base_url+"/embeddings"});
  assert.equal(saveProf.status, 200);
  const savedJson = await saveProf.json();
  assert.equal(savedJson.ok, true);
  assert.match(savedJson.generation, /9router:bge-m3:d1024/);
  const stored=await searchDb.prepare("SELECT * FROM embedding_profiles WHERE profile_id='default'").first();
  assert.equal(stored.base_url, profile.base_url);
  assert.equal(stored.credential_ref,"NINEROUTER_EMBEDDING_KEY");
  assert.doesNotMatch(JSON.stringify(stored),/synthetic-embedding-credential|fixture-must-not-persist/);
  const changed = await post({...profile,model_id:"another-model",expected_dimensions:4});
  assert.equal(changed.status,200);
  const reloaded=await (await mf.dispatchFetch("https://local.test/api/admin/embedding/profile",{headers:cookie})).json();
  assert.equal(reloaded.profile.model_id,"another-model");
  assert.equal(reloaded.profile.expected_dimensions,4);
  assert.doesNotMatch(JSON.stringify(reloaded), /synthetic-embedding-credential|fixture-9router/);
  const off = await resolveActiveEmbeddingProvider({
    SEARCH_DB: searchDb, NINEROUTER_BASE_URL: profile.base_url, NINEROUTER_EMBEDDING_MODEL: "fallback",
    NINEROUTER_EMBEDDING_KEY: "synthetic-embedding-credential"
  });
  assert.equal(off,null);
  await searchDb.prepare("UPDATE embedding_profiles SET base_url='https://old.example/v1' WHERE profile_id='default'").run();
  assert.equal((await post({}, {route:"test"})).status,400);
  let attempted=0;
  const misplaced = await resolveActiveEmbeddingProvider({
    SEARCH_DB:searchDb,NINEROUTER_BASE_URL:profile.base_url,NINEROUTER_EMBEDDING_KEY:"fixture",
  }, async()=>{ attempted++; throw Error("unexpected outbound call"); });
  assert.equal(misplaced,null);
  await searchDb.prepare("UPDATE embedding_profiles SET enabled=1 WHERE profile_id='default'").run();
  assert.equal(await resolveActiveEmbeddingProvider({
    SEARCH_DB:searchDb,NINEROUTER_BASE_URL:profile.base_url,NINEROUTER_EMBEDDING_KEY:"fixture",
  }, async()=>{ attempted++; throw Error("unexpected outbound call"); }),null);
  assert.equal(attempted,0);

});
