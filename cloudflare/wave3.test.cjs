"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { Miniflare, convertV4MiniflareOptions } =
  require("node:module").createRequire(require.resolve("wrangler"))("miniflare");
const { signToken } = require("../.wrangler/rate-test/security/crypto-totp.js");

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

function parseTool(res) {
  assert.ok(res.body.result, JSON.stringify(res.body));
  return {
    isError: Boolean(res.body.result.isError),
    data: JSON.parse(res.body.result.content[0].text),
  };
}

test("M5b, M5c, M5d & M5e: RBAC L1-L4 presets, structure move/backlinks, history/diff/restore, trash/activity", async (t) => {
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
        AUTO_INDEX: "true",
        STRUCTURE_TOOLS: "true",
        HISTORY_TOOLS: "true",
        TRASH_TOOLS: "true",
        RBAC_V2: "true",
        ALLOWED_EMAILS: "owner@example.org",
        KEY_ADMIN_EMAILS: "owner@example.org",
        OWNER_EMAILS: "owner@example.org",
        TOTP_ACCOUNT_EMAIL: "owner@example.org",
        TOTP_SECRET_BASE32: "JBSWY3DPEHPK3PXP",
        SESSION_SECRET: "wave3-test-secret",
      },
    }),
  );
  t.after(() => mf.dispose());

  const keyDb = await mf.getD1Database("KEY_DB");
  const searchDb = await mf.getD1Database("SEARCH_DB");
  await execSchema(keyDb, "cloudflare/agent-keys.sql");
  await execSchema(keyDb, "cloudflare/auth-state.sql");
  await execSchema(searchDb, "cloudflare/search-catalog.sql");

  // Authenticate as L6 owner to issue managed RBAC keys.
  const session = await signToken(
    {
      sub: "owner@example.org",
      google_sub: "owner-1",
      name: "Owner",
      mfa_verified: true,
      totp_at: Date.now(),
      iat: Date.now(),
      exp: Date.now() + 3600_000,
    },
    "wave3-test-secret",
  );
  const cookie = { Cookie: "sarn_session=" + session };
  const { csrf } = await (await mf.dispatchFetch(origin + "/api/admin/keys", { headers: cookie })).json();
  const issueKey = async (payload) => {
    const r = await mf.dispatchFetch(origin + "/api/admin/keys", {
      method: "POST",
      headers: { ...cookie, Origin: origin, "Content-Type": "application/json", "X-Sarn-CSRF": csrf },
      body: JSON.stringify({ action: "create", days: 7, ...payload }),
    });
    return { status: r.status, body: await r.json() };
  };

  // M5e: Reject L5/L6 for agent keys and reject Forever/invalid days.
  assert.equal((await issueKey({ agent: "bad1", role_preset: "L5" })).status, 400);
  assert.equal((await issueKey({ agent: "bad2", role_preset: "L6" })).status, 400);
  assert.equal((await issueKey({ agent: "bad3", role_preset: "L1", days: 365 })).status, 400);

  // Issue L1, L3 (curator), L4 (maintainer + index.manage), and prefix-scoped L2.
  const l1 = (await issueKey({ agent: "agent_l1", role_preset: "L1" })).body.secret;
  const l3 = (await issueKey({ agent: "agent_l3", role_preset: "L3", label: "Dot Curator" })).body.secret;
  const l4 = (await issueKey({ agent: "agent_l4", role_preset: "L4", addons: ["index.manage"], label: "Maintainer Bot" })).body.secret;
  const scopedL2 = (await issueKey({ agent: "agent_scoped", role_preset: "L2", allowed_prefixes: ["notes/"] })).body.secret;

  // Verify tools/list isolation across presets (and NO permanent purge tool even for L4!).
  const l1Tools = (await rpc(mf, "tools/list", {}, mcpHeaders(l1, "agent_l1"))).body.result.tools.map((x) => x.name);
  assert.ok(l1Tools.includes("wiki_list") && l1Tools.includes("wiki_search"));
  assert.ok(!l1Tools.includes("wiki_write") && !l1Tools.includes("wiki_move") && !l1Tools.includes("wiki_trash"));

  const l3Tools = (await rpc(mf, "tools/list", {}, mcpHeaders(l3, "agent_l3"))).body.result.tools.map((x) => x.name);
  assert.ok(l3Tools.includes("wiki_mkdir") && l3Tools.includes("wiki_move"));
  assert.ok(!l3Tools.includes("wiki_trash") && !l3Tools.includes("wiki_history"));

  const l4Tools = (await rpc(mf, "tools/list", {}, mcpHeaders(l4, "agent_l4"))).body.result.tools.map((x) => x.name);
  assert.ok(l4Tools.includes("wiki_trash") && l4Tools.includes("wiki_history") && l4Tools.includes("wiki_reindex"));
  assert.ok(!l4Tools.some((n) => n.includes("purge") || n.includes("delete")));

  // Prefix-scoped L2 can write under notes/ but is forbidden under concepts/.
  const allowedWrite = parseTool(
    await rpc(
      mf,
      "tools/call",
      {
        name: "wiki_write",
        arguments: {
          path: "notes/origin.md",
          content: "---\nauthor: SPOOFED_ADMIN\ntitle: Origin Note\n---\n# Origin Note\n\nVersion 1 text.",
          if_none_match: "*",
          summary: "Create v1",
        },
      },
      mcpHeaders(scopedL2, "agent_scoped"),
    ),
  );
  assert.equal(allowedWrite.isError, false, JSON.stringify(allowedWrite.data));
  assert.equal(allowedWrite.data.version, 1);

  const deniedPrefixWrite = parseTool(
    await rpc(
      mf,
      "tools/call",
      { name: "wiki_write", arguments: { path: "concepts/blocked.md", content: "nope", if_none_match: "*" } },
      mcpHeaders(scopedL2, "agent_scoped"),
    ),
  );
  assert.equal(deniedPrefixWrite.isError, true);
  assert.equal(deniedPrefixWrite.data.error, "forbidden");

  // Create a backlink note pointing to notes/origin.md (and one in code block that must stay untouched).
  const refNote = parseTool(
    await rpc(
      mf,
      "tools/call",
      {
        name: "wiki_write",
        arguments: {
          path: "notes/index-ref.md",
          content: "# Ref\n\nLink: [[notes/origin]] and code: `[[notes/origin]]`",
          if_none_match: "*",
        },
      },
      mcpHeaders(l3, "agent_l3"),
    ),
  );
  assert.equal(refNote.isError, false);

  // M5c: Update notes/origin.md -> verify trusted actor attribution (NOT SPOOFED_ADMIN), diff, and restore!
  const v2Write = parseTool(
    await rpc(
      mf,
      "tools/call",
      {
        name: "wiki_write",
        arguments: {
          path: "notes/origin.md",
          content: "# Origin Note\n\nVersion 2 updated text.",
          if_match: allowedWrite.data.etag,
          summary: "Update to v2",
        },
      },
      mcpHeaders(l3, "agent_l3"),
    ),
  );
  assert.equal(v2Write.isError, false);
  assert.equal(v2Write.data.version, 2);

  // L1 cannot read history
  const l1HistDenied = parseTool(
    await rpc(mf, "tools/call", { name: "wiki_history", arguments: { path: "notes/origin.md" } }, mcpHeaders(l1, "agent_l1")),
  );
  assert.equal(l1HistDenied.isError, true);
  assert.equal(l1HistDenied.data.error, "scope_forbidden");

  // L4 reads history, diff, and restores v1 as v3 (preserving v1 & v2).
  const hist = parseTool(
    await rpc(mf, "tools/call", { name: "wiki_history", arguments: { path: "notes/origin.md" } }, mcpHeaders(l4, "agent_l4")),
  );
  assert.equal(hist.isError, false);
  assert.equal(hist.data.revisions.length, 2);
  assert.equal(hist.data.revisions[0].actor_label, "Dot Curator");
  assert.equal(hist.data.revisions[1].actor_label, "agent_scoped"); // NOT SPOOFED_ADMIN

  const v1Id = hist.data.revisions[1].revision_id;
  const v2Id = hist.data.revisions[0].revision_id;
  const diff = parseTool(
    await rpc(
      mf,
      "tools/call",
      { name: "wiki_diff", arguments: { path: "notes/origin.md", from_version: v1Id, to_version: v2Id } },
      mcpHeaders(l4, "agent_l4"),
    ),
  );
  assert.equal(diff.isError, false);
  assert.ok(diff.data.added_lines > 0 && diff.data.removed_lines > 0);

  const restorePreview = parseTool(
    await rpc(
      mf,
      "tools/call",
      { name: "wiki_restore", arguments: { path: "notes/origin.md", version_id: v1Id, if_match: v2Write.data.etag, dry_run: true } },
      mcpHeaders(l4, "agent_l4"),
    ),
  );
  assert.equal(restorePreview.isError, false);
  assert.ok(restorePreview.data.plan_id);

  const restored = parseTool(
    await rpc(
      mf,
      "tools/call",
      {
        name: "wiki_restore",
        arguments: {
          path: "notes/origin.md",
          version_id: v1Id,
          if_match: v2Write.data.etag,
          dry_run: false,
          approved_plan_id: restorePreview.data.plan_id,
        },
      },
      mcpHeaders(l4, "agent_l4"),
    ),
  );
  assert.equal(restored.isError, false);
  assert.equal(restored.data.version, 3);
  assert.equal(restored.data.restored_from, v1Id);

  // M5b: wiki_mkdir + wiki_move (preview -> execute -> backlink updated, code block untouched, doc_id & history preserved).
  const mk = parseTool(
    await rpc(mf, "tools/call", { name: "wiki_mkdir", arguments: { path: "concepts/archive" } }, mcpHeaders(l3, "agent_l3")),
  );
  assert.equal(mk.isError, false);
  assert.equal(mk.data.prefix, "concepts/archive/");
  assert.equal(mk.data.created, true);

  const movePreview = parseTool(
    await rpc(
      mf,
      "tools/call",
      {
        name: "wiki_move",
        arguments: { path: "notes/origin.md", destination: "concepts/archive/origin.md", if_match: restored.data.etag, dry_run: true },
      },
      mcpHeaders(l3, "agent_l3"),
    ),
  );
  assert.equal(movePreview.isError, false);
  assert.ok(movePreview.data.plan_id);

  const moved = parseTool(
    await rpc(
      mf,
      "tools/call",
      {
        name: "wiki_move",
        arguments: {
          path: "notes/origin.md",
          destination: "concepts/archive/origin.md",
          if_match: restored.data.etag,
          dry_run: false,
          approved_plan_id: movePreview.data.plan_id,
        },
      },
      mcpHeaders(l3, "agent_l3"),
    ),
  );
  assert.equal(moved.isError, false, JSON.stringify(moved.data));
  assert.equal(moved.data.retirement_mode, "logical_tombstone");
  // Old moved path is hidden by authoritative tombstone gate on wiki_read
  const readOldPath = parseTool(
    await rpc(mf, "tools/call", { name: "wiki_read", arguments: { path: "notes/origin.md" } }, mcpHeaders(l1, "agent_l1")),
  );
  assert.equal(readOldPath.isError, true);

  // Backlink in notes/index-ref.md was updated while inline code `[[notes/origin]]` stayed untouched!
  const refRead = parseTool(
    await rpc(mf, "tools/call", { name: "wiki_read", arguments: { path: "notes/index-ref.md" } }, mcpHeaders(l1, "agent_l1")),
  );
  assert.match(refRead.data.content, /Link: \[\[concepts\/archive\/origin\]\]/);
  assert.match(refRead.data.content, /`\[\[notes\/origin\]\]`/);

  // History chain survived the move!
  const histAfterMove = parseTool(
    await rpc(mf, "tools/call", { name: "wiki_history", arguments: { path: "concepts/archive/origin.md" } }, mcpHeaders(l4, "agent_l4")),
  );
  assert.equal(histAfterMove.data.revisions.length, 4);
  assert.equal(histAfterMove.data.revisions[0].action, "move");

  // M5d: wiki_trash (preview -> execute -> immediate hide -> wiki_trash_list -> wiki_trash_restore) & wiki_activity.
  const trashPreview = parseTool(
    await rpc(
      mf,
      "tools/call",
      { name: "wiki_trash", arguments: { path: "concepts/archive/origin.md", if_match: moved.data.etag, dry_run: true, reason: "cleanup" } },
      mcpHeaders(l4, "agent_l4"),
    ),
  );
  assert.equal(trashPreview.isError, false);

  const trashed = parseTool(
    await rpc(
      mf,
      "tools/call",
      {
        name: "wiki_trash",
        arguments: {
          path: "concepts/archive/origin.md",
          if_match: moved.data.etag,
          dry_run: false,
          approved_plan_id: trashPreview.data.plan_id,
          reason: "cleanup",
        },
      },
      mcpHeaders(l4, "agent_l4"),
    ),
  );
  assert.equal(trashed.isError, false);
  assert.equal(trashed.data.state, "trashed");

  // Immediately absent from wiki_read and wiki_list
  const readTrashed = parseTool(
    await rpc(mf, "tools/call", { name: "wiki_read", arguments: { path: "concepts/archive/origin.md" } }, mcpHeaders(l1, "agent_l1")),
  );
  assert.equal(readTrashed.isError, true);

  const trashList = parseTool(
    await rpc(mf, "tools/call", { name: "wiki_trash_list", arguments: {} }, mcpHeaders(l4, "agent_l4")),
  );
  assert.equal(trashList.data.items.length, 1);
  assert.equal(trashList.data.items[0].trash_id, trashed.data.trash_id);

  // Restore from trash
  const trPreview = parseTool(
    await rpc(
      mf,
      "tools/call",
      { name: "wiki_trash_restore", arguments: { trash_id: trashed.data.trash_id, dry_run: true } },
      mcpHeaders(l4, "agent_l4"),
    ),
  );
  const trRestored = parseTool(
    await rpc(
      mf,
      "tools/call",
      {
        name: "wiki_trash_restore",
        arguments: { trash_id: trashed.data.trash_id, dry_run: false, approved_plan_id: trPreview.data.plan_id },
      },
      mcpHeaders(l4, "agent_l4"),
    ),
  );
  assert.equal(trRestored.isError, false);
  assert.equal(trRestored.data.state, "restored");

  // Scoped wiki_activity returns verified events without exposing raw log.md
  const activity = parseTool(
    await rpc(mf, "tools/call", { name: "wiki_activity", arguments: { limit: 10 } }, mcpHeaders(l4, "agent_l4")),
  );
  assert.equal(activity.isError, false);
  assert.ok(activity.data.events.some((e) => e.action === "trash"));
  assert.ok(activity.data.events.some((e) => e.action === "move"));

  // M5: Scoped reindex dry-run + execute + job status
  const reindexDry = parseTool(
    await rpc(mf, "tools/call", { name: "wiki_reindex", arguments: { mode: "rebuild", prefix: "notes/", dry_run: true } }, mcpHeaders(l4, "agent_l4")),
  );
  assert.equal(reindexDry.isError, false);
  assert.ok(reindexDry.data.plan_id);

  const reindexExec = parseTool(
    await rpc(
      mf,
      "tools/call",
      {
        name: "wiki_reindex",
        arguments: { mode: "rebuild", prefix: "notes/", dry_run: false, approved_plan_id: reindexDry.data.plan_id, idempotency_key: "idem-1" },
      },
      mcpHeaders(l4, "agent_l4"),
    ),
  );
  assert.equal(reindexExec.isError, false);
  assert.equal(reindexExec.data.status, "succeeded");

  const jobCheck = parseTool(
    await rpc(mf, "tools/call", { name: "wiki_index_job", arguments: { job_id: reindexExec.data.job_id } }, mcpHeaders(l4, "agent_l4")),
  );
  assert.equal(jobCheck.isError, false);
  assert.equal(jobCheck.data.status, "succeeded");
});
