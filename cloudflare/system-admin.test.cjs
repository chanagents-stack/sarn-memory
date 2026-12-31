"use strict";
// SARN Admin Console (Wave C / T5) — System & Security operational overview & sanitized audit.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { DatabaseSync } = require("node:sqlite");
const { signToken } = require("../.wrangler/rate-test/security/crypto-totp.js");
const { factorId } = require("../.wrangler/rate-test/security/auth-state.js");
const { recordActivityEvent } = require("../.wrangler/rate-test/services/history.js");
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
const SECRETS = ["t5-session-secret-xyz", "digest-should-not-leak-999", "legacy-agent-secret-888"];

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

function fixture() {
  const keyDb = new DatabaseSync(":memory:");
  keyDb.exec(fs.readFileSync(__dirname + "/auth-state.sql", "utf8"));
  keyDb.exec(fs.readFileSync(__dirname + "/agent-keys.sql", "utf8"));
  const searchDb = new DatabaseSync(":memory:");
  searchDb.exec(fs.readFileSync(__dirname + "/search-catalog.sql", "utf8"));

  const now = Date.now();
  const insKey = keyDb.prepare(
    "INSERT INTO agent_keys(id,digest,agent,scope,created_at,created_by,expires_at,revoked_at) VALUES(?,?,?,?,?,?,?,?)",
  );
  insKey.run("k_active", SECRETS[1], "Dot", "edit", now - 1000, OWNER, now + 3 * 86400000, null);
  insKey.run("k_active2", "dig2", "Bot2", "read", now - 1000, OWNER, now + 30 * 86400000, null);
  insKey.run("k_expired", "dig3", "OldBot", "read", now - 90000, OWNER, now - 1000, null);
  insKey.run("k_revoked", "dig4", "BadBot", "read", now - 90000, OWNER, now + 86400000, now - 500);

  const env = {
    ALLOWED_EMAILS: `${OWNER},${ADMIN},${USER}`,
    OWNER_EMAILS: OWNER,
    KEY_ADMIN_EMAILS: `${OWNER},${ADMIN}`,
    TOTP_SECRETS_JSON: JSON.stringify(SEEDS),
    SESSION_SECRET: SECRETS[0],
    AGENT_API_KEY: SECRETS[2],
    AUTH_MODE: "dual-auth",
    RATE_MODE: "off",
    SEARCH_CATALOG: "true",
    RBAC_V2: "true",
    HISTORY_TOOLS: "true",
    TRASH_TOOLS: "true",
    KEY_DB: wrapSqlite(keyDb),
    SEARCH_DB: wrapSqlite(searchDb),
    WIKI_BUCKET: { get: async () => null, put: async () => ({ etag: "a" }), delete: async () => {}, list: async () => ({ objects: [] }) },
  };
  const sessionFor = async (email) => "sarn_session=" + await signToken({
    sub: email, google_sub: "g-" + email, iat: Date.now(), exp: Date.now() + 3600000,
    totp_at: Date.now(), mfa_verified: true, factor: await factorId(SEEDS[email], env),
  }, env.SESSION_SECRET);
  const send = (path, headers = {}, method = "GET", body) => worker.fetch(
    new Request(origin + path, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined }),
    env,
    { waitUntil() {} },
  );
  return { env, send, sessionFor };
}

test("T5 authz: denies anonymous, bearer, ordinary user, and POST mutations", async () => {
  const { send, sessionFor } = fixture();
  const owner = await sessionFor(OWNER);
  const member = await sessionFor(USER);

  for (const path of ["/api/admin/system/overview", "/api/admin/system/activity"]) {
    assert.equal((await send(path)).status, 401);
    assert.equal((await send(path, { Cookie: owner, Authorization: "Bearer sarn_v1_a.b" })).status, 401);
    assert.equal((await send(path, { Cookie: member })).status, 403);
    assert.equal((await send(path, { Cookie: owner, Origin: origin, "Content-Type": "application/json" }, "POST", {})).status, 405);
  }
});

test("T5 system overview reports key lifecycle, L5/L6 separation, and leaks no secrets or raw emails", async () => {
  const { send, sessionFor } = fixture();
  const ownerRes = await send("/api/admin/system/overview", { Cookie: await sessionFor(OWNER) });
  assert.equal(ownerRes.status, 200);
  const raw = await ownerRes.text();
  for (const s of SECRETS) assert.ok(!raw.includes(s), "leaked secret");
  assert.ok(!raw.includes("@example.org"), "raw admin emails must not be exposed");

  const body = JSON.parse(raw);
  assert.equal(body.role, "owner");
  assert.equal(body.rbac.owner_count, 1);
  assert.equal(body.rbac.admin_count, 2);
  assert.deepEqual(body.keys_summary, {
    available: true,
    total: 4,
    active: 2,
    revoked: 1,
    expired: 1,
    expiring_within_7d: 1,
    allowed_expiry_days: [7, 30, 90],
  });
  assert.ok(Array.isArray(body.l6_scoped_operations));
  assert.ok(body.l6_scoped_operations.every(op => op.available === false));

  const adminRes = await send("/api/admin/system/overview", { Cookie: await sessionFor(ADMIN) });
  assert.equal(adminRes.status, 200);
  assert.equal((await adminRes.json()).role, "admin");
});

test("T5 activity log returns bounded, filterable, sanitized events", async () => {
  const { env, send, sessionFor } = fixture();
  await recordActivityEvent(env, {
    path: "notes/a.md", actorType: "agent", actorId: "Dot", actorLabel: "Dot",
    channel: "mcp", action: "update", versionNum: 2, summary: "Updated note",
  });
  await recordActivityEvent(env, {
    path: "notes/b.md", actorType: "human", actorId: OWNER, actorLabel: "owner",
    channel: "web", action: "restore", versionNum: 3, summary: "Restored note",
  });

  const all = await (await send("/api/admin/system/activity?limit=10", { Cookie: await sessionFor(OWNER) })).json();
  assert.equal(all.events.length, 2);

  const filtered = await (await send("/api/admin/system/activity?action=restore&limit=10", { Cookie: await sessionFor(OWNER) })).json();
  assert.equal(filtered.events.length, 1);
  assert.equal(filtered.events[0].action, "restore");
  assert.equal(filtered.events[0].path, "notes/b.md");
});
