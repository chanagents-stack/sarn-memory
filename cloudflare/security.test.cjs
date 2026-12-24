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
  delete env.AGENT_KEYS_JSON;
  delete env.KEY_DB;
  delete env.SESSION_SECRET;
  env.DEV_ALLOW_ANONYMOUS = "true";
  assert.equal((await send("/api/wiki/index", "GET", {})).status, 503);
});
const agent = { Authorization: "Bearer " + "a".repeat(40), "X-Sarn-Agent-Id": "alpha" };
function fixture() {
  const calls = [];
  const db = new (require("node:sqlite").DatabaseSync)(":memory:");
  db.exec(require("node:fs").readFileSync(__dirname + "/auth-state.sql","utf8"));
  const env = {
    RATE_MODE: "off", AGENT_API_KEY: "local", SESSION_SECRET: "test-secret",
    ALLOWED_EMAILS: "member@example.org", TOTP_ACCOUNT_EMAIL: "member@example.org",
    TOTP_SECRET_BASE32: "JBSWY3DPEHPK3PXP",
    AGENT_KEYS_JSON:JSON.stringify({alpha:{key:"a".repeat(40),scope:"edit"}}),
    KEY_DB:{prepare(sql){
      const stmt = db.prepare(sql);
      let args = [];
      return { bind(...a) { args = a; return this; },
        first: async () => stmt.get(...args) || null,
        run: async () => ({ meta: stmt.run(...args) }) };
    }},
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

test("only signed-in humans can view the read-only wiki graph", async () => {
  const {env, send, calls} = fixture();
  const auth = async verified => ({ Cookie: "sarn_session=" + await signToken({
    sub: env.ALLOWED_EMAILS, google_sub: "human", totp_at:Date.now(), exp: Date.now()+60000, mfa_verified: verified
  }, env.SESSION_SECRET) });
  const signed = await auth(true);
  assert.equal((await send("/api/graph","GET",{})).status,401);
  assert.equal((await send("/api/graph","GET",await auth(false))).ok,false);
  assert.equal((await send("/api/graph")).status,403);
  assert.equal((await send("/api/graph","POST",{...signed, Origin:base})).status,405);
  assert.deepEqual(calls, []);
  env.WIKI_BUCKET.list = async ({prefix}) => ({objects: [
    "index.md","notes/test.md","inbox/team.md","agents/a.md",".private.md","_write/a.md","raw/a.md","other.txt","log.md"
  ].map(path => ({key:prefix+path,size:100}))});
  env.WIKI_BUCKET.get = async key => {
    calls.push(key);
    return {text:async()=>key.endsWith("index.md") ? "private body [[notes/test.md#abc|link]] [[test]] [[inbox/team]]" : "[[index]]"};
  };
  const res = await send("/api/graph","GET",signed);
  assert.match(res.headers.get("cache-control"), /no-store/);
  assert.deepEqual(await res.json(),{pages:["index","notes/test"],edges:[[0,1],[1,0]],partial:false});
  assert.equal(calls.length,2);
  env.KEY_ADMIN_EMAILS = env.ALLOWED_EMAILS;
  const admin = await send("/api/graph","GET",signed);
  assert.deepEqual((await admin.json()).pages,["index","notes/test","log"]);
});

test("graph reader returns only a selected, visible document to a verified human", async () => {
  const { env, send, calls } = fixture();
  const target = "/api/graph/page?page=";
  const session = async verified => ({Cookie: "sarn_session=" + await signToken({
    sub:env.ALLOWED_EMAILS, google_sub:"human", totp_at:Date.now(), mfa_verified:verified, exp:Date.now()+60000
  },env.SESSION_SECRET)});
  const signed = await session(true);
  const path = target+"notes%2Ftest";
  assert.equal((await send(path,"GET",{})).status,401);
  assert.equal((await send(path,"GET",await session(false))).status,401);
  assert.equal((await send(path)).status,403);
  assert.equal((await send(path,"GET",{...signed, Referer:base+"/wiki/"})).status,403);
  assert.equal((await send(path,"PUT",{...signed,Origin:base},"demo")).status,405);
  env.WIKI_BUCKET.list = async ({prefix}) => ({objects:[
    "notes/test","log","AGENTS","inbox/a","agents/a","raw/a",".hidden","_write/test","big"
  ].map(name=>({key:prefix+name+".md", size:name==="big"?6000000:100}))});
  for (const name of ["inbox/a","agents/a","raw/a",".hidden","_write/test","missing","../log"]) {
    assert.equal((await send(target+encodeURIComponent(name),"GET",signed)).status,404);
  }
  assert.equal((await send(target+"big","GET",signed)).status,413);
  for (const name of ["log","AGENTS"]) assert.equal((await send(target+name,"GET",signed)).status,404);
  assert.deepEqual(calls,[]);
  const response = await send(path,"GET",signed);
  assert.equal(response.status,200);
  assert.match(response.headers.get("cache-control"), /private, no-store/);
  assert.deepEqual(await response.json(),{content:"test"});
  assert.deepEqual(calls,["wiki/notes/test.md"]);
  env.KEY_ADMIN_EMAILS = env.ALLOWED_EMAILS;
  for (const name of ["log","AGENTS"]) assert.equal((await send(target+name,"GET",signed)).status,200);
});

test("public requests cannot read or write production files", async () => {
  const { send, calls } = fixture();
  for (const [method, path] of [["GET", "/api/wiki/index"], ["GET", "/api/wiki/test.md"],
    ["PUT", "/api/wiki/test.md"], ["POST", "/api/memory/ingest"], ["GET", "/api/agents/inbox"],
    ["POST", "/api/agents/register"], ["POST", "/api/agents/send"]]) {
    const data = method === "GET" ? undefined : JSON.stringify({ content: "demo", filename: "test.txt" });
    assert.equal((await send(path, method, {}, data)).status, 401);
  }
  assert.deepEqual(calls, []);
});

test("simulator is static even for authenticated visitors", async () => {
  const { env, send, calls } = fixture();
  env.ASSETS = { fetch: async () => new Response("static") };
  const token = await signToken({ sub: env.ALLOWED_EMAILS, google_sub:"human", totp_at:Date.now(), exp: Date.now() + 60000, mfa_verified: true }, env.SESSION_SECRET);
  const headers = { Cookie: "sarn_session=" + token, Origin: base, Referer: base + "/wiki/?demo" };
  assert.equal(await (await send("/wiki/", "GET", headers)).text(), "static");
  assert.equal((await send("/wiki/test.md", "PUT", headers, "demo")).status, 405);
  assert.equal((await send("/api/wiki/index", "GET", headers)).status, 403);
  assert.equal((await send("/api/graph", "GET", headers)).status, 403);
  assert.equal((await send("/api/wiki/test.md", "PUT", headers, '{"content":"demo"}')).status, 403);
  assert.equal((await send("/api/memory/ingest", "POST", headers)).status, 403);
  assert.deepEqual(calls, []);
});

test("wiki scopes exclude private and system files", async () => {
  const { send, calls } = fixture();
  for (const [method, path] of [["GET", "inbox/beta.md"], ["PUT", "inbox/beta.md"],
    ["PUT", "agents/beta.md"], ["PUT", "inbox/broadcast.md"]]) {
    assert.equal((await send("/api/wiki/" + path, method)).status, 403);
  }
  assert.equal((await send("/api/wiki/inbox%2Fbeta.md")).status, 400);
  assert.deepEqual(calls, []);
  for (const path of ["inbox/alpha.md", "agents/beta.md", "inbox/broadcast.md","raw/private.md","_write/a.md","notes/.hidden.md"]) {
    assert.equal((await send("/api/wiki/" + path)).status, 403);
  }
  assert.equal((await send("/api/wiki/inbox/alpha.md", "PUT", { ...agent, "If-Match": "1" },
    JSON.stringify({ content: "งานของฉัน" }))).status, 403);
  assert.deepEqual(calls, []);
  const index = await send("/api/wiki/index?agent_id=alpha");
  assert.equal((await index.json()).inbox_preview,null);
});

test("cookie sessions lose access when the account leaves the allowlist", async () => {
  const { env, send, calls } = fixture();
  const token = await signToken({ sub: env.ALLOWED_EMAILS, google_sub:"human", totp_at:Date.now(), exp: Date.now() + 60000, mfa_verified: true }, env.SESSION_SECRET);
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
  const res = await send("/api/wiki/test.md", "PUT", agent, "x".repeat(6*1024*1024+1));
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
