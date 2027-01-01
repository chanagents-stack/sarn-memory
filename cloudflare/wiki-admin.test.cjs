"use strict";
// SARN Admin Console (Wave C / T4) — Wiki Management (history, version restore, trash restore).
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { DatabaseSync } = require("node:sqlite");
const { signToken } = require("../.wrangler/rate-test/security/crypto-totp.js");
const { factorId } = require("../.wrangler/rate-test/security/auth-state.js");
const { recordRevision } = require("../.wrangler/rate-test/services/history.js");
const { trashDocument } = require("../.wrangler/rate-test/services/trash.js");
const { indexDocumentFromR2 } = require("../.wrangler/rate-test/services/indexer.js");
const worker = require("../.wrangler/rate-test/worker.js").default;

const origin = "https://local.test";
const OWNER = "owner@example.org";
const USER = "member@example.org";
const SEEDS = { [OWNER]: "JBSWY3DPEHPK3PXP", [USER]: "KRSXG5CTMVRXEZLU" };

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
  for (const [k, v] of store) etags.set(k, `e${++seq}`);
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
    async put(key, value, opts) {
      const cur = etags.get(key);
      if (opts?.onlyIf?.etagMatches && cur !== opts.onlyIf.etagMatches) return null;
      if (opts?.onlyIf?.etagDoesNotMatch === "*" && store.has(key)) return null;
      store.set(key, value);
      const etag = `e${++seq}`;
      etags.set(key, etag);
      return { etag };
    },
    async delete(key) { store.delete(key); etags.delete(key); },
    async list({ prefix = "", limit = 1000 } = {}) {
      const objects = [...store.keys()].filter(k => k.startsWith(prefix)).sort().slice(0, limit)
        .map(key => ({ key, size: store.get(key).length, etag: etags.get(key), uploaded: new Date() }));
      return { objects, truncated: false };
    },
  };
}

function fixture(envExtra = {}) {
  const keyDb = new DatabaseSync(":memory:");
  keyDb.exec(fs.readFileSync(__dirname + "/auth-state.sql", "utf8"));
  keyDb.exec(fs.readFileSync(__dirname + "/agent-keys.sql", "utf8"));
  const searchDb = new DatabaseSync(":memory:");
  searchDb.exec(fs.readFileSync(__dirname + "/search-catalog.sql", "utf8"));
  searchDb.exec(fs.readFileSync(__dirname + "/migrations/0003_console_cron_runs.sql", "utf8"));

  const bucket = memoryBucket();
  const env = {
    ALLOWED_EMAILS: `${OWNER},${USER}`,
    OWNER_EMAILS: OWNER,
    KEY_ADMIN_EMAILS: OWNER,
    TOTP_SECRETS_JSON: JSON.stringify(SEEDS),
    SESSION_SECRET: "t4-session-secret",
    RATE_MODE: "off",
    SEARCH_CATALOG: "true",
    HISTORY_TOOLS: "true",
    TRASH_TOOLS: "true",
    KEY_DB: wrapSqlite(keyDb),
    SEARCH_DB: wrapSqlite(searchDb),
    WIKI_BUCKET: bucket,
    WIKI_PREFIX: "wiki/",
    ...envExtra,
  };
  const sessionFor = async (email, extra = {}) => "sarn_session=" + await signToken({
    sub: email, google_sub: "g-" + email, iat: Date.now(), exp: Date.now() + 3600000,
    totp_at: Date.now(), mfa_verified: true, factor: await factorId(SEEDS[email], env), ...extra,
  }, env.SESSION_SECRET);
  const send = (path, headers = {}, method = "GET", body) => worker.fetch(
    new Request(origin + path, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined }),
    env,
    { waitUntil() {} },
  );
  async function postAdmin(path, cookie, body) {
    const me = await (await send("/api/admin/console/me", { Cookie: cookie })).json();
    return send(path, {
      Cookie: cookie, Origin: origin, "Content-Type": "application/json", "X-Sarn-CSRF": me.csrf,
    }, "POST", body);
  }
  return { env, bucket, searchDb, sessionFor, send, postAdmin };
}

