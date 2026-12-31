"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { createHash, randomBytes } = require("node:crypto");
const { Miniflare, convertV4MiniflareOptions } =
  require("node:module").createRequire(require.resolve("wrangler"))("miniflare");
const { indexDocumentFromR2, promoteAcceptedVectors, reconcileCatalog } = require("../.wrangler/rate-test/services/indexer.js");
const { getIndexStatus } = require("../.wrangler/rate-test/services/catalog.js");
const { hybridSearch } = require("../.wrangler/rate-test/services/retrieval.js");
const { moveDocument } = require("../.wrangler/rate-test/services/structure.js");
const { acquireDocLock } = require("../.wrangler/rate-test/policy/access.js");

const base = "https://sarn-memory.chan-agents.workers.dev";
const resource = base + "/oauth/mcp";
const redirectUri = "https://chatgpt.com/connector_platform_oauth_redirect";
const hash = (s) => createHash("sha256").update(s).digest("base64url");
const random = (n) => randomBytes(n).toString("base64url");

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

test("F1: Full Dot OAuth browser consent flow with OAUTH_ALLOW_EDIT=true (read/write, denied add-ons, refresh & revoke)", async (t) => {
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
        OAUTH_ALLOW_EDIT: "true",
        OAUTH_ALLOW_STRUCTURE: "true",
        STRUCTURE_TOOLS: "true",
        HISTORY_TOOLS: "true",
      },
    }),
  );
  t.after(() => mf.dispose());

  const keyDb = await mf.getD1Database("KEY_DB");
  const searchDb = await mf.getD1Database("SEARCH_DB");
  await execSchema(keyDb, "cloudflare/agent-keys.sql");
  await execSchema(searchDb, "cloudflare/search-catalog.sql");

  // Issue managed Dot edit key that ALSO has unconsented add-ons (index.manage, history.read)
  const dotId = random(12);
  const dotKey = "sarn_v1_" + dotId + "." + random(32);
  await keyDb
    .prepare(
      "INSERT INTO agent_keys(id,digest,agent,scope,role_preset,capabilities_json,created_at,created_by,expires_at) VALUES(?,?,?,'edit','L2',?,?,?,?)",
    )
    .bind(dotId, hash(dotKey), "Dot_moc", JSON.stringify(["index.manage", "history.read"]), 1, "owner", Date.now() + 600000)
    .run();

  const send = (path, opt = {}) => mf.dispatchFetch(base + path, { redirect: "manual", ...opt });
  const post = (path, data, headers = {}) =>
    send(path, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body: JSON.stringify(data),
    });

  // 1. Dynamic client registration
  const regRes = await post("/oauth/register", {
    redirect_uris: [redirectUri],
    token_endpoint_auth_method: "none",
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    client_name: "ChatGPT Dot",
  });
  assert.equal(regRes.status, 201);
  const { client_id } = await regRes.json();

  // 2. GET /oauth/authorize -> verify browser consent HTML renders <select name="permission"> with edit & curator options!
  const codeVerifier = random(32);
  const authPath =
    "/oauth/authorize?" +
    new URLSearchParams({
      client_id,
      redirect_uri: redirectUri,
      resource,
      state: random(16),
      scope: "sarn.agent offline_access",
      response_type: "code",
      code_challenge_method: "S256",
      code_challenge: hash(codeVerifier),
    });
  const formRes = await send(authPath);
  assert.equal(formRes.status, 200);
  const html = await formRes.text();
  assert.match(html, /<select name="permission"/);
  assert.match(html, /value="edit"/);
  assert.match(html, /value="curator"/);
  const nonce = /name="nonce" value="([^"]+)"/.exec(html)[1];
  const cookie = formRes.headers.get("set-cookie").split(";")[0];

  // 3. Reject L2 key attempting to consent as L3 curator (privilege escalation guard!)
  const escalateRes = await send(authPath, {
    method: "POST",
    headers: {
      Origin: base,
      Cookie: cookie,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({ nonce, key: dotKey, permission: "curator", decision: "allow" }).toString(),
  });
  assert.equal(escalateRes.status, 403);

  // 4. Approve Dot with permission=edit
  const approveRes = await send(authPath, {
    method: "POST",
    headers: {
      Origin: base,
      Cookie: cookie,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({ nonce, key: dotKey, permission: "edit", decision: "allow" }).toString(),
  });
  assert.equal(approveRes.status, 303);
  const code = new URL(approveRes.headers.get("location")).searchParams.get("code");
  assert.ok(code);

  // 5. Exchange code for OAuth access + refresh tokens
  const tokenRes = await send("/oauth/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code,
      client_id,
      redirect_uri: redirectUri,
      code_verifier: codeVerifier,
      resource,
    }).toString(),
  });
  assert.equal(tokenRes.status, 200);
  const { access_token, refresh_token } = await tokenRes.json();
  assert.ok(access_token && refresh_token);

  const mcpCall = async (method, params = {}, token = access_token) => {
    const r = await post(
      "/oauth/mcp",
      { jsonrpc: "2.0", id: 1, method, params },
      { Accept: "application/json, text/event-stream", Authorization: "Bearer " + token },
    );
    const ct = r.headers.get("content-type") || "";
    const body = ct.startsWith("text/event-stream")
      ? JSON.parse((await r.text()).split("\n").find((l) => l.startsWith("data:")).slice(5).trim())
      : ct.includes("application/json")
        ? await r.json()
        : await r.text();
    return { status: r.status, body };
  };

  // 6. tools/list shows wiki_write + discovery tools, and DENIES unconsented add-ons (wiki_reindex, wiki_history)!
  const listRes = await mcpCall("tools/list");
  assert.equal(listRes.status, 200);
  const names = listRes.body.result.tools.map((tool) => tool.name);
  assert.ok(names.includes("wiki_write"));
  assert.ok(names.includes("wiki_list") && names.includes("wiki_search"));
  assert.ok(!names.includes("wiki_reindex"), "Unconsented index.manage add-on must NOT leak over OAuth");
  assert.ok(!names.includes("wiki_history"), "Unconsented history.read add-on must NOT leak over OAuth");
  assert.ok(!names.includes("wiki_move"), "Unconsented structure.manage must NOT leak over OAuth edit grant");

  // 7. Create synthetic Markdown note via wiki_write + readback via wiki_read
  const writeRes = await mcpCall("tools/call", {
    name: "wiki_write",
    arguments: {
      path: "notes/dot-oauth-test.md",
      content: "# Dot OAuth Edit\n\nVerified synthetic write via OAuth.",
      if_none_match: "*",
    },
  });
  assert.equal(writeRes.status, 200);
  const writePayload = JSON.parse(writeRes.body.result.content[0].text);
  assert.equal(writePayload.ok, true);
  assert.equal(writePayload.updated_by, "Dot_moc");

  const readRes = await mcpCall("tools/call", {
    name: "wiki_read",
    arguments: { path: "notes/dot-oauth-test.md" },
  });
  const readPayload = JSON.parse(readRes.body.result.content[0].text);
  assert.match(readPayload.content, /Verified synthetic write via OAuth/);

  // 8. Revoke underlying key -> OAuth token immediately returns 401
  await keyDb.prepare("UPDATE agent_keys SET revoked_at = ? WHERE id = ?").bind(Date.now(), dotId).run();
  const afterRevoke = await mcpCall("tools/list");
  assert.equal(afterRevoke.status, 401);
});

