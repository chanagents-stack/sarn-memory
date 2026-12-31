"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { DatabaseSync } = require("node:sqlite");
const { Miniflare, convertV4MiniflareOptions } =
  require("node:module").createRequire(require.resolve("wrangler"))("miniflare");
const worker = require("../.wrangler/rate-test/worker.js").default;
const { managedAuth } = require("../.wrangler/rate-test/routes/keys.routes.js");
const { sha256Base64Url, signToken } = require("../.wrangler/rate-test/security/crypto-totp.js");
const { indexDocumentFromR2, purgeDocumentIndex, reconcileCatalog } = require("../.wrangler/rate-test/services/indexer.js");
const { hybridSearch } = require("../.wrangler/rate-test/services/retrieval.js");
const { moveDocument, rewriteMarkdownWikilinks } = require("../.wrangler/rate-test/services/structure.js");
const { listHistory, readVersion, recordRevision } = require("../.wrangler/rate-test/services/history.js");
const { acquireDocLock, releaseDocLock } = require("../.wrangler/rate-test/policy/access.js");

const origin = "https://local.test";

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

test("R01: legacy 11-column agent_keys DB authenticates before AND after 0001 migration without 503", async () => {
  const db = new DatabaseSync(":memory:");
  // Exact legacy 11-column schema from HEAD^
  db.exec(`
    CREATE TABLE agent_keys (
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
  `);

  const readSecret = "sarn_v1_" + "R".repeat(16) + "." + "r".repeat(43);
  const editSecret = "sarn_v1_" + "E".repeat(16) + "." + "e".repeat(43);
  const revokedSecret = "sarn_v1_" + "X".repeat(16) + "." + "x".repeat(43);
  const now = Date.now();

  db.prepare("INSERT INTO agent_keys(id,digest,agent,scope,created_at,created_by,expires_at) VALUES(?,?,?,?,?,?,?)")
    .run("R".repeat(16), await sha256Base64Url(readSecret), "legacy_reader", "read", now, "owner", now + 60000);
  db.prepare("INSERT INTO agent_keys(id,digest,agent,scope,created_at,created_by,expires_at) VALUES(?,?,?,?,?,?,?)")
    .run("E".repeat(16), await sha256Base64Url(editSecret), "legacy_editor", "edit", now, "owner", now + 60000);
  db.prepare("INSERT INTO agent_keys(id,digest,agent,scope,created_at,created_by,expires_at,revoked_at) VALUES(?,?,?,?,?,?,?,?)")
    .run("X".repeat(16), await sha256Base64Url(revokedSecret), "revoked_bot", "read", now, "owner", now + 60000, now - 10);

  const env = { KEY_DB: wrapSqlite(db), RATE_MODE: "off" };
  const req = new Request(origin + "/api/wiki/index");

  // BEFORE migration: must authenticate legacy keys cleanly (NOT 503!)
  const preRead = await managedAuth(req, env, readSecret);
  assert.equal(preRead.ok, true);
  assert.equal(preRead.scope, "read");
  assert.equal(preRead.preset, undefined);

  const preRevoked = await managedAuth(req, env, revokedSecret);
  assert.equal(preRevoked.ok, false);
  assert.equal(preRevoked.status, 401);

  // Apply 0001 migration
  db.exec(fs.readFileSync("cloudflare/migrations/0001_agent_keys_rbac_v2.sql", "utf8"));

  // AFTER migration: all rows preserved, legacy scopes unchanged, revoked still denied
  const postEdit = await managedAuth(req, env, editSecret);
  assert.equal(postEdit.ok, true);
  assert.equal(postEdit.scope, "edit");
  assert.equal(postEdit.preset, undefined);

  const postRevoked = await managedAuth(req, env, revokedSecret);
  assert.equal(postRevoked.ok, false);

  // R08: Malformed allowed_prefixes_json MUST fail closed (401), never unrestricted!
  db.prepare("UPDATE agent_keys SET allowed_prefixes_json = '{bad-json' WHERE id = ?").run("R".repeat(16));
  const malformed = await managedAuth(req, env, readSecret);
  assert.equal(malformed.ok, false);
  assert.equal(malformed.status, 401);
});