test("T4 authz & protected paths: denies anonymous, bearer, member, and protected/history paths", async () => {
  const { send, sessionFor } = fixture();
  const owner = await sessionFor(OWNER);
  const member = await sessionFor(USER);

  for (const path of ["/api/admin/wiki/documents", "/api/admin/wiki/history?path=notes/a.md", "/api/admin/wiki/trash"]) {
    assert.equal((await send(path)).status, 401);
    assert.equal((await send(path, { Cookie: owner, Authorization: "Bearer sarn_v1_a.b" })).status, 401);
    assert.equal((await send(path, { Cookie: member })).status, 403);
  }

  // Protected paths denied even for human owner
  assert.ok([400, 403, 404].includes((await send("/api/admin/wiki/history?path=AGENTS.md", { Cookie: owner })).status));
  assert.ok([400, 403, 404].includes((await send("/api/admin/wiki/history?path=_history/a.md", { Cookie: owner })).status));
  // No irreversible purge route exists
  assert.equal((await send("/api/admin/wiki/purge", { Cookie: owner, Origin: origin, "Content-Type": "application/json" }, "POST", {})).status, 404);
});

test("T4 history read & preview+confirm version restore with ETag check", async () => {
  const { env, bucket, send, postAdmin, sessionFor } = fixture();
  const owner = await sessionFor(OWNER);

  const p1 = await bucket.put("wiki/notes/doc.md", "# Doc\n\nVersion 1");
  await indexDocumentFromR2(env, "notes/doc.md");
  await recordRevision(env, {
    relativePath: "notes/doc.md", content: "# Doc\n\nVersion 1", etag: p1.etag,
    actorType: "human", actorId: OWNER, actorLabel: "owner", channel: "web", action: "create",
  });
  const p2 = await bucket.put("wiki/notes/doc.md", "# Doc\n\nVersion 2");
  await indexDocumentFromR2(env, "notes/doc.md");
  await recordRevision(env, {
    relativePath: "notes/doc.md", content: "# Doc\n\nVersion 2", etag: p2.etag,
    actorType: "human", actorId: OWNER, actorLabel: "owner", channel: "web", action: "update",
  });

  // Read-only documents & history
  const docs = await (await send("/api/admin/wiki/documents?prefix=notes/", { Cookie: owner })).json();
  assert.equal(docs.items.length, 1);
  assert.equal(docs.items[0].path, "notes/doc.md");

  const hist = await (await send("/api/admin/wiki/history?path=notes/doc.md", { Cookie: owner })).json();
  assert.equal(hist.revisions.length, 2);
  const v1 = hist.revisions.find(r => r.version === 1);
  assert.ok(v1);

  // Stale ETag on restore preview/execute is rejected (412 Precondition Failed)
  const stalePrev = await postAdmin("/api/admin/wiki/restore-version", owner, {
    path: "notes/doc.md", version_id: v1.revision_id, if_match: "wrong-etag", dry_run: true,
  });
  assert.equal(stalePrev.status, 412);

  // Valid preview -> execute restores Version 1
  const prev = await (await postAdmin("/api/admin/wiki/restore-version", owner, {
    path: "notes/doc.md", version_id: v1.revision_id, if_match: p2.etag, dry_run: true,
  })).json();
  assert.ok(prev.plan_id);

  const execRes = await postAdmin("/api/admin/wiki/restore-version", owner, {
    path: "notes/doc.md", version_id: v1.revision_id, if_match: p2.etag, dry_run: false, approved_plan_id: prev.plan_id,
  });
  assert.equal(execRes.status, 200);
  assert.equal(await (await bucket.get("wiki/notes/doc.md")).text(), "# Doc\n\nVersion 1");
});