test("F2 (P0): Expired mutation lease cannot delete a newer concurrent write during move", async (t) => {
  const mf = new Miniflare(
    convertV4MiniflareOptions({
      modules: true,
      scriptPath: ".wrangler/oauth-dist/oauth.js",
      compatibilityDate: "2025-05-01",
      r2Buckets: ["WIKI_BUCKET"],
      d1Databases: ["SEARCH_DB"],
    }),
  );
  t.after(() => mf.dispose());

  const realBucket = await mf.getR2Bucket("WIKI_BUCKET");
  const searchDb = await mf.getD1Database("SEARCH_DB");
  await execSchema(searchDb, "cloudflare/search-catalog.sql");

  await realBucket.put("wiki/notes/race-src.md", "# Original fixture");
  const baseEnv = { WIKI_BUCKET: realBucket, SEARCH_DB: searchDb, WIKI_PREFIX: "wiki/" };
  await indexDocumentFromR2(baseEnv, "notes/race-src.md");

  const origObj = await realBucket.get("wiki/notes/race-src.md");
  const actor = { actor: "curator", role: "agent", scope: "edit", label: "Curator" };
  const preview = await moveDocument(baseEnv, actor, {
    path: "notes/race-src.md",
    destination: "archive/race-src.md",
    if_match: origObj.etag,
    dry_run: true,
  });
  assert.equal(preview.ok, true);

  // Inject deterministic pause right after destination copy: expire move A's lock,
  // let writer B acquire the lock and conditionally save newer bytes to source!
  let injected = false;
  const wrappedBucket = {
    get: (...args) => realBucket.get(...args),
    head: (...args) => realBucket.head(...args),
    delete: (...args) => realBucket.delete(...args),
    list: (...args) => realBucket.list(...args),
    async put(key, val, opts) {
      const res = await realBucket.put(key, val, opts);
      if (key === "wiki/archive/race-src.md" && !injected) {
        injected = true;
        // Simulate 16 seconds elapsed -> lock expired -> writer B acquires lock and writes newer bytes
        await searchDb.prepare("UPDATE doc_locks SET lease_until = 1 WHERE path = 'notes/race-src.md'").run();
        const writerLock = await acquireDocLock(baseEnv, "notes/race-src.md");
        assert.ok(writerLock, "Writer B should acquire expired lease");
        const savedB = await realBucket.put("wiki/notes/race-src.md", "# Newer concurrent write", {
          onlyIf: { etagMatches: origObj.etag },
        });
        assert.ok(savedB, "Writer B conditional save must succeed");
      }
      return res;
    },
  };

  const moveResult = await moveDocument({ ...baseEnv, WIKI_BUCKET: wrappedBucket }, actor, {
    path: "notes/race-src.md",
    destination: "archive/race-src.md",
    if_match: origObj.etag,
    dry_run: false,
    approved_plan_id: preview.data.plan_id,
  });

  // Move A MUST fail with 409 (NOT ok: true) and MUST NOT delete Writer B's newer bytes!
  assert.equal(moveResult.ok, false);
  assert.equal(moveResult.status, 409);
  assert.equal(moveResult.error, "lease_expired_or_concurrent_write");

  const survivingSrc = await realBucket.get("wiki/notes/race-src.md");
  assert.ok(survivingSrc, "Source with newer writer bytes MUST still exist");
  assert.equal(await survivingSrc.text(), "# Newer concurrent write");
});