test("R02: OAuth grant capability intersection prevents add-ons from exceeding consent", async (t) => {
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
        HISTORY_TOOLS: "true",
        ALLOWED_EMAILS: "owner@example.org",
        KEY_ADMIN_EMAILS: "owner@example.org",
        TOTP_ACCOUNT_EMAIL: "owner@example.org",
        TOTP_SECRET_BASE32: "JBSWY3DPEHPK3PXP",
        SESSION_SECRET: "r02-secret",
      },
    }),
  );
  t.after(() => mf.dispose());

  const keyDb = await mf.getD1Database("KEY_DB");
  const searchDb = await mf.getD1Database("SEARCH_DB");
  await execSchema(keyDb, "cloudflare/agent-keys.sql");
  await execSchema(keyDb, "cloudflare/auth-state.sql");
  await execSchema(searchDb, "cloudflare/search-catalog.sql");

  const id = "A".repeat(16);
  const key = `sarn_v1_${id}.${"B".repeat(43)}`;
  await keyDb
    .prepare(
      "INSERT INTO agent_keys(id,digest,agent,scope,role_preset,capabilities_json,created_at,created_by,expires_at) VALUES(?,?,?,'read','L1',?,?,?,?)",
    )
    .bind(id, await sha256Base64Url(key), "dot_addon", JSON.stringify(["index.manage", "history.read"]), 1, "owner", Date.now() + 600000)
    .run();

  // Direct /api/mcp sees add-on tools (wiki_reindex, wiki_history)
  const directRes = await mf.dispatchFetch(origin + "/api/mcp", {
    method: "POST",
    headers: {
      Authorization: "Bearer " + key,
      Accept: "application/json, text/event-stream",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
  });
  const directBody = await directRes.text();
  assert.match(directBody, /wiki_reindex/);
  assert.match(directBody, /wiki_history/);

  // Simulated OAuth forward with read-only grant ceiling MUST strip wiki_reindex and wiki_history
  const oauthLimitedRes = await worker.fetch(
    new Request(origin + "/api/mcp", {
      method: "POST",
      headers: {
        Authorization: "Bearer " + key,
        "X-Sarn-OAuth-Grant-Caps": "document.read,document.discover",
        Accept: "application/json, text/event-stream",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
    }),
    { KEY_DB: keyDb, SEARCH_DB: searchDb, WIKI_BUCKET: await mf.getR2Bucket("WIKI_BUCKET"), RATE_MODE: "off", SEARCH_CATALOG: "true", HISTORY_TOOLS: "true" },
    { waitUntil() {} },
  );
  const limitedText = await oauthLimitedRes.text();
  assert.match(limitedText, /wiki_list/);
  assert.doesNotMatch(limitedText, /wiki_reindex/);
  assert.doesNotMatch(limitedText, /wiki_history/);
});

