"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { Miniflare, convertV4MiniflareOptions } =
  require("node:module").createRequire(require.resolve("wrangler"))("miniflare");
const {
  drainOutbox,
  reconcileCatalog,
} = require("../.wrangler/rate-test/worker.js");
const { indexDocumentFromR2 } = require("../.wrangler/rate-test/services/indexer.js");

const origin = "https://local.test";

async function execSchema(db, sqlPath) {
  const raw = fs.readFileSync(sqlPath, "utf8");
  // Strip single-line SQL comments before splitting statements for D1 exec().
  const cleaned = raw
    .split(/\r?\n/)
    .filter((line) => !line.trim().startsWith("--"))
    .join(" ")
    .replace(/\s+/g, " ")
    .replaceAll("; ", ";\n")
    .trim();
  await db.exec(cleaned);
}

function mcpHeaders(token, agentId) {
  return {
    Authorization: "Bearer " + token,
    "X-Sarn-Agent-Id": agentId,
    Accept: "application/json, text/event-stream",
    "Content-Type": "application/json",
  };
}

async function rpc(mf, method, params, headers) {
  const response = await mf.dispatchFetch(origin + "/api/mcp", {
    method: "POST",
    headers,
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const ct = response.headers.get("content-type") || "";
  const body = ct.startsWith("text/event-stream")
    ? JSON.parse(
        (await response.text())
          .split("\n")
          .find((line) => line.startsWith("data:"))
          .slice(5)
          .trim(),
      )
    : await response.json();
  return { response, body };
}

function parseToolPayload(rpcResult) {
  assert.ok(rpcResult.body.result, JSON.stringify(rpcResult.body));
  return {
    isError: Boolean(rpcResult.body.result.isError),
    data: JSON.parse(rpcResult.body.result.content[0].text),
  };
}

test("M1/M2: catalog backfill, wiki_list, Thai/English wiki_search, cursor binding, and protected path isolation", async (t) => {
  const readKey = "r".repeat(40);
  const readKey2 = "s".repeat(40);
  const editKey = "e".repeat(40);
  const ingestKey = "i".repeat(40);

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
        AUTO_INDEX: "false",
        SESSION_SECRET: "test-session-secret-for-signed-cursors-1234567890",
        AGENT_KEYS_JSON: JSON.stringify({
          dot_reader: { key: readKey, scope: "read" },
          other_reader: { key: readKey2, scope: "read" },
          editor: { key: editKey, scope: "edit" },
          importer: { key: ingestKey, scope: "ingest" },
        }),
      },
    }),
  );
  t.after(() => mf.dispose());

  const bucket = await mf.getR2Bucket("WIKI_BUCKET");
  const searchDb = await mf.getD1Database("SEARCH_DB");
  await execSchema(searchDb, "cloudflare/search-catalog.sql");

  // Seed isolated R2 wiki fixtures including Thai/English and protected/hidden files.
  await bucket.put(
    "wiki/notes/mcp-test-85558754d2654846aba21d7e096e59b7.md",
    [
      "---",
      "title: MCP Test Note",
      "tags: [test, mcp, dot]",
      "---",
      "# MCP Test Note",
      "",
      "การเชื่อมต่อเอเจนต์กับคลังความจำ SARN ผ่าน MCP สำเร็จแล้ว",
      "",
      "## Verification",
      "Readback matched content with ETag precondition.",
    ].join("\n"),
  );
  await bucket.put(
    "wiki/concepts/shared-memory.md",
    [
      "---",
      "title: คลังความจำร่วม SARN",
      "tags:",
      "  - architecture",
      "  - memory",
      "---",
      "# คลังความจำร่วม SARN",
      "",
      "Cloudflare R2 เป็นแหล่งความจริงหลักเพียงหนึ่งเดียวสำหรับ Markdown Wiki",
    ].join("\n"),
  );
  await bucket.put("wiki/notes/alpha-note.md", "# Alpha Note\n\nAlpha content for pagination.");
  await bucket.put("wiki/notes/zeta-note.md", "# Zeta Note\n\nZeta content for pagination.");

  // Protected and hidden files that MUST NEVER be indexed or discoverable.
  await bucket.put("wiki/AGENTS.md", "# Protocol\n\nSecret internal protocol.");
  await bucket.put("wiki/log.md", "# Log\n\nInternal activity log entry.");
  await bucket.put("wiki/agents/dot_reader.md", "# Agent Profile");
  await bucket.put("wiki/inbox/dot_reader.md", "# Private Inbox");
  await bucket.put("wiki/raw/secret-source.md", "# Raw Source");
  await bucket.put("wiki/_history/v1.md", "# Private Snapshot");
  await bucket.put("wiki/.hidden.md", "# Hidden File");

  const localEnv = { WIKI_BUCKET: bucket, SEARCH_DB: searchDb, WIKI_PREFIX: "wiki/" };
  const rec = await reconcileCatalog(localEnv, { maxDocuments: 50 });
  assert.equal(rec.scanned, 4);
  assert.equal(rec.indexed, 4);
  assert.equal(rec.completed_pass, true);

  // 1. tools/list reflects SEARCH_CATALOG for read/edit and denies discovery for ingest.
  const dotListTools = await rpc(mf, "tools/list", {}, mcpHeaders(readKey, "dot_reader"));
  assert.deepEqual(
    dotListTools.body.result.tools.map((tool) => tool.name).sort(),
    ["wiki_index", "wiki_index_status", "wiki_list", "wiki_read", "wiki_related", "wiki_search"],
  );

  const editListTools = await rpc(mf, "tools/list", {}, mcpHeaders(editKey, "editor"));
  assert.deepEqual(
    editListTools.body.result.tools.map((tool) => tool.name).sort(),
    ["wiki_index", "wiki_index_status", "wiki_list", "wiki_read", "wiki_related", "wiki_search", "wiki_write"],
  );

  const ingestListTools = await rpc(mf, "tools/list", {}, mcpHeaders(ingestKey, "importer"));
  assert.deepEqual(
    ingestListTools.body.result.tools.map((tool) => tool.name),
    ["memory_ingest"],
  );

  const ingestBlocked = parseToolPayload(
    await rpc(mf, "tools/call", { name: "wiki_list", arguments: {} }, mcpHeaders(ingestKey, "importer")),
  );
  assert.equal(ingestBlocked.isError, true);
  assert.equal(ingestBlocked.data.error, "scope_forbidden");

  // 2. wiki_list discovers exact partial test note ID under notes/ and hides protected paths.
  const foundNote = parseToolPayload(
    await rpc(
      mf,
      "tools/call",
      { name: "wiki_list", arguments: { prefix: "notes/", query: "mcp-test", limit: 10 } },
      mcpHeaders(readKey, "dot_reader"),
    ),
  );
  assert.equal(foundNote.isError, false);
  assert.equal(foundNote.data.items.length, 1);
  assert.equal(foundNote.data.items[0].path, "notes/mcp-test-85558754d2654846aba21d7e096e59b7.md");
  assert.equal(foundNote.data.items[0].title, "MCP Test Note");
  assert.deepEqual(foundNote.data.items[0].tags, ["test", "mcp", "dot"]);
  assert.equal(foundNote.data.items[0].index_state, "ready");
  assert.equal(foundNote.data.catalog_complete, true);

  // 3. Pagination with signed cursor & cross-principal cursor replay rejection.
  const page1 = parseToolPayload(
    await rpc(
      mf,
      "tools/call",
      { name: "wiki_list", arguments: { prefix: "notes/", sort: "path_asc", limit: 2 } },
      mcpHeaders(readKey, "dot_reader"),
    ),
  );
  assert.equal(page1.isError, false);
  assert.deepEqual(
    page1.data.items.map((i) => i.path),
    ["notes/alpha-note.md", "notes/mcp-test-85558754d2654846aba21d7e096e59b7.md"],
  );
  assert.ok(page1.data.next_cursor);

  const page2 = parseToolPayload(
    await rpc(
      mf,
      "tools/call",
      { name: "wiki_list", arguments: { prefix: "notes/", sort: "path_asc", limit: 2, cursor: page1.data.next_cursor } },
      mcpHeaders(readKey, "dot_reader"),
    ),
  );
  assert.equal(page2.isError, false);
  assert.deepEqual(page2.data.items.map((i) => i.path), ["notes/zeta-note.md"]);
  assert.equal(page2.data.next_cursor, null);

  // Replaying dot_reader's cursor as other_reader MUST fail.
  const replay = parseToolPayload(
    await rpc(
      mf,
      "tools/call",
      { name: "wiki_list", arguments: { prefix: "notes/", sort: "path_asc", limit: 2, cursor: page1.data.next_cursor } },
      mcpHeaders(readKey2, "other_reader"),
    ),
  );
  assert.equal(replay.isError, true);
  assert.equal(replay.data.error, "invalid_cursor");

  // Protected prefixes must be rejected.
  for (const badPrefix of ["inbox/", "agents/", "raw/", "_history/", "../notes/"]) {
    const denied = parseToolPayload(
      await rpc(mf, "tools/call", { name: "wiki_list", arguments: { prefix: badPrefix } }, mcpHeaders(readKey, "dot_reader")),
    );
    assert.equal(denied.isError, true);
    assert.equal(denied.data.error, "invalid_prefix");
  }

  // 4. wiki_search: Thai query, English FTS5, exact ID boost, FTS injection safety, hybrid degradation.
  const thaiSearch = parseToolPayload(
    await rpc(
      mf,
      "tools/call",
      { name: "wiki_search", arguments: { query: "การเชื่อมต่อเอเจนต์", mode: "hybrid", limit: 5 } },
      mcpHeaders(readKey, "dot_reader"),
    ),
  );
  assert.equal(thaiSearch.isError, false, JSON.stringify(thaiSearch.data));
  assert.equal(thaiSearch.data.mode_used, "keyword");
  assert.equal(thaiSearch.data.degraded, true);
  assert.equal(thaiSearch.data.degraded_reason, "vector_search_not_enabled");
  assert.equal(thaiSearch.data.hits[0].path, "notes/mcp-test-85558754d2654846aba21d7e096e59b7.md");

  const ftsInjection = parseToolPayload(
    await rpc(
      mf,
      "tools/call",
      { name: "wiki_search", arguments: { query: '"Protocol" OR title:secret NEAR/2 (***)' } },
      mcpHeaders(readKey, "dot_reader"),
    ),
  );
  assert.equal(ftsInjection.isError, false);
  assert.equal(ftsInjection.data.hits.length, 0);

  // 5. wiki_index_status reports only visible documents (4, never 11).
  const statusRes = parseToolPayload(
    await rpc(mf, "tools/call", { name: "wiki_index_status", arguments: {} }, mcpHeaders(readKey, "dot_reader")),
  );
  assert.equal(statusRes.isError, false);
  assert.equal(statusRes.data.counts.total, 4);
  assert.equal(statusRes.data.counts.ready, 4);
});