test("F3: Provider unavailable -> restored repairs unchanged note; async Vectorize mutationId reports vector_state=accepted", async (t) => {
  const mf = new Miniflare(
    convertV4MiniflareOptions({
      modules: true,
      scriptPath: ".wrangler/oauth-dist/oauth.js",
      compatibilityDate: "2025-05-01",
      r2Buckets: ["WIKI_BUCKET"],
      d1Databases: ["SEARCH_DB"],
    }),
  );
  t.after(() => mf.dispose());

  const bucket = await mf.getR2Bucket("WIKI_BUCKET");
  const searchDb = await mf.getD1Database("SEARCH_DB");
  await execSchema(searchDb, "cloudflare/search-catalog.sql");

  const vectorStore = new Map();
  let returnAsyncReceipt = false;
  const fakeVectorize = {
    async upsert(records) {
      for (const r of records) vectorStore.set(r.id, r);
      return returnAsyncReceipt ? { mutationId: "mut-async-001" } : { count: records.length };
    },
    async deleteByIds(ids) {
      for (const id of ids) vectorStore.delete(id);
    },
    async query(vec, opts) {
      const matches = [];
      for (const r of vectorStore.values()) {
        if (opts?.filter?.generation && r.metadata?.generation !== opts.filter.generation) continue;
        matches.push({ id: r.id, score: 0.99, metadata: r.metadata });
      }
      return { matches };
    },
  };

  await bucket.put("wiki/notes/recovery-test.md", "# Recovery Test\n\nSemantic vector repair fixture.");

  // 1. SEARCH_VECTOR=true but NO embedding provider configured yet -> MUST report partial + vector_state=pending!
  const envNoProvider = {
    WIKI_BUCKET: bucket,
    SEARCH_DB: searchDb,
    WIKI_PREFIX: "wiki/",
    SEARCH_CATALOG: "true",
    SEARCH_VECTOR: "true",
    WIKI_VECTORIZE: fakeVectorize,
  };
  const firstIdx = await indexDocumentFromR2(envNoProvider, "notes/recovery-test.md");
  assert.equal(firstIdx.status, "partial");
  assert.equal(firstIdx.vector_state, "pending");
  assert.equal(firstIdx.vectors_upserted, 0);

  // 2. Enable provider WITHOUT editing the note -> reconcileCatalog MUST automatically repair & embed!
  await searchDb
    .prepare(
      "INSERT INTO embedding_profiles(profile_id,provider,model_id,expected_dimensions,enabled,updated_by,updated_at) VALUES('default','workers_ai','@cf/baai/bge-m3',4,1,'owner',1)",
    )
    .run();
  const envWithProvider = {
    ...envNoProvider,
    AI: { async run(_m, input) { return { data: input.text.map(() => [0.5, 0.5, 0.5, 0.5]) }; } },
  };
  const rec = await reconcileCatalog(envWithProvider, { resetCursor: true });
  assert.equal(rec.indexed, 1, "Reconcile must repair unchanged note missing active-generation vectors");
  assert.ok(vectorStore.size > 0);

  const semRes = await hybridSearch(
    envWithProvider,
    { actor: "dot", role: "agent", scope: "read" },
    { query: "vector repair", mode: "semantic", limit: 5 },
  );
  assert.equal(semRes.ok, true);
  assert.equal(semRes.data.mode_used, "semantic");
  assert.equal(semRes.data.hits[0].path, "notes/recovery-test.md");

  // 3. Async Vectorize upsert returning { mutationId } -> reports vector_state="accepted",
  // getIndexStatus exposes separate vector_counts (accepted=1, ready=0), reconcile does NOT
  // re-upsert while publishing, and promoteAcceptedVectors promotes to ready once visible!
  returnAsyncReceipt = true;
  let asyncPublished = false;
  let asyncUpsertCalls = 0;
  const delayedVectorize = {
    async upsert(records) {
      asyncUpsertCalls++;
      for (const r of records) vectorStore.set(r.id, r);
      return { mutationId: "mut-async-001" };
    },
    async deleteByIds(ids) {
      for (const id of ids) vectorStore.delete(id);
    },
    async query(vec, opts) {
      if (!asyncPublished) return { matches: [] };
      const matches = [];
      for (const r of vectorStore.values()) {
        if (opts?.filter?.generation && r.metadata?.generation !== opts.filter.generation) continue;
        matches.push({ id: r.id, score: 0.99, metadata: r.metadata });
      }
      return { matches };
    },
  };
  const envDelayed = { ...envWithProvider, WIKI_VECTORIZE: delayedVectorize };
  await bucket.put("wiki/notes/async-vis.md", "# Async Visibility\n\nDelayed publication.");
  const asyncIdx = await indexDocumentFromR2(envDelayed, "notes/async-vis.md");
  assert.equal(asyncIdx.vector_state, "accepted");
  assert.equal(asyncIdx.mutation_id, "mut-async-001");
  assert.equal(asyncUpsertCalls, 1);

  const statusBefore = await getIndexStatus(envDelayed, { actor: "dot", role: "agent", scope: "read" }, { prefix: "notes/" });
  assert.equal(statusBefore.ok, true);
  assert.equal(statusBefore.data.vector_counts.accepted, 1);

  // Before publication: promoteAcceptedVectors keeps accepted, reconcile does NOT re-upsert!
  const promoBefore = await promoteAcceptedVectors(envDelayed, 10);
  assert.equal(promoBefore.promoted, 0);
  assert.equal(promoBefore.still_pending, 1);
  await reconcileCatalog(envDelayed, { resetCursor: true });
  assert.equal(asyncUpsertCalls, 1, "Reconcile must NOT re-upsert while async mutation is accepted");

  // After publication: promoteAcceptedVectors transitions accepted -> ready!
  asyncPublished = true;
  const promoAfter = await promoteAcceptedVectors(envDelayed, 10);
  assert.equal(promoAfter.promoted, 1);
  const statusAfter = await getIndexStatus(envDelayed, { actor: "dot", role: "agent", scope: "read" }, { prefix: "notes/" });
  assert.equal(statusAfter.data.vector_counts.accepted, 0);
  assert.equal(statusAfter.data.vector_counts.ready, 2);
});