test("R03, R04, R05, R06, R07 & R08: immutable doc_id, vector upsert/delete, scheduled drain, unambiguous backlinks, historical ACL, and tombstone gate", async (t) => {
  const mf = new Miniflare(
    convertV4MiniflareOptions({
      modules: true,
      scriptPath: ".wrangler/oauth-dist/oauth.js",
      compatibilityDate: "2025-05-01",
      kvNamespaces: ["OAUTH_KV"],
      r2Buckets: ["WIKI_BUCKET"],
      d1Databases: ["KEY_DB", "SEARCH_DB"],
      bindings: { RATE_MODE: "off" },
    }),
  );
  t.after(() => mf.dispose());

  const bucket = await mf.getR2Bucket("WIKI_BUCKET");
  const searchDb = await mf.getD1Database("SEARCH_DB");
  await execSchema(searchDb, "cloudflare/search-catalog.sql");

  // Real in-memory Vectorize + Workers AI spies for R05
  let embedCalls = 0;
  const vectorStore = new Map();
  let deletedVectorIds = [];
  const fakeAI = {
    async run(_model, input) {
      embedCalls++;
      return {
        data: input.text.map((t) => [t.includes("quantum") ? 1 : 0, t.includes("archive") ? 1 : 0, 0.5, 0.5]),
      };
    },
  };
  const fakeVectorize = {
    async upsert(records) {
      for (const r of records) vectorStore.set(r.id, r);
    },
    async deleteByIds(ids) {
      deletedVectorIds.push(...ids);
      for (const id of ids) vectorStore.delete(id);
    },
    async query(vec, opts) {
      const matches = [];
      for (const r of vectorStore.values()) {
        if (opts?.filter?.generation && r.metadata?.generation !== opts.filter.generation) continue;
        let dot = 0;
        for (let i = 0; i < vec.length; i++) dot += vec[i] * r.values[i];
        matches.push({ id: r.id, score: dot, metadata: r.metadata });
      }
      matches.sort((a, b) => b.score - a.score);
      return { matches: matches.slice(0, opts?.topK || 10) };
    },
  };

  await searchDb
    .prepare(
      "INSERT INTO embedding_profiles(profile_id,provider,model_id,expected_dimensions,enabled,updated_by,updated_at) VALUES('default','workers_ai','@cf/baai/bge-m3',4,1,'owner',1)",
    )
    .run();

  const env = {
    WIKI_BUCKET: bucket,
    SEARCH_DB: searchDb,
    WIKI_PREFIX: "wiki/",
    SEARCH_CATALOG: "true",
    SEARCH_VECTOR: "true",
    AUTO_INDEX: "true",
    STRUCTURE_TOOLS: "true",
    HISTORY_TOOLS: "true",
    TRASH_TOOLS: "true",
    AI: fakeAI,
    WIKI_VECTORIZE: fakeVectorize,
  };

  // --- R05: Index fixture generates real embeddings and vector writes, queried end-to-end ---
  await bucket.put("wiki/notes/example.md", "# Example\n\nquantum computing research note");
  const idx1 = await indexDocumentFromR2(env, "notes/example.md");
  assert.equal(idx1.status, "ready");
  assert.ok(embedCalls > 0, "Expected real embed calls");
  assert.ok(idx1.vectors_upserted > 0 && vectorStore.size > 0, "Expected real Vectorize upserts");
  const docAId = idx1.doc_id;

  const hyb = await hybridSearch(env, { actor: "dot", role: "agent", scope: "read" }, { query: "quantum", mode: "hybrid", limit: 5 });
  assert.equal(hyb.ok, true);
  assert.equal(hyb.data.hits[0].path, "notes/example.md");
  assert.ok(hyb.data.hits[0].matched_by.includes("vector"));

  // --- R03: Move notes/example.md -> archive/example.md -> reindex -> create unrelated notes/example.md ---
  const origObj = await bucket.get("wiki/notes/example.md");
  await recordRevision(env, {
    relativePath: "notes/example.md",
    content: await origObj.text(),
    etag: origObj.etag,
    actorType: "agent",
    actorId: "curator",
    actorLabel: "Curator",
    channel: "mcp",
    action: "create",
    docIdOverride: docAId,
  });

  const curator = { actor: "curator", role: "agent", scope: "edit", label: "Curator" };
  const movePrev = await moveDocument(env, curator, {
    path: "notes/example.md",
    destination: "archive/example.md",
    if_match: origObj.etag,
    dry_run: true,
  });
  assert.equal(movePrev.ok, true);

  const moveExec = await moveDocument(env, curator, {
    path: "notes/example.md",
    destination: "archive/example.md",
    if_match: origObj.etag,
    dry_run: false,
    approved_plan_id: movePrev.data.plan_id,
  });
  assert.equal(moveExec.ok, true, JSON.stringify(moveExec));
  assert.equal(moveExec.data.doc_id, docAId);

  // Reindex at destination MUST NOT throw UNIQUE constraint failed: documents.path
  const reidxMoved = await indexDocumentFromR2(env, "archive/example.md");
  assert.equal(reidxMoved.status, "ready");
  assert.equal(reidxMoved.doc_id, docAId);

  // Create brand-new unrelated note at old path notes/example.md -> MUST get a DIFFERENT doc_id!
  await bucket.put("wiki/notes/example.md", "# Unrelated New Note\n\nCompletely separate document.");
  const idxNew = await indexDocumentFromR2(env, "notes/example.md");
  assert.equal(idxNew.status, "ready");
  assert.notEqual(idxNew.doc_id, docAId);

  const activeRows = await searchDb.prepare("SELECT doc_id, path FROM documents WHERE state = 'active' ORDER BY path").all();
  assert.equal(activeRows.results.length, 2);

  // --- R08: Historical path ACL prevents prefix-scoped agent from reading pre-move revision ---
  // docA was created at notes/example.md (v1) and moved to archive/example.md (v2).
  const archiveOnlyAgent = { actor: "archivist", role: "agent", scope: "read", allowedPrefixes: ["archive/"] };
  const histRestricted = await listHistory(env, archiveOnlyAgent, { path: "archive/example.md" });
  assert.equal(histRestricted.ok, true);
  assert.equal(histRestricted.data.revisions.length, 1);
  assert.equal(histRestricted.data.revisions[0].path_at_commit, "archive/example.md");

  // --- R07: Ambiguous bare basename vs explicit path wikilink ---
  await bucket.put("wiki/notes/team-a/Runbook.md", "# Team A Runbook");
  await bucket.put("wiki/notes/team-b/Runbook.md", "# Team B Runbook");
  await bucket.put(
    "wiki/notes/guide.md",
    "# Guide\n\nBare: [[Runbook]]\nExplicit: [[notes/team-a/Runbook#Steps|คู่มือ]]\nCode: `[[notes/team-a/Runbook]]`",
  );
  await reconcileCatalog(env, { resetCursor: true });

  const runbookObj = await bucket.get("wiki/notes/team-a/Runbook.md");
  const rbPrev = await moveDocument(env, curator, {
    path: "notes/team-a/Runbook.md",
    destination: "notes/archive/Runbook.md",
    if_match: runbookObj.etag,
    dry_run: true,
  });
  assert.equal(rbPrev.data.bare_basename_ambiguous, true);

  const rbExec = await moveDocument(env, curator, {
    path: "notes/team-a/Runbook.md",
    destination: "notes/archive/Runbook.md",
    if_match: runbookObj.etag,
    dry_run: false,
    approved_plan_id: rbPrev.data.plan_id,
  });
  assert.equal(rbExec.ok, true);
  assert.ok(rbExec.data.ambiguous_backlinks.includes("notes/guide.md"));

  const updatedGuide = await (await bucket.get("wiki/notes/guide.md")).text();
  assert.match(updatedGuide, /Bare: \[\[Runbook\]\]/); // Ambiguous bare link LEFT UNTOUCHED!
  assert.match(updatedGuide, /Explicit: \[\[notes\/archive\/Runbook#Steps\|คู่มือ\]\]/); // Explicit rewritten!
  assert.match(updatedGuide, /Code: `\[\[notes\/team-a\/Runbook\]\]`/); // Code untouched!

  // --- R04: Per-document lock blocks concurrent lock acquisition ---
  const lockA = await acquireDocLock(env, "notes/guide.md");
  assert.ok(lockA);
  const lockB = await acquireDocLock(env, "notes/guide.md");
  assert.equal(lockB, null);
  await releaseDocLock(env, "notes/guide.md", lockA);

  // --- R06: scheduled() handler converges pending outbox & reconciliation ---
  await bucket.put("wiki/notes/scheduled-doc.md", "# Scheduled\n\nAuto-indexed by cron.");
  const waited = [];
  await worker.scheduled({}, env, { waitUntil(p) { waited.push(p); } });
  await Promise.all(waited);
  const schedRow = await searchDb.prepare("SELECT index_state FROM documents WHERE path = 'notes/scheduled-doc.md' AND state = 'active'").first();
  assert.equal(schedRow?.index_state, "ready");

  // --- R05: Vector purge on delete ---
  await purgeDocumentIndex(env, docAId);
  assert.ok(deletedVectorIds.length > 0, "Expected vector IDs purged on delete");
});