test("M2: wiki_write durable outbox, stale revision guard, partial failure repair, and R2 deletion reconciliation", async (t) => {
  const editKey = "e".repeat(40);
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
        AUTO_INDEX: "false",
        AGENT_KEYS_JSON: JSON.stringify({
          editor: { key: editKey, scope: "edit" },
        }),
      },
    }),
  );
  t.after(() => mf.dispose());

  const bucket = await mf.getR2Bucket("WIKI_BUCKET");
  const searchDb = await mf.getD1Database("SEARCH_DB");
  await execSchema(searchDb, "cloudflare/search-catalog.sql");
  const localEnv = { WIKI_BUCKET: bucket, SEARCH_DB: searchDb, WIKI_PREFIX: "wiki/" };

  // 1. Create note via wiki_write -> returns committed ETag + index_state=pending + job_id.
  const created = parseToolPayload(
    await rpc(
      mf,
      "tools/call",
      {
        name: "wiki_write",
        arguments: {
          path: "notes/outbox-demo.md",
          content: "# Outbox Demo\n\nInitial indexed phrase: quantum-pineapple.",
          if_none_match: "*",
          summary: "Create demo note",
        },
      },
      mcpHeaders(editKey, "editor"),
    ),
  );
  assert.equal(created.isError, false);
  assert.ok(created.data.etag);
  assert.equal(created.data.index_state, "pending");
  assert.ok(created.data.job_id);

  // Drain outbox -> document becomes searchable.
  const drained1 = await drainOutbox(localEnv, 10);
  assert.equal(drained1.processed, 1);

  const search1 = parseToolPayload(
    await rpc(mf, "tools/call", { name: "wiki_search", arguments: { query: "quantum-pineapple" } }, mcpHeaders(editKey, "editor")),
  );
  assert.equal(search1.data.hits.length, 1);
  assert.equal(search1.data.hits[0].path, "notes/outbox-demo.md");

  // 2. Stale ETag write fails with 412 conflict; valid ETag write increments revision.
  const staleWrite = parseToolPayload(
    await rpc(
      mf,
      "tools/call",
      { name: "wiki_write", arguments: { path: "notes/outbox-demo.md", content: "stale", if_match: "wrong-etag" } },
      mcpHeaders(editKey, "editor"),
    ),
  );
  assert.equal(staleWrite.isError, true);
  assert.equal(staleWrite.data.error, "conflict");

  const updated = parseToolPayload(
    await rpc(
      mf,
      "tools/call",
      {
        name: "wiki_write",
        arguments: {
          path: "notes/outbox-demo.md",
          content: "# Outbox Demo\n\nUpdated phrase: solar-mango.",
          if_match: created.data.etag,
        },
      },
      mcpHeaders(editKey, "editor"),
    ),
  );
  assert.equal(updated.isError, false);

  // Stale revision guard: attempting to index revision 1 after revision 2 is skipped.
  const staleIndex = await indexDocumentFromR2(localEnv, "notes/outbox-demo.md", 1);
  assert.equal(staleIndex.status, "skipped_stale");

  // Drain revision 2 -> updated phrase is indexed and old phrase is gone.
  await drainOutbox(localEnv, 10);
  const searchNew = parseToolPayload(
    await rpc(mf, "tools/call", { name: "wiki_search", arguments: { query: "solar-mango" } }, mcpHeaders(editKey, "editor")),
  );
  assert.equal(searchNew.data.hits.length, 1);

  const searchOld = parseToolPayload(
    await rpc(mf, "tools/call", { name: "wiki_search", arguments: { query: "quantum-pineapple" } }, mcpHeaders(editKey, "editor")),
  );
  assert.equal(searchOld.data.hits.length, 0);

  // 3. External R2 deletion is detected by reconcileCatalog and purged from search/list.
  await bucket.delete("wiki/notes/outbox-demo.md");
  const recAfterDel = await reconcileCatalog(localEnv, { maxDocuments: 50, resetCursor: true });
  assert.equal(recAfterDel.deleted, 1);

  const searchAfterDel = parseToolPayload(
    await rpc(mf, "tools/call", { name: "wiki_search", arguments: { query: "solar-mango" } }, mcpHeaders(editKey, "editor")),
  );
  assert.equal(searchAfterDel.data.hits.length, 0);

  const listAfterDel = parseToolPayload(
    await rpc(mf, "tools/call", { name: "wiki_list", arguments: {} }, mcpHeaders(editKey, "editor")),
  );
  assert.equal(listAfterDel.data.items.length, 0);
});