test("F5: Backlink added after approved move preview is rejected with 409 plan_manifest_drift", async (t) => {
  const mf = new Miniflare(
    convertV4MiniflareOptions({
      modules: true,
      scriptPath: ".wrangler/oauth-dist/oauth.js",
      compatibilityDate: "2025-05-01",
      r2Buckets: ["WIKI_BUCKET"],
      d1Databases: ["SEARCH_DB"],
    }),
  );
  t.after(() => mf.dispose());

  const bucket = await mf.getR2Bucket("WIKI_BUCKET");
  const searchDb = await mf.getD1Database("SEARCH_DB");
  await execSchema(searchDb, "cloudflare/search-catalog.sql");

  const env = { WIKI_BUCKET: bucket, SEARCH_DB: searchDb, WIKI_PREFIX: "wiki/" };
  await bucket.put("wiki/notes/target.md", "# Target Note");
  await indexDocumentFromR2(env, "notes/target.md");
  const srcObj = await bucket.get("wiki/notes/target.md");

  const actor = { actor: "curator", role: "agent", scope: "edit", label: "Curator" };
  const preview = await moveDocument(env, actor, {
    path: "notes/target.md",
    destination: "concepts/target.md",
    if_match: srcObj.etag,
    dry_run: true,
  });
  assert.equal(preview.ok, true);
  assert.deepEqual(preview.data.affected_backlinks, []);

  // New note linking to notes/target.md is created & indexed AFTER preview!
  await bucket.put("wiki/notes/added-after-preview.md", "# Late Note\n\nLinks to [[notes/target]].");
  await indexDocumentFromR2(env, "notes/added-after-preview.md");

  // Executing with the stale preview MUST be rejected with 409 plan_manifest_drift!
  const exec = await moveDocument(env, actor, {
    path: "notes/target.md",
    destination: "concepts/target.md",
    if_match: srcObj.etag,
    dry_run: false,
    approved_plan_id: preview.data.plan_id,
  });
  assert.equal(exec.ok, false);
  assert.equal(exec.status, 409);
  assert.equal(exec.error, "plan_manifest_drift");

  // Verify the unapproved late note was NOT rewritten!
  const lateText = await (await bucket.get("wiki/notes/added-after-preview.md")).text();
  assert.match(lateText, /\[\[notes\/target\]\]/);
});

