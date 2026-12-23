const { test } = require("node:test");
const assert = require("node:assert/strict");
const worker = require("../.wrangler/rate-test/worker.js").default;
const { signToken } = require("../.wrangler/rate-test/security/crypto-totp.js");
const { readBoundedJson, BodyTooLarge } = require("../.wrangler/rate-test/middleware/body.js");

const base = "https://local.test";
test("per-agent keys replace shared credentials and reject invalid configuration", async () => {
  const { env, send } = fixture();
  const alpha = "a".repeat(40), beta = "b".repeat(40);
  env.AGENT_KEYS_JSON = JSON.stringify({ alpha, beta });
  const request = key => send("/api/auth/me", "GET", { ...agent, Authorization: "Bearer " + key });
  assert.equal((await request(alpha)).status, 200);
  assert.equal((await request(beta)).status, 401);
  assert.equal((await request("local")).status, 401);
  for (const invalid of ["", "{", "null", JSON.stringify({ alpha, beta: alpha })]) {
    env.AGENT_KEYS_JSON = invalid;
    assert.equal((await request(alpha)).status, 401);
    assert.equal((await request("local")).status, 401);
  }
});

test("anonymous development access is unavailable on public hosts", async () => {
  const { env, send } = fixture();
  delete env.AGENT_API_KEY;
  delete env.SESSION_SECRET;
  env.DEV_ALLOW_ANONYMOUS = "true";
  assert.equal((await send("/api/wiki/index", "GET", {})).status, 503);
});
const agent = { Authorization: "Bearer local", "X-Sarn-Agent-Id": "alpha" };
function fixture() {
  const calls = [];
  const env = {
    RATE_MODE: "off", AGENT_API_KEY: "local", SESSION_SECRET: "test-secret",
    ALLOWED_EMAILS: "member@example.org",
    WIKI_BUCKET: {
      async get(key) { calls.push(key); return { etag: "1", text: async () => "test" }; },
      async put(key) { calls.push(key); return { etag: "2" }; }
    }
  };
  async function send(path, method = "GET", headers = agent, body) {
    return worker.fetch(new Request(base + path, { method, headers, body }), env, { waitUntil() {} });
  }
  return { env, calls, send };
}

test("wiki access follows agent inbox and profile ownership", async () => {
  const { send, calls } = fixture();
  for (const [method, path] of [["GET", "inbox/beta.md"], ["PUT", "inbox/beta.md"],
    ["PUT", "agents/beta.md"], ["PUT", "inbox/broadcast.md"]]) {
    assert.equal((await send("/api/wiki/" + path, method)).status, 403);
  }
  assert.equal((await send("/api/wiki/inbox%2Fbeta.md")).status, 400);
  assert.deepEqual(calls, []);
  for (const path of ["inbox/alpha.md", "agents/beta.md", "inbox/broadcast.md"]) {
    assert.equal((await send("/api/wiki/" + path)).status, 200);
  }
  assert.equal((await send("/api/wiki/inbox/alpha.md", "PUT", { ...agent, "If-Match": "1" },
    JSON.stringify({ content: "งานของฉัน" }))).status, 200);
});

test("cookie sessions lose access when the account leaves the allowlist", async () => {
  const { env, send, calls } = fixture();
  const token = await signToken({ sub: env.ALLOWED_EMAILS, exp: Date.now() + 60000, mfa_verified: true }, env.SESSION_SECRET);
  const headers = { Cookie: "sarn_session=" + token };
  assert.equal((await send("/api/auth/me", "GET", headers)).status, 200);
  env.ALLOWED_EMAILS = "other@example.org";
  for (const path of ["/api/auth/me", "/api/wiki/index"]) {
    assert.equal((await send(path, "GET", headers)).status, 401);
  }
  assert.deepEqual(calls, []);
});

test("cookie writes require trusted browser origin and preflight still works", async () => {
  const { send, env } = fixture();
  const headers = { Cookie: "sarn_session=test" };
  const logout = h => send("/api/auth/logout", "POST", h);
  for (const h of [headers, { ...headers, Origin: "null" }, { ...headers, Origin: "https://other.test" }]) {
    assert.equal((await logout(h)).status, 403);
  }
  assert.equal((await logout({ ...headers, Origin: base })).status, 200);
  env.ALLOWED_ORIGIN = "https://app.test";
  assert.equal((await logout({ ...headers, Origin: env.ALLOWED_ORIGIN })).status, 200);
  assert.equal((await send("/api/wiki/index", "OPTIONS", { Origin: base })).status, 204);
});

test("limits JSON by wire bytes even when length is unknown", async () => {
  const { send, calls } = fixture();
  const res = await send("/api/agents/register", "POST", agent, "x".repeat(65537));
  assert.equal(res.status, 413);
  assert.deepEqual(calls, []);
  const bytes = new TextEncoder().encode(JSON.stringify("ไทย"));
  const request = () => new Request(base, { method: "POST", duplex: "half",
    body: new ReadableStream({ start(ctrl) {
      ctrl.enqueue(bytes.slice(0, 2)); ctrl.enqueue(bytes.slice(2)); ctrl.close();
    } }) });
  assert.equal(await readBoundedJson(request(), bytes.length), "ไทย");
  await assert.rejects(readBoundedJson(request(), bytes.length - 1), BodyTooLarge);
});