test("T4 trash list & preview+confirm restore to original path", async () => {
  const { env, bucket, send, postAdmin, sessionFor } = fixture();
  const owner = await sessionFor(OWNER);

  const put = await bucket.put("wiki/notes/old.md", "# Old\n\nTo be restored.");
  await indexDocumentFromR2(env, "notes/old.md");
  const principal = { actor: OWNER, role: "human", label: "owner" };
  const tPrev = await trashDocument(env, principal, { path: "notes/old.md", if_match: put.etag, dry_run: true });
  assert.equal(tPrev.ok, true);
  const tExec = await trashDocument(env, principal, {
    path: "notes/old.md", if_match: put.etag, dry_run: false, approved_plan_id: tPrev.data.plan_id, reason: "cleanup",
  });
  assert.equal(tExec.ok, true);

  const trashList = await (await send("/api/admin/wiki/trash", { Cookie: owner })).json();
  assert.equal(trashList.items.length, 1);
  const trashId = trashList.items[0].trash_id;
  assert.equal(trashList.items[0].original_path, "notes/old.md");

  // Preview + confirm restore
  const rPrev = await (await postAdmin("/api/admin/wiki/restore-trash", owner, { trash_id: trashId, dry_run: true })).json();
  assert.ok(rPrev.plan_id);
  const rExec = await postAdmin("/api/admin/wiki/restore-trash", owner, {
    trash_id: trashId, dry_run: false, approved_plan_id: rPrev.plan_id,
  });
  assert.equal(rExec.status, 200);
  assert.equal(await (await bucket.get("wiki/notes/old.md")).text(), "# Old\n\nTo be restored.");
});

test("T4 structure ops & diff: mkdir, move-doc (preview+confirm), diff, and trash-doc (preview+confirm)", async () => {
  const { env, bucket, send, postAdmin, sessionFor } = fixture({ STRUCTURE_TOOLS: "true" });
  const owner = await sessionFor(OWNER);

  const mkRes = await postAdmin("/api/admin/wiki/mkdir", owner, { path: "projects/alpha/" });
  assert.equal(mkRes.status, 200);
  assert.equal((await mkRes.json()).prefix, "projects/alpha/");

  const p1 = await bucket.put("wiki/notes/src.md", "# Src\n\nLine 1");
  await indexDocumentFromR2(env, "notes/src.md");
  const r1 = await recordRevision(env, {
    relativePath: "notes/src.md", content: "# Src\n\nLine 1", etag: p1.etag,
    actorType: "human", actorId: OWNER, actorLabel: "owner", channel: "web", action: "create",
  });
  const p2 = await bucket.put("wiki/notes/src.md", "# Src\n\nLine 1\nLine 2");
  await indexDocumentFromR2(env, "notes/src.md");
  const r2 = await recordRevision(env, {
    relativePath: "notes/src.md", content: "# Src\n\nLine 1\nLine 2", etag: p2.etag,
    actorType: "human", actorId: OWNER, actorLabel: "owner", channel: "web", action: "update",
  });

  // Diff between v1 and v2
  const diffRes = await send(
    `/api/admin/wiki/diff?path=notes/src.md&from_version=${encodeURIComponent(r1.revision_id)}&to_version=${encodeURIComponent(r2.revision_id)}`,
    { Cookie: owner },
  );
  assert.equal(diffRes.status, 200);
  const diff = await diffRes.json();
  assert.ok(diff.added_lines >= 1);

  // Move preview + confirm
  const mvPrev = await (await postAdmin("/api/admin/wiki/move-doc", owner, {
    path: "notes/src.md", destination: "projects/alpha/moved.md", if_match: p2.etag, dry_run: true,
  })).json();
  assert.ok(mvPrev.plan_id);
  const mvExec = await postAdmin("/api/admin/wiki/move-doc", owner, {
    path: "notes/src.md", destination: "projects/alpha/moved.md", if_match: p2.etag, dry_run: false, approved_plan_id: mvPrev.plan_id,
  });
  assert.equal(mvExec.status, 200);
  const movedObj = await bucket.get("wiki/projects/alpha/moved.md");
  assert.ok(movedObj);

  // Trash preview + confirm
  const trPrev = await (await postAdmin("/api/admin/wiki/trash-doc", owner, {
    path: "projects/alpha/moved.md", if_match: movedObj.etag, reason: "test_trash", dry_run: true,
  })).json();
  assert.ok(trPrev.plan_id);
  const trExec = await postAdmin("/api/admin/wiki/trash-doc", owner, {
    path: "projects/alpha/moved.md", if_match: movedObj.etag, reason: "test_trash", dry_run: false, approved_plan_id: trPrev.plan_id,
  });
  assert.equal(trExec.status, 200);
});