test("Key permission update: upgrade existing legacy read key to L3 + add-ons + prefix scope, then downgrade to L1 without reissuing secret", async (t) => {
  const { signToken } = require("../.wrangler/rate-test/security/crypto-totp.js");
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
        STRUCTURE_TOOLS: "true",
        ALLOWED_EMAILS: "owner@example.org",
        KEY_ADMIN_EMAILS: "owner@example.org",
        TOTP_ACCOUNT_EMAIL: "owner@example.org",
        TOTP_SECRET_BASE32: "JBSWY3DPEHPK3PXP",
        SESSION_SECRET: "key-update-test-secret",
      },
    }),
  );
  t.after(() => mf.dispose());

  const keyDb = await mf.getD1Database("KEY_DB");
  const searchDb = await mf.getD1Database("SEARCH_DB");
  await execSchema(keyDb, "cloudflare/agent-keys.sql");
  await execSchema(keyDb, "cloudflare/auth-state.sql");
  await execSchema(searchDb, "cloudflare/search-catalog.sql");

  // Insert an existing legacy read key (role_preset = NULL)
  const legacyId = random(12);
  const legacySecret = "sarn_v1_" + legacyId + "." + random(32);
  await keyDb
    .prepare("INSERT INTO agent_keys(id,digest,agent,scope,created_at,created_by,expires_at) VALUES(?,?,?,'read',1,'owner',?)")
    .bind(legacyId, hash(legacySecret), "Dot_legacy", Date.now() + 600000)
    .run();

  const mcpList = async () => {
    const r = await mf.dispatchFetch("https://local.test/api/mcp", {
      method: "POST",
      headers: {
        Authorization: "Bearer " + legacySecret,
        "X-Sarn-Agent-Id": "Dot_legacy",
        Accept: "application/json, text/event-stream",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
    });
    const ct = r.headers.get("content-type") || "";
    const body = ct.startsWith("text/event-stream")
      ? JSON.parse((await r.text()).split("\n").find((l) => l.startsWith("data:")).slice(5).trim())
      : await r.json();
    return body.result.tools.map((x) => x.name);
  };

  // Before update: legacy read key has no write/move/reindex
  const beforeTools = await mcpList();
  assert.ok(beforeTools.includes("wiki_list"));
  assert.ok(!beforeTools.includes("wiki_write") && !beforeTools.includes("wiki_move") && !beforeTools.includes("wiki_reindex"));

  // Admin updates the existing legacy key to L3 + index.manage + allowed_prefixes=["notes/"]
  const session = await signToken(
    {
      sub: "owner@example.org",
      google_sub: "owner-1",
      mfa_verified: true,
      totp_at: Date.now(),
      iat: Date.now(),
      exp: Date.now() + 3600_000,
    },
    "key-update-test-secret",
  );
  const cookie = { Cookie: "sarn_session=" + session };
  const { csrf } = await (await mf.dispatchFetch("https://local.test/api/admin/keys", { headers: cookie })).json();
  const postAdmin = (payload) =>
    mf.dispatchFetch("https://local.test/api/admin/keys", {
      method: "POST",
      headers: { ...cookie, Origin: "https://local.test", "Content-Type": "application/json", "X-Sarn-CSRF": csrf },
      body: JSON.stringify(payload),
    });

  // Reject L5/L6 escalation on update
  assert.equal((await postAdmin({ action: "update", id: legacyId, role_preset: "L6" })).status, 400);

  // Upgrade legacy key -> L3 + index.manage + notes/
  const upRes = await postAdmin({
    action: "update",
    id: legacyId,
    role_preset: "L3",
    addons: ["index.manage"],
    allowed_prefixes: ["notes/"],
    label: "Dot Upgraded",
  });
  assert.equal(upRes.status, 200);
  const upTools = await mcpList();
  assert.ok(upTools.includes("wiki_write") && upTools.includes("wiki_move") && upTools.includes("wiki_reindex"));

  // Downgrade same key back to L1 with no add-ons -> immediately loses write/move/reindex
  const downRes = await postAdmin({
    action: "update",
    id: legacyId,
    role_preset: "L1",
    addons: [],
    allowed_prefixes: [],
  });
  assert.equal(downRes.status, 200);
  const downTools = await mcpList();
  assert.ok(downTools.includes("wiki_list"));
  assert.ok(!downTools.includes("wiki_write") && !downTools.includes("wiki_move") && !downTools.includes("wiki_reindex"));
});

test("Round 4: Conditional create on logically moved path succeeds with new doc_id; newer bytes at trashed path stay visible & indexed", async (t) => {
  const { trashDocument } = require("../.wrangler/rate-test/services/trash.js");
  const editKey = "e".repeat(40);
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
        STRUCTURE_TOOLS: "true",
        HISTORY_TOOLS: "true",
        TRASH_TOOLS: "true",
        AGENT_KEYS_JSON: JSON.stringify({ editor: { key: editKey, scope: "edit" } }),
      },
    }),
  );
  t.after(() => mf.dispose());

  const bucket = await mf.getR2Bucket("WIKI_BUCKET");
  const searchDb = await mf.getD1Database("SEARCH_DB");
  await execSchema(searchDb, "cloudflare/search-catalog.sql");

  const authHeaders = {
    Authorization: "Bearer " + editKey,
    "X-Sarn-Agent-Id": "editor",
    "Content-Type": "application/json",
  };
  const api = (path, opt = {}) =>
    mf.dispatchFetch("https://local.test" + path, { ...opt, headers: { ...authHeaders, ...(opt.headers || {}) } });

  // 1. Create notes/old.md, move to archive/new.md -> old GET 404, dest GET 200
  const c1 = await api("/api/wiki/notes/old.md", {
    method: "PUT",
    headers: { "If-None-Match": "*" },
    body: JSON.stringify({ content: "# Original Old" }),
  });
  assert.equal(c1.status, 200);
  const c1Data = await c1.json();

  const localEnv = { WIKI_BUCKET: bucket, SEARCH_DB: searchDb, WIKI_PREFIX: "wiki/", SEARCH_CATALOG: "true", TRASH_TOOLS: "true" };
  const actor = { actor: "editor", role: "agent", scope: "edit", label: "Editor" };
  const mvPrev = await moveDocument(localEnv, actor, {
    path: "notes/old.md",
    destination: "archive/new.md",
    if_match: c1Data.etag,
    dry_run: true,
  });
  const mvExec = await moveDocument(localEnv, actor, {
    path: "notes/old.md",
    destination: "archive/new.md",
    if_match: c1Data.etag,
    dry_run: false,
    approved_plan_id: mvPrev.data.plan_id,
  });
  assert.equal(mvExec.ok, true);

  assert.equal((await api("/api/wiki/notes/old.md")).status, 404);
  assert.equal((await api("/api/wiki/archive/new.md")).status, 200);

  // Create brand-new unrelated note at notes/old.md with If-None-Match: * -> MUST succeed (200) with NEW doc_id!
  const c2 = await api("/api/wiki/notes/old.md", {
    method: "PUT",
    headers: { "If-None-Match": "*" },
    body: JSON.stringify({ content: "# Brand New Unrelated" }),
  });
  assert.equal(c2.status, 200);
  const c2Data = await c2.json();
  assert.notEqual(c2Data.doc_id, c1Data.doc_id);
  const readNew = await (await api("/api/wiki/notes/old.md")).json();
  assert.equal(readNew.content, "# Brand New Unrelated");

  // 2. Trash notes/tr-race.md, then write newer bytes (new ETag) directly to R2 -> GET MUST return 200 & reconcile MUST index!
  const t1 = await api("/api/wiki/notes/tr-race.md", {
    method: "PUT",
    headers: { "If-None-Match": "*" },
    body: JSON.stringify({ content: "# Trashed Version" }),
  });
  const t1Data = await t1.json();
  const trPrev = await trashDocument(localEnv, actor, {
    path: "notes/tr-race.md",
    if_match: t1Data.etag,
    dry_run: true,
  });
  const trExec = await trashDocument(localEnv, actor, {
    path: "notes/tr-race.md",
    if_match: t1Data.etag,
    dry_run: false,
    approved_plan_id: trPrev.data.plan_id,
  });
  assert.equal(trExec.ok, true);
  assert.equal((await api("/api/wiki/notes/tr-race.md")).status, 404);

  // Concurrent newer bytes saved to R2 at same path (different ETag)
  await bucket.put("wiki/notes/tr-race.md", "# Newer Accepted Post-Trash Bytes", {
    onlyIf: { etagMatches: t1Data.etag },
  });
  const getNewer = await api("/api/wiki/notes/tr-race.md");
  assert.equal(getNewer.status, 200);
  assert.equal((await getNewer.json()).content, "# Newer Accepted Post-Trash Bytes");

  // Reconcile indexes the newer bytes as an active document while preserving the old trash record!
  const rec = await reconcileCatalog(localEnv, { resetCursor: true });
  assert.ok(rec.indexed >= 1);
  const trashRow = await searchDb.prepare("SELECT state FROM trash_records WHERE trash_id = ?").bind(trExec.data.trash_id).first();
  assert.equal(trashRow.state, "trashed");
});
